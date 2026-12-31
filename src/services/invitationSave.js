const mongoose = require('mongoose');
const { z } = require('../utils/validate');
const { canonicalize } = require('./privateMedia');
function parse(schema, value) {
  const result = schema.safeParse(value);
  if (!result.success) {
    const error = new Error('Datos de invitación inválidos.');
    error.statusCode = 400;
    error.details = { issues: result.error.issues.map(({ path, message }) => ({ path: ['body', ...path], message })) };
    throw error;
  }
  return result.data;
}

// Staging is separate from invitations: incomplete transfers never become drafts.
const partSchema = new mongoose.Schema({
  _id: String,
  data: { type: String, required: true },
  expiresAt: { type: Date, required: true, expires: 0 }
}, { versionKey: false });
const Part = mongoose.models.InvitationSavePart || mongoose.model('InvitationSavePart', partSchema);
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_PARTS = 400;
const objectId = z.string().regex(/^[a-f0-9]{24}$/);
const transfer = z.object({
  upload: z.string().regex(/^[a-f0-9]{32}$/),
  count: z.number().int().min(2).max(MAX_PARTS),
  bytes: z.number().int().min(1).max(MAX_BYTES),
  revision: z.string().datetime()
}).strict();
const change = z.object({
  revision: z.string().datetime(),
  fields: z.object({ slug: z.string(), template: z.string().nullable(), accessMode: z.string() }).partial().strict(),
  content: z.record(z.string(), z.unknown()),
  rsvpSettings: z.record(z.string(), z.unknown()),
  clear: z.array(z.string().max(100)).max(150)
}).strict();

function fail(statusCode, message) {
  throw Object.assign(new Error(message), { statusCode });
}

function checkVersion(current, revision) {
  if (!current) fail(404, 'Invitación no encontrada.');
  if (current.updatedAt?.toISOString() !== revision) {
    fail(409, 'La invitación cambió en otra sesión. Conserva tu copia y revisa la versión más reciente.');
  }
}

function mergeChanges(current, input, schema) {
  const delta = parse(change, input);
  checkVersion(current, delta.revision);
  const body = { ...delta.fields };
  const cleared = new Set(delta.clear);
  for (const section of ['content', 'rsvpSettings']) {
    const removed = delta.clear.filter(k => k.startsWith(section + '.'));
    if (!removed.length && !Object.keys(delta[section]).length) continue;
    // Validate only client fields. Persisted media, legacy defaults and subdocument
    // IDs must not be reparsed as untrusted new input or dropped by strict Zod objects.
    const incoming = parse(schema, canonicalize({ [section]: delta[section] }))[section];
    const merged = { ...current[section] };
    for (const key of Object.keys(delta[section])) {
      if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(key) || ['constructor', 'prototype'].includes(key)) {
        fail(400, 'Campo de edición inválido.');
      }
      merged[key] = incoming[key];
    }
    let changed = Object.keys(delta[section]).length > 0;
    for (const key of removed) {
      const field = key.slice(section.length + 1);
      if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(field) || ['constructor','prototype'].includes(field) || Object.hasOwn(delta[section], field)) fail(400, 'Campo inválido.');
      // Validate optional keys even when a browser default never existed in Mongo.
      parse(schema, { [section]: { [field]: undefined } });
      if (Object.hasOwn(merged, field)) {
        delete merged[field];
        changed = true;
      }
      cleared.delete(key);
    }
    if (changed) body[section] = merged;
  }
  if (cleared.size) fail(400, 'Solo se pueden quitar campos del contenido o confirmación.');
  const validated = Object.keys(delta.fields).length ? parse(schema, delta.fields) : {};
  if (!Object.keys(body).length && !delta.clear.length) fail(400, 'No hay cambios para guardar.');
  return { ...body, ...validated };
}

