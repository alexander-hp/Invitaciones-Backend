const jwt = require('jsonwebtoken');
const { S3Client, GetObjectCommand, HeadObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const env = require('../config/env');

const s3 = new S3Client({ region: env.awsRegion });
// Only the isolated local launcher can issue HTTP media references on loopback.
const localMedia = env.nodeEnv === 'development' && process.env.VELISSE_LOCAL_MEDIA === '1'
  && process.env.AWS_ENDPOINT_URL_S3 === 'http://127.0.0.1:14566' && env.s3Bucket === 'velisse-dev-media';
// Both isolated launchers share the local database and bucket, not signing keys.
const localOrigins = localMedia ? ['http://127.0.0.1:4000', 'http://127.0.0.1:4008'] : [];
const mediaUrls = /https?:\/\/[^\s"'<>`(),;]+/gi;
function allowedBase(url) {
  return url.protocol === 'https:' || localOrigins.includes(url.origin);
}
const AUDIENCE = 'velisse-media-read';
const DESIGN_FOLDERS = new Set(['assets', 'covers', 'gallery', 'music']);
const FOLDERS = new Set([...DESIGN_FOLDERS, 'album', 'whatsapp-media']);
const PRIVATE_SECONDS = 3600;
const PUBLIC_SECONDS = 900;

function parseKey(key) {
  if (typeof key !== 'string' || key.length > 500) return null;
  const parts = key.split('/');
  if (![3,4].includes(parts.length) || !FOLDERS.has(parts[0]) || !/^[a-f0-9]{24}$/.test(parts[1])) return null;
  if (parts.length === 4 && !/^[a-f0-9]{24}$/.test(parts[2])) return null;
  if (parts[0] === 'album' && parts.length !== 4) return null;
  if (parts.slice(2).some(part => !/^[a-zA-Z0-9._-]+$/.test(part) || part === '.' || part === '..')) return null;
  return { key, folder: parts[0], owner: parts[1], event: parts.length === 4 ? parts[2] : null };
}

function canonicalBase() {
  const url = new URL(env.privateMediaApiBaseUrl || env.apiPublicBaseUrl);
  if (!allowedBase(url) || (url.protocol === 'http:' && url.port !== String(env.port)) ||
      url.username || url.password || url.search || url.hash || !/\/api\/?$/.test(url.pathname)) {
    throw new Error('Private media requires a canonical HTTPS API URL');
  }
  return url.href.replace(/\/$/, '') + '/assets/file';
}

function bases() {
  const configured = [canonicalBase(), env.mediaPublicBaseUrl, ...env.mediaLegacyBaseUrls];
  for (const origin of localOrigins) {
    const base = origin + '/api/assets/file';
    if (base !== configured[0]) configured.push(base);
  }
  if (env.s3Bucket) configured.push(`https://${env.s3Bucket}.s3.${env.awsRegion}.amazonaws.com`, `https://${env.s3Bucket}.s3.amazonaws.com`);
  return configured.filter(Boolean).map(value => {
    const url = new URL(value);
    if (!allowedBase(url) || url.username || url.password || url.search || url.hash) throw new Error('Invalid managed media base');
    return { origin: url.origin, path: url.pathname.replace(/\/$/, '') + '/' };
  });
}

function parseReference(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.username || url.password || url.hash || /(?:\/|%2f)(?:\.{1,2}|%2e(?:%2e)?)(?:\/|%2f)/i.test(value) || /\\/.test(value)) return null;
  for (const base of bases()) {
    if (url.origin !== base.origin || !url.pathname.startsWith(base.path)) continue;
    try {
      const raw = url.pathname.slice(base.path.length);
      const key = decodeURIComponent(raw);
      // Keys produced by Velisse use plain ASCII path components. Reject encoded separators.
      if (raw !== key) return null;
      const parsed = parseKey(key);
      if (parsed) return parsed;
    } catch { return null; }
  }
  return null;
}

function reference(key) {
  if (!parseKey(key)) throw new Error('Invalid managed media key');
  return `${canonicalBase()}/${key}`;
}

function ticketUrl(key, seconds) {
  const ticket = jwt.sign({ key }, env.jwtSecret, { audience: AUDIENCE, algorithm: 'HS256', expiresIn: seconds });
  return `${reference(key)}?ticket=${ticket}`;
}

function verifyTicket(key, ticket) {
  if (!parseKey(key) || typeof ticket !== 'string' || ticket.length > 2000) return false;
  try {
    const claims = jwt.verify(ticket, env.jwtSecret, { audience: AUDIENCE, algorithms: ['HS256'] });
    return claims.key === key;
  } catch { return false; }
}

// Transform only complete URLs, including URLs embedded in the existing HTML/CSS fields.
// Unknown URLs and bundled static assets are untouched; managed keys are never fetched from the input host.
function mapTree(value, mapper) {
  if (typeof value === 'string') return value.replace(mediaUrls, candidate => mapper(candidate));
  if (Array.isArray(value)) return value.map(item => mapTree(item, mapper));
  if (value && typeof value === 'object' && !(value instanceof Date) && !Buffer.isBuffer(value)) {
    if (value.toObject) return mapTree(value.toObject({ flattenMaps: true }), mapper);
    if (value instanceof Map) return mapTree(Object.fromEntries(value), mapper);
    if (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapTree(item, mapper)]));
    }
  }
  return value;
}

