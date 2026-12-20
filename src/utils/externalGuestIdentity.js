const Guest = require('../models/Guest');
const rateLimit = require('express-rate-limit');

const guestIdentityLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Demasiados intentos. Intenta de nuevo en 15 minutos.' }
});

async function identifyExternalGuest(event, { email, phone, token, pin }) {
  const query = { event: event._id };
  if (token) {
    query.invitationToken = String(token).trim();
  } else if (/^\d{4}$/.test(String(pin || ''))) {
    query.accessPin = String(pin);
    if (email) query.email = String(email).trim().toLowerCase();
    else if (phone) {
      const digits = String(phone).replace(/\D/g, '');
      if (digits.length < 10 || digits.length > 15) return invalidIdentity();
      query.phone = { $regex: digits.slice(-10).split('').join('[^0-9]*') + '[^0-9]*$' };
    } else return invalidIdentity();
  } else return invalidIdentity();
  const guests = await Guest.find(query).limit(2);
  if (guests.length !== 1) return invalidIdentity();
  return guests[0];
}

function invalidIdentity() {
  const error = new Error('Datos de acceso incorrectos. Usa tu enlace personalizado o verifica tu NIP.');
  error.statusCode = 401;
  throw error;
}

module.exports = { identifyExternalGuest, guestIdentityLimiter };