function editedSections(delta) {
  const result = new Set();
  if (Object.keys(delta.rsvpSettings).length) result.add('rsvp');
  if (delta.fields.accessMode) result.add('access');
  if (delta.fields.slug) result.add('content');
  const keys = [...Object.keys(delta.content), ...delta.clear.map(k=>k.split('.')[1])];
  const fields = {
    content:['headline','subheadline','brandLogoUrl','brandMonogramUrl','passLogoUrl','hideBranding'],
    story:['storyBody','storyTitle','message'], access:['accessScreen'], style:['palette'],
    backgroundMusic:['musicUrl','sectionMusic','sectionMusicCues','musicSettings'],
    gallery:['gallery','galleryItems','coverImageUrl','gallerySettings'],
    guestAlbum:['privateAlbum','moderationSettings'],dedications:['dedicationSettings'],
    songRequests:['songRequestSettings'], giftRegistry:['giftRegistry'],digitalEnvelope:['digitalEnvelope'],
    itinerary:['itinerary'],locations:['locations'],lodging:['lodging']
  };
  for (const [section,names] of Object.entries(fields)) {
    if (names.some(name=>keys.includes(name))) result.add(section);
  }
  if (keys.some(k=>k.startsWith('dressCode'))) result.add('dressCode');
  return [...result];
}

function routes(router, { Invitation, update, schema, protectPart = Part }) {
  const handler = require('../utils/asyncHandler');
  const ownerFilter = req => ({ _id: parse(objectId, req.params.id), owner: req.user._id });
  const partKey = (req, meta, index) =>
    [req.user._id, req.params.id, meta.revision, meta.upload, meta.count, meta.bytes, index].join(':');
  const apply = async (req, res, next, input) => {
    const current = await Invitation.findOne(ownerFilter(req)).select('updatedAt content rsvpSettings').lean();
    req.validated = { body: mergeChanges(current, input, schema) };
    if (!Object.keys(req.validated.body).length) {
      // Acknowledge redundant removals without creating a revision or editing published content.
      const invitation = await Invitation.findOne(ownerFilter(req));
      checkVersion(invitation, input.revision);
      const media = require('./privateMedia');
      return res.json({ invitation: await media.invitationView(invitation, invitation, media.PRIVATE_SECONDS) });
    }
    req.saveRevision = new Date(input.revision);
    req.editedSections = editedSections({ ...input, clear: input.clear.filter(key => {
      const [section, field] = key.split('.');
      return Object.hasOwn(current[section] || {}, field);
    }) });
    req.accessScreenChanged = Object.hasOwn(input.content, 'accessScreen');
    req.brandingInherited = !Object.hasOwn(input.content, 'hideBranding');
    return update(req, res, next);
  };
  router.patch('/:id/draft', handler((req, res, next) => apply(req, res, next, req.body)));
  router.put('/:id/draft/parts', handler(async (req, res) => {
    const meta = parse(transfer.extend({
      index: z.number().int().nonnegative(), data: z.string().min(1).max(8000)
    }), req.body);
    if (meta.index >= meta.count || Buffer.byteLength(JSON.stringify(meta)) >= 8192) fail(400, 'Parte inválida.');
    const current = await Invitation.findOne(ownerFilter(req)).select('updatedAt').lean();
    checkVersion(current, meta.revision);
    const key = partKey(req, meta, meta.index);
    try {
      await protectPart.updateOne({ _id: key, data: meta.data }, { $setOnInsert: {
        expiresAt: new Date(Date.now() + 15 * 60000)
      } }, { upsert: true });
    } catch (err) {
      if (err.code === 11000) fail(409, 'Parte del borrador en conflicto.');
      throw err;
    }
    res.status(204).end();
  }));
  router.post('/:id/draft/complete', handler(async (req, res, next) => {
    const meta = parse(transfer, req.body);
    ownerFilter(req);
    const ids = Array.from({ length: meta.count }, (_, i) => partKey(req, meta, i));
    const parts = await protectPart.find({ _id: { $in: ids }, expiresAt: { $gt: new Date() } }).lean();
    const byId = new Map(parts.map(p => [p._id, p.data]));
    if (!ids.every(key => byId.has(key))) {
      const error = new Error('Envío incompleto. Reintenta guardar el borrador.');
      throw Object.assign(error, { statusCode: 409, code: 'DRAFT_INCOMPLETE' });
    }
    if (parts.reduce((n, part) => n + Buffer.byteLength(part.data), 0) !== meta.bytes) fail(400, 'Tamaño incompleto.');
    const serialized = ids.map(key => byId.get(key)).join('');

    let input;
    try { input = JSON.parse(serialized); } catch { fail(400, 'Borrador inválido.'); }
    if (input?.revision !== meta.revision) fail(409, 'Versión de borrador incorrecta.');
    await apply(req, res, next, input);
    if (res.statusCode === 200 && res.headersSent) await protectPart.deleteMany({ _id: { $in: ids } }).catch(() => {});
  }));
}

module.exports = { routes, mergeChanges, checkVersion };
