const crypto = require('node:crypto');
const env = require('../config/env');
const User = require('../models/User');
const Request = require('../models/FacebookDeletionRequest');
const asyncHandler = require('../utils/asyncHandler');

function parseSignedRequest(value, secret) {
  if (!secret) throw Object.assign(new Error('Proveedor no configurado'), { statusCode: 503 });
  const invalid = () => Object.assign(new Error('Solicitud de Facebook invalida'), { statusCode: 400 });
  if (typeof value !== 'string' || value.length > 8192 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value)) throw invalid();
  const [signature, payload] = value.split('.');
  const expected = crypto.createHmac('sha256', secret).update(payload).digest();
  const received = Buffer.from(signature, 'base64url');
  if (received.length !== expected.length || !crypto.timingSafeEqual(received, expected)) throw invalid();
  let data;
  try { data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { throw invalid(); }
  if (!data || data.algorithm !== 'HMAC-SHA256' || typeof data.user_id !== 'string' || !/^\d{1,40}$/.test(data.user_id)) throw invalid();
  return data.user_id;
}

exports.parseSignedRequest = parseSignedRequest;

exports.receive = asyncHandler(async (req, res) => {
  const providerId = parseSignedRequest(req.body?.signed_request, env.facebookAppSecret);
  const publicBase = new URL(env.apiPublicBaseUrl || env.frontendUrl);
  if (publicBase.protocol !== 'https:' && env.nodeEnv === 'production') throw Object.assign(new Error('URL de estado no configurada'), { statusCode: 503 });
  const subjectHash = crypto.createHmac('sha256', env.facebookAppSecret).update(`deletion:${providerId}`).digest('hex');
  const user = await User.findOne({ socialAccounts: { $elemMatch: { provider: 'facebook', providerUserId: providerId } } }).select('_id');
  // A repeated request should return the same tracking code, unless a completed
  // request is followed by a new account association.
  let request = await Request.findOne({ subjectHash });
  if (request?.status === 'completed' && user) {
    request = await Request.findOneAndUpdate({ _id: request._id, status: 'completed' }, {
      $set: { user: user._id, status: 'pending', confirmationCode: crypto.randomBytes(24).toString('hex') },
      $unset: { completedAt: 1, resolvedBy: 1, resolution: 1 }
    }, { returnDocument: 'after' }) || await Request.findOne({ subjectHash });
  } else if (!request) {
    try {
      request = await Request.findOneAndUpdate({ subjectHash }, { $setOnInsert: { confirmationCode: crypto.randomBytes(24).toString('hex'), user: user?._id, status: 'pending' } }, { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true });
    } catch (error) {
      if (error.code !== 11000) throw error;
      request = await Request.findOne({ subjectHash });
    }
  }
  if (request.status !== 'completed' && user && !request.user) {
    await Request.updateOne({ _id: request._id, user: { $exists: false }, status: { $ne: 'completed' } }, { $set: { user: user._id } });
  }
  res.set('Cache-Control', 'no-store').json({ url: new URL(`/api/privacy/facebook/status/${request.confirmationCode}`, publicBase).href, confirmation_code: request.confirmationCode });
});

exports.status = asyncHandler(async (req, res) => {
  const request = /^[a-f0-9]{48}$/.test(req.params.code) && await Request.findOne({ confirmationCode: req.params.code }).select('status createdAt completedAt -_id');
  res.set('Cache-Control', 'no-store').set('X-Robots-Tag', 'noindex, nofollow').set('Referrer-Policy', 'no-referrer');
  if (!request) return res.sendStatus(404);
  const messages = { pending: 'Solicitud recibida. Pendiente de revision.', in_progress: 'Estamos revisando tu solicitud.', completed: 'La revision y el tratamiento de tu solicitud han concluido.' };
  res.type('html').send(`<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Velisse - Solicitud de privacidad</title><main><h1>Solicitud de privacidad</h1><p>${messages[request.status]}</p><p>Para consultas, escribe a <a href="mailto:privacidad@kyndrasoft.com">privacidad@kyndrasoft.com</a> con tu folio.</p></main></html>`);
});

exports.list = asyncHandler(async (req, res) => {
  const requests = await Request.find({ status: { $in: ['pending', 'in_progress'] } }).select('confirmationCode user status createdAt updatedAt').sort({ createdAt: 1 }).limit(100).lean();
  res.set('Cache-Control', 'no-store').json({ requests });
});

exports.update = asyncHandler(async (req, res) => {
  const { status, resolution } = req.validated.body;
  if (status === 'completed') {
    const pending = await Request.findOne({ confirmationCode: req.params.code, status: { $ne: 'completed' } });
    if (pending?.user) {
      const user = await User.findById(pending.user).select('socialAccounts');
      if (user?.socialAccounts?.some(account => account.provider === 'facebook' && crypto.createHmac('sha256', env.facebookAppSecret).update(`deletion:${account.providerUserId}`).digest('hex') === pending.subjectHash)) {
        return res.status(409).json({ message: 'Antes de cerrar, elimina la asociacion y los datos de Facebook conforme al procedimiento de privacidad.' });
      }
    }
  }
  const update = status === 'completed' ? { status, resolution, resolvedBy: req.user._id, completedAt: new Date() } : { status };
  const request = await Request.findOneAndUpdate({ confirmationCode: req.params.code, status: { $ne: 'completed' } }, { $set: update }, { returnDocument: 'after' }).select('confirmationCode status completedAt');
  if (!request) return res.sendStatus(404);
  res.json({ request });
});
