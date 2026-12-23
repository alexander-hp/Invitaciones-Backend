const { PutObjectCommand, S3Client } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const env = require('../config/env');
const { getPlanLimits, getEffectivePlanLimits, assertEffectivePlanFeature } = require('../config/plans');
const WhatsAppMediaAsset = require('../models/WhatsAppMediaAsset');
const asyncHandler = require('../utils/asyncHandler');
const { requireEventAccess } = require('../utils/eventAccess');
const { requestPublicMedia } = require('../utils/publicMediaRequest');
const privateMedia = require('../services/privateMedia');

const s3 = new S3Client({ region: env.awsRegion });
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const AUDIO_TYPES = new Set(['audio/mpeg', 'audio/mp3', 'audio/wav']);
const VIDEO_TYPES = new Set(['video/mp4', 'video/webm', 'video/quicktime']);
const DOCUMENT_TYPES = new Set(['application/pdf']);
const MAX_IMAGE_SIZE = 5 * 1024 * 1024;
const MAX_AUDIO_SIZE = 10 * 1024 * 1024;
const MAX_VIDEO_SIZE = 25 * 1024 * 1024;
const MAX_DOCUMENT_SIZE = 10 * 1024 * 1024;
const MIME_BY_EXTENSION = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.pdf': 'application/pdf'
};

function whatsappMediaTypeForContentType(contentType) {
  if (IMAGE_TYPES.has(contentType)) return 'image';
  if (VIDEO_TYPES.has(contentType)) return 'video';
  if (AUDIO_TYPES.has(contentType)) return 'audio';
  if (DOCUMENT_TYPES.has(contentType)) return 'document';
  return '';
}

function assertMediaAllowed({ folder, contentType, size }) {
  const isImageFolder = ['covers', 'gallery'].includes(folder);
  const isGeneralFolder = folder === 'assets';
  const isMusicFolder = folder === 'music';
  const isWhatsAppFolder = folder === 'whatsapp-media';
  const mediaType = whatsappMediaTypeForContentType(contentType);
  const allowedTypes = isMusicFolder ? AUDIO_TYPES : isWhatsAppFolder || isGeneralFolder ? null : IMAGE_TYPES;
  const maxSize = isMusicFolder
    ? MAX_AUDIO_SIZE
    : isGeneralFolder && mediaType === 'video'
      ? MAX_VIDEO_SIZE
      : isGeneralFolder && mediaType === 'audio'
        ? MAX_AUDIO_SIZE
    : isWhatsAppFolder && mediaType === 'video'
      ? MAX_VIDEO_SIZE
      : isWhatsAppFolder && mediaType === 'audio'
        ? MAX_AUDIO_SIZE
        : isWhatsAppFolder && mediaType === 'document'
          ? MAX_DOCUMENT_SIZE
          : MAX_IMAGE_SIZE;

  if (!isImageFolder && !isGeneralFolder && !isMusicFolder && !isWhatsAppFolder) {
    const error = new Error('Carpeta de asset no soportada');
    error.statusCode = 400;
    throw error;
  }
  const invalidType = isGeneralFolder
    ? !mediaType || mediaType === 'document'
    : isWhatsAppFolder
      ? !mediaType
      : !allowedTypes.has(contentType);
  if (invalidType) {
    const error = new Error(isMusicFolder ? 'Tipo de audio no soportado' : isWhatsAppFolder ? 'Tipo de media WhatsApp no soportado' : isGeneralFolder ? 'Tipo de archivo visual no soportado' : 'Tipo de imagen no soportado');
    error.statusCode = 400;
    throw error;
  }
  if (size && size > maxSize) {
    const error = new Error(
      isMusicFolder
        ? 'El audio excede 10MB'
        : isGeneralFolder && mediaType === 'video'
          ? 'El video excede 25MB'
          : isGeneralFolder && mediaType === 'audio'
            ? 'El audio excede 10MB'
        : isWhatsAppFolder && whatsappMediaType === 'video'
          ? 'El video excede 25MB'
          : isWhatsAppFolder && whatsappMediaType === 'audio'
            ? 'El audio excede 10MB'
            : isWhatsAppFolder && whatsappMediaType === 'document'
              ? 'El documento excede 10MB'
              : 'La imagen excede 5MB'
    );
    error.statusCode = 400;
    throw error;
  }
}

function buildPublicUrl(key) {
  if (env.privateMediaEnabled) return privateMedia.reference(key);
  const baseUrl = env.mediaPublicBaseUrl;
  if (baseUrl) return `${baseUrl.replace(/\/$/, '')}/${key}`;
  return `https://${env.s3Bucket}.s3.${env.awsRegion}.amazonaws.com/${key}`;
}