function canonicalize(value) {
  if (!env.privateMediaEnabled) return value;
  return mapTree(value, url => {
    const media = parseReference(url);
    return media ? reference(media.key) : url;
  });
}

function signTree(value, { owners = [], event = null, keys = [], folders = DESIGN_FOLDERS, seconds = PUBLIC_SECONDS } = {}) {
  if (!env.privateMediaEnabled) return value;
  const authorizedOwners = new Set(owners.filter(Boolean).map(String));
  const authorizedKeys = new Set(keys.filter(Boolean));
  const cache = new Map();
  return mapTree(value, url => {
    const media = parseReference(url);
    if (!media) return url;
    if (!authorizedKeys.has(media.key) && !(authorizedOwners.has(media.owner) && folders.has(media.folder) && (!event || media.event === String(event)))) return reference(media.key);
    if (!cache.has(media.key)) cache.set(media.key, ticketUrl(media.key, seconds));
    return cache.get(media.key);
  });
}

function publicTemplateContent(template) {
  const value = JSON.parse(JSON.stringify(template));
  if (value.accessScreen) delete value.accessScreen.eventPin;
  for (const field of ['design', 'passDesign']) {
    if (value[field]) value[field] = publicContent({ visualDesign: value[field] }).visualDesign;
  }
  return value;
}

function publicTemplate(template, seconds = PUBLIC_SECONDS) {
  if (!env.privateMediaEnabled) return template;
  return signTree(publicTemplateContent(template), { owners: [template.owner?._id || template.owner], seconds });
}

function ownerView(value, owner, event = null) {
  return signTree(value, { owners: [owner], event, folders: DESIGN_FOLDERS, seconds: PRIVATE_SECONDS });
}

function albumView(value, assets, seconds = PUBLIC_SECONDS) {
  if (!env.privateMediaEnabled) return value;
  return signTree(value, { keys: assets.map(asset => {
    const ref = parseReference(asset.url);
    if (!ref || !['album', 'whatsapp-media'].includes(ref.folder)) return null;
    if (asset.key && asset.key !== ref.key) return null;
    return ref.key;
  }), seconds });
}

function uploadReference(key) {
  return env.privateMediaEnabled ? ticketUrl(key, PRIVATE_SECONDS) : null;
}

function referencedKeys(value, owner, folders = DESIGN_FOLDERS) {
  const result = new Set();
  mapTree(value, url => {
    const media = parseReference(url);
    if (media && media.owner === String(owner) && folders.has(media.folder)) result.add(media.key);
    return url;
  });
  return [...result];
}

