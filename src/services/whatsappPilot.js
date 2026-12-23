const env = require('../config/env');
const Guard = require('../models/WhatsAppSendGuard');

const fail = (statusCode, code, message) => Object.assign(new Error(message), { statusCode, code });

function validRecipients(recipients) {
  return Array.isArray(recipients) && recipients.length > 0 && recipients.length <= 10 &&
    recipients.every(value => typeof value === 'string' && /^[1-9][0-9]{7,14}$/.test(value));
}

function validLimit(limit) {
  return Number.isInteger(limit) && limit > 0 && limit <= 20;
}

async function reserve({ phone, normalizePhone, now = new Date() }) {
  if (env.nodeEnv !== 'production') return;
  const allowed = env.whatsappPilotRecipients;
  const limit = env.whatsappPilotDailyLimit;
  if (!validRecipients(allowed) || !validLimit(limit)) {
    throw fail(503, 'WHATSAPP_PILOT_NOT_CONFIGURED', 'El envio automatico de WhatsApp aun no esta habilitado.');
  }
  if (!allowed.some(value => normalizePhone(value) === phone)) {
    throw fail(403, 'WHATSAPP_PILOT_RECIPIENT', 'El destinatario no esta autorizado para la prueba de WhatsApp.');
  }
  if (env.whatsappFallbackProvider) {
    throw fail(503, 'WHATSAPP_PILOT_FALLBACK_DISABLED', 'La prueba de WhatsApp no permite proveedores secundarios.');
  }
  const day = now.toISOString().slice(0, 10);
  const filter = { _id: `pilot:${day}`, count: { $lt: limit } };
  const update = { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(Date.parse(day + 'T00:00:00Z') + 2 * 86400000) } };
  try {
    await Guard.updateOne(filter, update, { upsert: true });
  } catch (error) {
    if (error.code !== 11000) throw error;
    const result = await Guard.updateOne(filter, update);
    if (!result.matchedCount) throw fail(429, 'WHATSAPP_PILOT_DAILY_LIMIT', 'Se alcanzo el limite diario de pruebas de WhatsApp.');
  }
  // An attempted send consumes the reservation even if the provider times out.
}

module.exports = { reserve, validRecipients, validLimit };