function requireUnsplashKey() {
  if (env.unsplashAccessKey) return env.unsplashAccessKey;
  const error = new Error('Búsqueda web no configurada. Agrega UNSPLASH_ACCESS_KEY en el backend.');
  error.statusCode = 501;
  throw error;
}

function unsplashLink(url) {
  if (!url) return '';
  const parsed = new URL(url);
  parsed.searchParams.set('utm_source', 'kyndrasoft_invitaciones');
  parsed.searchParams.set('utm_medium', 'referral');
  return parsed.toString();
}

function filenameFromUrl(url) {
  try {
    const parsed = new URL(url);
    const name = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || '');
    return name && name.includes('.') ? name.replace(/[^a-zA-Z0-9._-]/g, '-') : '';
  } catch (_error) {
    return '';
  }
}

function extensionFromFilename(filename) {
  const match = String(filename || '').toLowerCase().match(/\.[a-z0-9]+$/);
  return match ? match[0] : '';
}

function normalizeContentType(value) {
  return String(value || '').split(';')[0].trim().toLowerCase();
}

function inspectPreviewKind(type) {
  return type === 'document' ? 'document' : type;
}

async function fetchUrlMetadata(url) {
  const headers = { 'User-Agent': 'KyndraSoft-AssetInspector/1.0' };
  const probe = options => requestPublicMedia(url, { ...options, redirects: 3 }).catch(error => {
    if (error.statusCode === 400) throw error;
    return null;
  });
  let response = await probe({ method: 'HEAD', headers });
  if (!response || !response.ok || !response.headers.get('content-type')) {
    response = await probe({ method: 'GET', headers: { ...headers, Range: 'bytes=0-1023' } });
  }
  return response;
}

function isTrustedExportImageUrl(value) {
  const parsed = new URL(value);
  if (parsed.protocol !== 'https:') return false;
  const allowedHosts = new Set();
  if (env.mediaPublicBaseUrl) {
    try { allowedHosts.add(new URL(env.mediaPublicBaseUrl).hostname.toLowerCase()); } catch (_error) { /* Invalid optional base URL. */ }
  }
  if (env.s3Bucket) {
    allowedHosts.add(`${env.s3Bucket}.s3.amazonaws.com`.toLowerCase());
    allowedHosts.add(`${env.s3Bucket}.s3.${env.awsRegion}.amazonaws.com`.toLowerCase());
  }
  return allowedHosts.has(parsed.hostname.toLowerCase());
}

exports.exportImage = asyncHandler(async (req, res) => {
  let url = String(req.validated.query.url || '').trim();
  if (env.privateMediaEnabled) {
    const media = privateMedia.parseReference(url);
    if (!media) return res.status(400).json({ message: 'La imagen no pertenece al almacenamiento configurado' });
    const ticket = new URL(url).searchParams.get('ticket');
    if (media.owner !== String(req.user._id) && !privateMedia.verifyTicket(media.key, ticket)) return res.sendStatus(404);
    url = await privateMedia.downloadUrl(media.key);
  }
  if (!isTrustedExportImageUrl(url)) {
    const error = new Error('La imagen no pertenece al almacenamiento configurado');
    error.statusCode = 400;
    throw error;
  }
  const response = await requestPublicMedia(url, { method: 'GET', maxBytes: MAX_IMAGE_SIZE,
    headers: { 'User-Agent': 'KyndraSoft-Export/1.0' } });
  const contentType = normalizeContentType(response.headers.get('content-type'));
  const contentLength = Number(response.headers.get('content-length') || 0);
  if (!response.ok || !IMAGE_TYPES.has(contentType) || contentLength > MAX_IMAGE_SIZE) {
    const error = new Error('No fue posible preparar la imagen para exportación');
    error.statusCode = 400;
    throw error;
  }
  const buffer = response.buffer;
  if (buffer.length > MAX_IMAGE_SIZE) {
    const error = new Error('La imagen supera el límite permitido');
    error.statusCode = 413;
    throw error;
  }
  res.set('Cache-Control', 'private, max-age=300');
  res.type(contentType).send(buffer);
});