// A visual asset library can contain unused uploads. Only sign assets referenced by the rendered design.
function publicContent(value) {
  if (!env.privateMediaEnabled) return value;
  const content = JSON.parse(JSON.stringify(value || {}));
  delete content.privateAlbum;
  delete content.visualDesignDraft;
  delete content.passDesignDraft;
  if (content.visualDesign?.active === false) delete content.visualDesign;
  if (content.accessScreen) delete content.accessScreen.eventPin;
  for (const design of [content.visualDesign, content.passDesign]) {
    if (!design) continue;
    if (design.accessScreen) delete design.accessScreen.eventPin;
    const assets = design.assets || [];
    delete design.assets;
    // Hidden layers may be revealed by a configured interaction. Keep the published layout intact.
    const used = new Set();
    mapTree(design, url => { const media = parseReference(url); used.add(media?.key || url); return url; });
    design.assets = assets.filter(asset => used.has(parseReference(asset.url)?.key || asset.url));
  }
  return content;
}

async function invitationView(value, invitation, seconds = PUBLIC_SECONDS, restrictEvent = false) {
  if (!env.privateMediaEnabled) return value;
  const owner = invitation.owner?._id || invitation.owner;
  // Reusable community designs retain access to the author's published assets, never their whole library.
  let keys = [];
  if (invitation.sourceVisualTemplate) {
    const Template = require('../models/VisualDesignTemplate');
    const template = await Template.findOne({ _id: invitation.sourceVisualTemplate, isPublic: true, status: { $in: ['published', 'featured'] } }).lean();
    if (template) keys = referencedKeys(publicTemplateContent(template), template.owner);
  }
  return signTree(value, { owners: [owner], event: restrictEvent ? invitation.event?._id || invitation.event : null, keys, seconds });
}

async function resolveRenderMedia(value) {
  // Renderers on the host cannot use an IP-gated CloudFront URL from inside Docker.
  const keys = new Map();
  mapTree(value, url => {
    const ref = parseReference(url);
    if (ref && verifyTicket(ref.key, new URL(url).searchParams.get('ticket'))) keys.set(ref.key, null);
    return url;
  });
  await Promise.all([...keys.keys()].map(async key => keys.set(key, await downloadUrl(key))));
  return mapTree(value, url => {
    const ref = parseReference(url);
    return ref && keys.has(ref.key) ? keys.get(ref.key) : url;
  });
}

async function downloadUrl(key, method = 'GET') {
  if (!env.s3Bucket || !parseKey(key)) throw new Error('Managed media unavailable');
  const Command = method === 'HEAD' ? HeadObjectCommand : GetObjectCommand;
  return getSignedUrl(s3, new Command({
    Bucket: env.s3Bucket,
    Key: key,
    ResponseCacheControl: 'private, no-store',
    // Files can be displayed as images/video/audio, but never interpreted as same-origin HTML.
    ResponseContentDisposition: 'inline'
  }), { expiresIn: 300 });
}

async function whatsappAttachment(media, owner, event) {
  if (!env.privateMediaEnabled || !media?.url) return media;
  const ref = parseReference(media.url);
  if (!ref) return media;
  const Asset = require('../models/WhatsAppMediaAsset');
  const asset = ref.folder === 'whatsapp-media' && ref.owner === String(owner) && ref.event === String(event)
    ? await Asset.findOne({ key: ref.key, owner, event, active: true }) : null;
  if (!asset) throw Object.assign(new Error('Adjunto no autorizado para este evento'), { statusCode: 404 });
  return { ...media, url: ticketUrl(ref.key, PUBLIC_SECONDS), mimetype: asset.mimetype, type: asset.type, filename: asset.fileName };
}

module.exports = { parseKey, parseReference, reference, canonicalize, signTree, ownerView, albumView, uploadReference, verifyTicket, downloadUrl, referencedKeys, publicContent, publicTemplate, invitationView, resolveRenderMedia, whatsappAttachment, DESIGN_FOLDERS, FOLDERS, PRIVATE_SECONDS, PUBLIC_SECONDS };
