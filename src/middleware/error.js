const env = require('../config/env');

function notFound(req, _res, next) {
  const error = new Error(env.nodeEnv === 'production' ? 'Ruta no encontrada' : `Ruta no encontrada: ${req.originalUrl}`);
  error.statusCode = 404;
  next(error);
}

function errorHandler(error, req, res, _next) {
  let statusCode = error.statusCode;
  if (!statusCode && ['JsonWebTokenError', 'TokenExpiredError', 'NotBeforeError'].includes(error.name)) {
    return res.status(401).json({ message: 'Sesion invalida o vencida' });
  }
  if (!statusCode && (error.name === 'ValidationError' || error.name === 'CastError')) {
    statusCode = 400;
  }
  statusCode = statusCode || 500;
  if (env.nodeEnv === 'production' && statusCode >= 500) {
    console.error(JSON.stringify({ type: 'request_error', requestId: req.requestId, status: statusCode }));
    return res.status(statusCode).json({ message: 'No se pudo completar la solicitud.', requestId: req.requestId });
  }
  if (env.nodeEnv !== 'production' && statusCode === 400 && error.details) {
    console.error('Validation Error Details:', JSON.stringify(error.details, null, 2));
  }
  let message = error.message || 'Error interno';
  if (error.name === 'ValidationError' && error.errors) {
    const errorKeys = Object.keys(error.errors);
    if (errorKeys.length > 0) {
      const messages = errorKeys.map((k) => error.errors[k]?.message || `${k} es inválido`).filter(Boolean);
      if (messages.length > 0) {
        message = messages.join('. ');
      }
    }
  }
  res.status(statusCode).json({
    message,
    code: error.code || undefined,
    feature: error.feature || undefined,
    requiredPlan: error.requiredPlan || undefined,
    expiresAt: error.expiresAt || undefined,
    details: error.details || undefined,
    accessGate: error.accessGate || (error.details && error.details.accessGate) || undefined
  });
}

module.exports = { notFound, errorHandler };
