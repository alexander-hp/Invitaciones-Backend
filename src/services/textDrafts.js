const { z, validate } = require('../utils/validate');
const asyncHandler = require('../utils/asyncHandler');

// Store plain text only. Never persist the iframe, template HTML or user-supplied selectors.
const field = z.string().min(1).max(400).regex(/^[a-zA-Z0-9_.:/-]+__[1-9]\d*$/);
const body = z.object({
  template: z.string().regex(/^[a-zA-Z0-9_-]{1,96}$/),
  revision: z.string().datetime(),
  entries: z.array(z.tuple([field, z.string().max(4000)])).max(250),
  checkpoint: z.boolean().default(false),
  label: z.string().trim().max(60).default('')
}).strict();

function fail(statusCode, message) {
  throw Object.assign(new Error(message), { statusCode });
}
function active(content) {
  const tpl = content?.template;
  if (!tpl || ['custom-html','visual-builder'].includes(tpl)) return null;
  return tpl;
}

function withTexts(content, drafts) {
  const template = active(content);
  const draft = template && drafts?.find(item => item.template === template);
  if (draft) content.textLayer = { template, entries: draft.entries };
  else delete content.textLayer;
  return content;
}

function nextHistory(current, input, now) {
  const {template, entries, checkpoint, label} = input;
  if (new Set(entries.map(([key]) => key)).size !== entries.length) fail(400, 'Texto repetido.');
  if (Buffer.byteLength(JSON.stringify(entries)) > 64000) fail(413, 'Reduce el tamaño de los textos.');
  const drafts = current.textDrafts || [];
  const item = drafts.find(d => d.template === template);
  const previous = item?.entries || [];
  const versions = [...(item?.versions || [])];
  const changed = JSON.stringify(previous) !== JSON.stringify(entries);
  if (changed && !drafts.some(d => d.template === template) && drafts.length >= 12) {
    fail(409, 'Alcanzaste el límite de diseños con textos guardados.');
  }
  // Autosaves within one editing burst share an undo point. Explicit checkpoints
  // remain separate, and the first subsequent edit must not erase one.
  const stamp = now.toISOString();
  const automatic = changed && (!item || now - Date.parse(item.lastCheckpoint) >= 300000);
  if (automatic || (checkpoint && changed)) {
    versions.unshift({ time: stamp, label: checkpoint && item ? 'Borrador anterior' : 'Antes de editar', entries: previous });
  }
  if (checkpoint) versions.unshift({ time: stamp, label: label || 'Versión guardada', entries });
  const draft = { template, entries, versions: versions.slice(0, 12),
    lastCheckpoint: checkpoint || automatic ? stamp : item?.lastCheckpoint };
  const result = [draft, ...drafts.filter(d => d.template !== template)];
  if (result.length > 12 || Buffer.byteLength(JSON.stringify(result)) > 2097152) {
    fail(413, 'No hay espacio para otra versión. Conserva la copia local.');
  }
  return result;
}

function routes(router, Invitation) {
  const owner = req => {
    if (!/^[a-f\d]{24}$/i.test(req.params.id)) fail(400, 'Invitación no válida.');
    return { _id: req.params.id, owner: req.user._id };
  };
  const read = async req => {
    const current = await Invitation.findOne(owner(req)).select('content.template updatedAt +textDrafts').lean();
    if (!current) fail(404, 'Invitación no encontrada.');
    return current;
  };
  const respond = (res, doc, tpl) => {
    const item = doc.textDrafts?.find(d => d.template === tpl);
    res.set('Cache-Control', 'private, no-store');
    res.json({ template: tpl, revision: doc.updatedAt, entries: item?.entries || [], versions: item?.versions || [] });
  };
  router.get('/:id/text-drafts/:template', asyncHandler(async (req,res) => {
    const current = await read(req);
    if (!active(current.content) || active(current.content) !== req.params.template) fail(409, 'Selecciona esta plantilla antes de editar.');
    respond(res, current, req.params.template);
  }));
  router.put('/:id/text-drafts', validate(z.object({body})), asyncHandler(async (req,res) => {
    const input = req.validated.body;
    const current = await read(req);
    if (current.updatedAt.toISOString() !== input.revision || input.template !== active(current.content)) {
      fail(409, 'Cambió la versión o la plantilla. Conserva tu copia.');
    }
    const next = nextHistory(current, input, new Date());
    const updated = await Invitation.findOneAndUpdate(
      { ...owner(req), updatedAt: current.updatedAt, 'content.template': input.template },
      { $set: { textDrafts: next, updatedAt: new Date(Math.max(Date.now(), +current.updatedAt + 1)) } },
      { new: true, timestamps: false }
    ).select('updatedAt +textDrafts').lean();
    if (!updated) fail(409, 'Otra sesión guardó primero.');
    respond(res, updated, input.template);
  }));
}
module.exports = { routes, withTexts, nextHistory };
