const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const Guest = require('../models/Guest');
const EmailSuppression = require('../models/EmailSuppression');
const env = require('../config/env');

const normalize = email => String(email || '').trim().toLowerCase();
const hash = email => crypto.createHash('sha256').update(normalize(email)).digest('hex');
const audience = 'velisse-email-optout';
function scopeFor(eventId) { return String(eventId?._id || eventId || '*'); }
function enforce() { return env.emailConsentRequired || (env.nodeEnv === 'production' && /amazonaws\.com$/i.test(env.smtpHost)); }
function blocked(code, message) { return Object.assign(new Error(message), { statusCode: 403, code }); }

async function assertNotSuppressed(email, eventId) {
  if (!enforce()) return;
  if (typeof email !== 'string' || !/^[^\s,@<>;]+@[^\s,@<>;]+\.[^\s,@<>;]+$/.test(email.trim())) {
    throw blocked('EMAIL_RECIPIENT_INVALID', 'Se requiere un unico destinatario de correo valido.');
  }
  const found = await EmailSuppression.exists({ addressHash: hash(email), scope: { $in: ['*', scopeFor(eventId)] } });
  if (found) throw blocked('EMAIL_SUPPRESSED', 'Este correo no acepta mensajes de Velisse para este evento.');
}

async function assertGuestConsent(email, eventId, requested = false) {
  if (!enforce()) return;
  if (!mongoose.isValidObjectId(scopeFor(eventId))) throw blocked('EMAIL_CONSENT_REQUIRED', 'No se pudo identificar el evento del correo.');
  await assertNotSuppressed(email, eventId);
  if (requested) return;
  const permission = await Guest.exists({ event: scopeFor(eventId), email: normalize(email), emailConsentAddress: normalize(email), emailConsentAt: { $type: 'date' } });
  if (!permission) throw blocked('EMAIL_CONSENT_REQUIRED', 'Registra primero la autorizacion del invitado para recibir correos.');
}

function tokenFor(email, eventId) {
  return jwt.sign({ addressHash: hash(email), scope: scopeFor(eventId) }, env.jwtSecret, { audience, expiresIn: '365d' });
}
function verifyToken(token) {
  const data = jwt.verify(token, env.jwtSecret, { audience, algorithms: ['HS256'] });
  if (!/^[a-f0-9]{64}$/.test(data.addressHash) || (data.scope !== '*' && !mongoose.isValidObjectId(data.scope))) throw Error('Invalid token');
  return data;
}
async function suppress(addressHash, scope, reason) {
  try {
    await EmailSuppression.updateOne({ addressHash, scope }, { $setOnInsert: { addressHash, scope, reason } }, { upsert: true });
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
}
async function unsubscribe(token) {
  const { addressHash, scope } = verifyToken(token);
  await suppress(addressHash, scope, 'unsubscribe');
}

function unsubscribeUrl(email, eventId) {
  if (!enforce()) return '';
  const base = env.apiPublicBaseUrl.replace(/\/$/, '');
  if (!base.startsWith('https://')) throw Error('A public HTTPS API origin is required for email opt-out');
  return `${base}/email-preferences/unsubscribe/${tokenFor(email, eventId)}?ngsw-bypass=true`;
}

async function recordFeedback(message) {
  const kind = message.notificationType || message.eventType;
  if (kind === 'Bounce' && message.bounce?.bounceType === 'Permanent') {
    for (const recipient of message.bounce.bouncedRecipients || []) if (recipient.emailAddress) await suppress(hash(recipient.emailAddress), '*', 'bounce');
  }
  if (kind === 'Complaint') {
    for (const recipient of message.complaint?.complainedRecipients || []) if (recipient.emailAddress) await suppress(hash(recipient.emailAddress), '*', 'complaint');
  }
}

module.exports = { enforce, normalize, hash, assertNotSuppressed, assertGuestConsent, tokenFor, verifyToken, unsubscribe, unsubscribeUrl, recordFeedback };