exports.inspectUrl = asyncHandler(async (req, res) => {
  const url = String(req.validated.body.url || '').trim();
  const parsed = new URL(url);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    const error = new Error('URL debe iniciar con http o https');
    error.statusCode = 400;
    throw error;
  }

  const warnings = [];
  let targetUrl = url;
  if (env.privateMediaEnabled) {
    const ref = privateMedia.parseReference(url);
    if (ref) {
      if (ref.owner !== String(req.user._id)) return res.sendStatus(404);
      targetUrl = await privateMedia.downloadUrl(ref.key, 'HEAD');
    }
  }
  const response = await fetchUrlMetadata(targetUrl);
  if (!response) {
    const error = new Error('No se pudo consultar la URL');
    error.statusCode = 400;
    throw error;
  }

  const filename = filenameFromUrl(url) || 'whatsapp-media';
  const extensionMime = MIME_BY_EXTENSION[extensionFromFilename(filename)];
  const headerMime = normalizeContentType(response.headers.get('content-type'));
  const mimetype = whatsappMediaTypeForContentType(headerMime) ? headerMime : extensionMime;
  const type = whatsappMediaTypeForContentType(mimetype || '');
  const size = Number(response.headers.get('content-length') || 0) || undefined;

  if (!response.ok && response.status !== 206) warnings.push(`La URL respondio HTTP ${response.status}`);
  if (!headerMime) warnings.push('El servidor no envio Content-Type; se intento inferir por extension.');
  if (headerMime && !whatsappMediaTypeForContentType(headerMime) && extensionMime) warnings.push(`Content-Type "${headerMime}" no es soportado; se uso la extension del archivo.`);
  if (!type) {
    const error = new Error('La URL no parece ser media WhatsApp soportada');
    error.statusCode = 400;
    error.details = { contentType: headerMime, filename };
    throw error;
  }

  res.json({
    url,
    type,
    mimetype,
    filename,
    size,
    previewKind: inspectPreviewKind(type),
    previewUrl: env.privateMediaEnabled && privateMedia.parseReference(url) ? privateMedia.uploadReference(privateMedia.parseReference(url).key) : url,
    warnings
  });
});

exports.createUploadUrl = asyncHandler(async (req, res) => {
  if (!env.s3Bucket) {
    const error = new Error('AWS_S3_BUCKET no configurado');
    error.statusCode = 501;
    throw error;
  }

  const { fileName, contentType, folder = 'assets', event: eventId, size } = req.validated.body;
  assertMediaAllowed({ folder, contentType, size });
  let event = null;
  let ownerPlanUser = req.user;
  if (eventId) {
    const access = await requireEventAccess({ eventId, user: req.user, permission: folder === 'whatsapp-media' ? 'manage_guests' : 'edit_event', select: '_id plan planExpiresAt' });
    event = access.event;
    ownerPlanUser = access.ownerPlanUser;
  }
  const limits = event ? getEffectivePlanLimits(ownerPlanUser, event) : getPlanLimits(req.user);
  if (folder === 'music' && !limits.music) {
    const error = new Error('La musica requiere Evento Individual o Pro');
    error.statusCode = 402;
    throw error;
  }
  if (folder === 'whatsapp-media') {
    if (env.privateMediaEnabled && !event) return res.status(400).json({ message: 'Selecciona un evento para subir el adjunto' });
    assertEffectivePlanFeature(ownerPlanUser, event, 'attachments', 'Los archivos adjuntos en mensajería están disponibles desde el plan Essential');
  }

  const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, '-');
  const assetOwner = event ? event.owner : req.user._id;
  const scope = env.privateMediaEnabled && event ? `${event._id}/` : '';
  const key = `${folder}/${assetOwner}/${scope}${require('node:crypto').randomUUID()}-${safeName}`;
  if (env.privateMediaEnabled && !size) return res.status(400).json({ message: 'Indica el tamano del archivo' });
  const command = new PutObjectCommand({ Bucket: env.s3Bucket, Key: key, ContentType: contentType, ...(env.privateMediaEnabled ? { ContentLength: size } : {}) });
  let uploadUrl;
  try {
    uploadUrl = await getSignedUrl(s3, command, { expiresIn: 300, ...(env.privateMediaEnabled ? { signableHeaders: new Set(['content-type', 'content-length']) } : {}) });
  } catch (error) {
    console.warn('S3 presigned URL failed:', {
      bucketConfigured: Boolean(env.s3Bucket),
      region: env.awsRegion,
      code: error.code,
      message: error.message
    });
    const signingError = new Error('No se pudo preparar la subida a S3. Revisa region, bucket y credenciales AWS.');
    signingError.statusCode = 502;
    throw signingError;
  }

  res.json({ key, uploadUrl, publicUrl: privateMedia.uploadReference(key) || buildPublicUrl(key) });
});

exports.readPrivateMedia = asyncHandler(async (req, res) => {
  const key = req.params[0];
  res.set('Cache-Control', 'private, no-store');
  res.set('Referrer-Policy', 'no-referrer');
  if (!env.privateMediaEnabled || !privateMedia.verifyTicket(key, req.query.ticket)) return res.sendStatus(404);
  if (!['GET','HEAD'].includes(req.method)) return res.sendStatus(405);
  res.redirect(302, await privateMedia.downloadUrl(key, req.method));
});

