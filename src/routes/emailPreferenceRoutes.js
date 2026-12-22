const express = require('express');
const rateLimit = require('express-rate-limit');
const preferences = require('../services/emailConsent');
const asyncHandler = require('../utils/asyncHandler');
const router = express.Router();
router.use(rateLimit({ windowMs: 15 * 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false }));

function page(res, title, content, status = 200) {
  // A same-origin form POST must retain its Origin for the API CORS check.
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'same-origin' }).status(status).type('html').send(`<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><main style="font:16px system-ui;max-width:520px;margin:48px auto;padding:24px"><h1>${title}</h1>${content}</main></html>`);
}
router.get('/unsubscribe/:token', (req, res) => {
  try { preferences.verifyToken(req.params.token); } catch { return page(res, 'Enlace no valido', '<p>Solicita ayuda a soporte@kyndrasoft.com.</p>', 400); }
  return page(res, 'Preferencias de correo', '<p>Dejar de recibir correos de este evento.</p><form method="post"><button type="submit">Confirmar baja</button></form>');
});
router.post('/unsubscribe/:token', asyncHandler(async (req, res) => {
  try { preferences.verifyToken(req.params.token); } catch { return page(res, 'Enlace no valido', '', 400); }
  await preferences.unsubscribe(req.params.token);
  return page(res, 'Baja registrada', '<p>No recibiras mas correos de este evento. Tu invitacion y acceso siguen disponibles.</p>');
}));
module.exports = router;
