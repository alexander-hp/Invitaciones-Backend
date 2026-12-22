const crypto = require('node:crypto');
const Event = require('../models/Event');
const Guest = require('../models/Guest');
const User = require('../models/User');
const Guard = require('../models/EmailSendGuard');
const env = require('../config/env');
const { eventPublicAvailability, getEffectivePlanLimits } = require('../config/plans');

const cooldownMs = 120000;
const lastEmailFilter = { lastMessageChannel: 'email', lastMessageSentAt: { $type: 'date' }, communicationStatus: { $in: ['sent', 'delivered', 'read', 'opened', 'confirmed'] } };
const fail = (statusCode, code, message, details) => Object.assign(new Error(message), { statusCode, code, details });

async function reserveCounter(id, expiresAt, limit, code, message) {
  if (limit <= 0) throw fail(429, code, message);
  const filter = { _id: id, count: { $lt: limit } };
  const change = { $inc: { count: 1 }, $setOnInsert: { expiresAt } };
  try {
    await Guard.updateOne(filter, change, { upsert: true });
  } catch (error) {
    if (error.code !== 11000) throw error;
    const result = await Guard.updateOne(filter, change);
    if (!result.matchedCount) throw fail(429, code, message);
  }
}

async function reserveGlobalRate() {
  for (let attempt = 0; ; attempt++) {
    const second = Math.floor(Date.now() / 1000);
    try {
      await reserveCounter(`rate:${second}`, new Date((second + 120) * 1000), env.emailSendRateLimit, 'EMAIL_RATE_LIMIT', 'Hay muchos envíos de correo en este momento. Intenta de nuevo en unos segundos.');
      const day = new Date().toISOString().slice(0, 10);
      await reserveCounter(`global:${day}`, new Date(Date.parse(day + 'T00:00:00Z') + 2 * 86400000), env.emailDailyGlobalLimit, 'EMAIL_GLOBAL_DAILY_LIMIT', 'Se alcanzó el límite diario de correo del servicio. Intenta mañana.');
      return;
    } catch (error) {
      if (error.code !== 'EMAIL_RATE_LIMIT' || attempt >= 1) throw error;
      await new Promise(resolve => setTimeout(resolve, Math.max(10, (second + 1) * 1000 - Date.now() + 20)));
    }
  }
}

async function initializeEvent(event) {
  if (event.emailQuotaUsed != null) return;
  // Old releases only retained the last channel per guest; this is a lower-bound migration.
  const legacy = await Guest.countDocuments({ event: event._id, owner: event.owner, ...lastEmailFilter });
  await Event.updateOne({ _id: event._id, emailQuotaUsed: { $exists: false } }, { $set: { emailQuotaUsed: legacy, emailAcceptedCount: legacy } });
}

async function reserve({ eventId, to, kind }) {
  const event = await Event.findById(eventId).select('+emailQuotaUsed');
  if (!event) throw fail(404, 'EMAIL_EVENT_NOT_FOUND', 'No se encontró el evento del correo.');
  const owner = await User.findById(event.owner).select('plan subscriptionPlan subscriptionStatus subscriptionCurrentPeriodEnd');
  if (!owner || eventPublicAvailability(owner, event) !== 'active') throw fail(403, 'EMAIL_EVENT_UNAVAILABLE', 'El evento no está activo.');
  const limit = Number(getEffectivePlanLimits(owner, event).emails) || 0;
  await initializeEvent(event);

  const now = new Date();
  const hash = crypto.createHash('sha256').update(`${event._id}:${String(to).trim().toLowerCase()}:${kind}`).digest('hex');
  const key = `recipient:${hash}`;
  const expiresAt = new Date(now.getTime() + cooldownMs);
  try {
    await Guard.updateOne({ _id: key, expiresAt: { $lte: now } }, { $set: { expiresAt } }, { upsert: true });
  } catch (error) {
    if (error.code !== 11000) throw error;
    throw fail(429, 'EMAIL_DUPLICATE', 'Ya se intentó enviar este tipo de correo a este destinatario. Espera dos minutos.');
  }

  const day = now.toISOString().slice(0, 10);
  const daily = `owner:${event.owner}:${day}`;
  const dailyExpiry = new Date(Date.parse(day + 'T00:00:00Z') + 2 * 86400000);
  let dailyReserved = false;
  let eventReserved = false;
  try {
    await reserveCounter(daily, dailyExpiry, env.emailDailyOwnerLimit, 'EMAIL_DAILY_LIMIT', 'Se alcanzó el límite diario de envíos de esta cuenta. Intenta mañana.');
    dailyReserved = true;
    const result = await Event.updateOne({ _id: event._id, emailQuotaUsed: { $lt: limit } }, { $inc: { emailQuotaUsed: 1 } });
    if (!result.matchedCount) throw fail(402, 'EMAIL_QUOTA_EXCEEDED', `El plan permite ${limit} correos para este evento.`, { limit });
    eventReserved = true;
    await reserveGlobalRate();
    return { eventId: event._id };
  } catch (error) {
    // No SMTP attempt has been made, so these reservations can be released.
    await Promise.all([
      Guard.deleteOne({ _id: key, expiresAt }),
      dailyReserved ? Guard.updateOne({ _id: daily, count: { $gt: 0 } }, { $inc: { count: -1 } }) : null,
      eventReserved ? Event.updateOne({ _id: event._id, emailQuotaUsed: { $gt: 0 } }, { $inc: { emailQuotaUsed: -1 } }) : null
    ]);
    throw error;
  }
}

async function accepted(reservation) {
  await Event.updateOne({ _id: reservation.eventId }, { $inc: { emailAcceptedCount: 1 } });
}

async function rejected(reservation) {
  await Event.updateOne({ _id: reservation.eventId, emailQuotaUsed: { $gt: 0 } }, { $inc: { emailQuotaUsed: -1 } });
}

module.exports = { reserve, accepted, rejected, reserveGlobalRate, lastEmailFilter };