exports.searchImages = asyncHandler(async (req, res) => {
  const accessKey = requireUnsplashKey();
  const params = new URLSearchParams({
    query: req.validated.query.q,
    page: String(req.validated.query.page || 1),
    per_page: '18',
    content_filter: 'high'
  });
  if (req.validated.query.orientation) params.set('orientation', req.validated.query.orientation);
  const response = await fetch(`https://api.unsplash.com/search/photos?${params}`, {
    headers: { Authorization: `Client-ID ${accessKey}`, 'Accept-Version': 'v1' }
  });
  if (!response.ok) {
    const error = new Error(response.status === 403 || response.status === 429 ? 'Límite de búsqueda de imágenes alcanzado.' : 'No fue posible buscar imágenes.');
    error.statusCode = response.status === 429 ? 429 : 502;
    throw error;
  }
  const data = await response.json();
  const images = (data.results || []).map((photo) => ({
    id: photo.id,
    thumbUrl: photo.urls?.small,
    url: photo.urls?.regular,
    width: photo.width,
    height: photo.height,
    color: photo.color,
    alt: photo.alt_description || photo.description || '',
    photographer: photo.user?.name || photo.user?.username || 'Unsplash',
    photographerUrl: unsplashLink(photo.user?.links?.html),
    sourceUrl: unsplashLink(photo.links?.html),
    downloadLocation: photo.links?.download_location
  })).filter((photo) => photo.url && photo.downloadLocation);
  res.json({ images, total: data.total || images.length, totalPages: data.total_pages || 1 });
});

exports.trackWebImage = asyncHandler(async (req, res) => {
  const accessKey = requireUnsplashKey();
  const downloadUrl = new URL(req.validated.body.downloadLocation);
  if (downloadUrl.protocol !== 'https:' || downloadUrl.hostname !== 'api.unsplash.com' || !/^\/photos\/[^/]+\/download$/.test(downloadUrl.pathname)) {
    const error = new Error('Referencia de imagen web inválida');
    error.statusCode = 400;
    throw error;
  }
  const response = await fetch(downloadUrl, {
    headers: { Authorization: `Client-ID ${accessKey}`, 'Accept-Version': 'v1' }
  });
  if (!response.ok) {
    const error = new Error('No fue posible registrar el uso de la imagen.');
    error.statusCode = 502;
    throw error;
  }
  res.json({ tracked: true });
});

exports.createWhatsAppMedia = asyncHandler(async (req, res) => {
  const { event, ownerPlanUser } = await requireEventAccess({ eventId: req.params.eventId, user: req.user, permission: 'manage_guests', select: '_id plan planExpiresAt' });
  assertEffectivePlanFeature(ownerPlanUser, event, 'attachments', 'Los archivos adjuntos en mensajería están disponibles desde el plan Essential');

  const payload = req.validated.body;
  if (env.privateMediaEnabled) {
    const media = privateMedia.parseReference(payload.url);
    if (!media || media.key !== payload.key || media.folder !== 'whatsapp-media' || media.owner !== String(event.owner) || media.event !== String(event._id)) return res.status(400).json({ message: 'Adjunto no autorizado' });
  }
  const asset = await WhatsAppMediaAsset.create({
    owner: event.owner,
    event: event._id,
    key: payload.key,
    url: payload.url,
    type: payload.type,
    fileName: payload.fileName,
    mimetype: payload.mimetype,
    size: payload.size,
    caption: payload.caption
  });

  res.status(201).json({ asset: privateMedia.albumView(asset, [asset], privateMedia.PRIVATE_SECONDS) });
});

exports.listWhatsAppMedia = asyncHandler(async (req, res) => {
  const { event, ownerPlanUser } = await requireEventAccess({ eventId: req.params.eventId, user: req.user, permission: 'manage_guests', select: '_id plan planExpiresAt' });
  assertEffectivePlanFeature(ownerPlanUser, event, 'attachments', 'Los archivos adjuntos en mensajería están disponibles desde el plan Essential');

  const assets = await WhatsAppMediaAsset.find({ owner: event.owner, event: event._id, active: true }).sort('-createdAt');
  res.json({ assets: privateMedia.albumView(assets, assets, privateMedia.PRIVATE_SECONDS) });
});

exports.deleteWhatsAppMedia = asyncHandler(async (req, res) => {
  const { event, ownerPlanUser } = await requireEventAccess({ eventId: req.params.eventId, user: req.user, permission: 'manage_guests', select: '_id plan planExpiresAt' });
  assertEffectivePlanFeature(ownerPlanUser, event, 'attachments', 'Los archivos adjuntos en mensajería están disponibles desde el plan Essential');
  const asset = await WhatsAppMediaAsset.findOneAndUpdate(
    { _id: req.params.assetId, event: event._id, owner: event.owner },
    { active: false },
    { new: true }
  );
  if (!asset) {
    const error = new Error('Media WhatsApp no encontrada');
    error.statusCode = 404;
    throw error;
  }
  res.json({ asset });
});
