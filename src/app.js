const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');
const mongoose = require('mongoose');
const { randomUUID } = require('node:crypto');
const env = require('./config/env');
const routes = require('./routes');
const { notFound, errorHandler } = require('./middleware/error');
const paymentController = require('./controllers/paymentController')

const app = express();
if (env.trustedProxies.length) app.set('trust proxy', env.trustedProxies);

app.use((req, res, next) => {
  req.requestId = randomUUID();
  res.setHeader('X-Request-Id', req.requestId);
  next();
});

// Match route patterns after routing, never log URLs containing access or reset tokens.
morgan.token('route-pattern', req => req.route ? req.baseUrl + req.route.path : 'unmatched');
app.use(morgan((tokens, req, res) => env.nodeEnv === 'production'
  ? JSON.stringify({
    type: 'http_request',
    requestId: req.requestId,
    method: req.method,
    route: tokens['route-pattern'](req, res),
    status: Number(tokens.status(req, res)) || 0,
    durationMs: Number(tokens['total-time'](req, res)) || 0
  })
  : morgan.dev(tokens, req, res), {
  skip: req => env.nodeEnv !== 'production' && ['/api/guests/whatsapp-pass/', '/api/email-preferences/unsubscribe/'].some(path => req.originalUrl.startsWith(path))
}));

app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use((req, res, next) => {
  const isExternalApi = req.path.startsWith('/api/external');
  const allowedOrigins = new Set([
    env.clientUrl,
    env.frontendUrl,
    ...env.externalAllowedOrigins
  ].filter(Boolean));
  cors({
    credentials: true,
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      // Opt-out confirmation is served by the API itself, not the SPA.
      if (req.path.startsWith('/api/email-preferences/') && env.apiPublicBaseUrl) {
        try {
          if (origin === new URL(env.apiPublicBaseUrl).origin) return callback(null, true);
        } catch { /* The release audit rejects invalid public URLs. */ }
      }
      if (origin === 'null' && env.nodeEnv !== 'production') return callback(null, true);
      if (origin === 'capacitor://localhost' || origin === 'ionic://localhost') return callback(null, true);
      if (allowedOrigins.has(origin)) return callback(null, true);
      if (env.nodeEnv !== 'production' && (
        /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/.test(origin) ||
        /https?:\/\/[^/]+\.(loca\.lt|ngrok-free\.app|ngrok\.io|trycloudflare\.com|lhr\.life)(:\d+)?$/.test(origin)
      )) return callback(null, true);
      const error = new Error('Origen no permitido por CORS');
      error.statusCode = 403;
      return callback(error);
    }
  })(req, res, next);
});
app.post(
  '/webhook',
  express.raw({ type: 'application/json' }),
  paymentController.webhook
);

app.get('/health', (_req, res) => res.json({ ok: true, service: 'invitaciones-api' }));
app.get('/ready', (_req, res) => {
  const ready = mongoose.connection.readyState === 1;
  res.status(ready ? 200 : 503).json({ ok: ready });
});

app.use(rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1500,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => env.nodeEnv !== 'production'
}));

app.use(express.json({
  limit: '2mb',
  verify: (req, _res, buf) => {
    req.rawBody = buf;
  }
}));
app.use(express.urlencoded({ extended: true }));

// Never persist temporary read tickets copied back from editor/API responses.
app.use((req, _res, next) => {
  // A media URL may span multiple parts. Normalize only after reassembly.
  const draft = /^\/api\/invitations\/[a-f0-9]{24}\/draft(\/parts|\/complete)?\/?$/i.exec(req.path);
  if (draft && req.rawBody?.length > 8192) return _res.status(413).json({ message: 'Cambio demasiado grande.' });
  if (draft?.[1]?.toLowerCase() === '/parts' && req.method === 'PUT') return next();
  if (req.body && env.privateMediaEnabled && /^(POST|PATCH|PUT)$/.test(req.method) && /^\/api\/(?:invitations|events|visual-design-templates|templates|assets|guests)(?:\/|$)/.test(req.path)) {
    req.body = require('./services/privateMedia').canonicalize(req.body);
  }
  next();
});
app.use('/api', (_req, res, next) => {
  if (env.privateMediaEnabled) res.set('Cache-Control', 'private, no-store');
  next();
});

const fs = require('fs');
const path = require('path');

app.get('/api/qa-checklist', (_req, res) => {
  if (env.nodeEnv === 'production') return res.sendStatus(404);
  const filePath = path.resolve(__dirname, '../../Invitaciones-Frontend/.agents/docs/checklist-verificacion-release.md');
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ message: 'Archivo no encontrado' });
  }
  const content = fs.readFileSync(filePath, 'utf8');
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.send(content);
});

app.post('/api/qa-checklist', express.text({ type: '*/*' }), (req, res) => {
  if (env.nodeEnv === 'production') return res.sendStatus(404);
  const filePath = path.resolve(__dirname, '../../Invitaciones-Frontend/.agents/docs/checklist-verificacion-release.md');
  let content = req.body;
  if (typeof content === 'object' && content !== null && content.markdown) {
    content = content.markdown;
  }
  if (typeof content === 'string' && content.trim()) {
    fs.writeFileSync(filePath, content, 'utf8');
    return res.json({ ok: true, message: 'Checklist sincronizado en disco exitosamente' });
  }
  res.status(400).json({ message: 'Contenido inválido' });
});

const http = require('http');
app.all('/api/media/*', (req, res) => {
  // This proxy is only for local MinIO development. Production uses configured S3/CDN URLs.
  if (env.nodeEnv === 'production') return res.sendStatus(404);
  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  const mediaPath = req.params[0];
  if (!mediaPath) return res.status(404).end();

  const queryIndex = req.url.indexOf('?');
  const queryString = queryIndex !== -1 ? req.url.slice(queryIndex) : '';
  const targetPath = '/' + mediaPath + queryString;

  const headers = { ...req.headers };
  // Crucial: MinIO signed URL was generated with Host 127.0.0.1:9000
  headers.host = '127.0.0.1:9000';
  delete headers.authorization;
  delete headers.cookie;

  const proxyReq = http.request({
    host: '127.0.0.1',
    port: 9000,
    method: req.method,
    path: targetPath,
    headers: headers
  }, (proxyRes) => {
    const resHeaders = {
      ...proxyRes.headers,
      'Access-Control-Allow-Origin': req.headers.origin || '*',
      'Access-Control-Allow-Methods': 'GET, PUT, POST, DELETE, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Expose-Headers': 'ETag, Location',
      'Cross-Origin-Resource-Policy': 'cross-origin'
    };
    if (proxyRes.statusCode >= 400 && req.method === 'GET') {
      return res.status(proxyRes.statusCode).end();
    }
    res.writeHead(proxyRes.statusCode, resHeaders);
    proxyRes.pipe(res);
  });

  proxyReq.on('error', (err) => {
    console.warn('Media proxy error:', err.message);
    if (!res.headersSent) res.status(502).json({ message: 'Error de conexión con el servidor de medios.' });
  });

  if (['GET', 'HEAD'].includes(req.method)) {
    proxyReq.end();
  } else {
    req.pipe(proxyReq);
  }
});

app.use('/api', routes);
app.use(notFound);
app.use(errorHandler);

module.exports = app;
