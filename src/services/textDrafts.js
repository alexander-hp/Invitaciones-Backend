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

// Only bind known native template slots. Similar wording in a decorative
// caption is not evidence that it is a reference to an invitation field.
const sharedFields = ['headline', 'subheadline', 'storyTitle', 'storyBody'];
function binding(key) {
  const parts = key.split('__');
  const classes = parts.at(-2).split('.');
  for (const name of classes) {
    if (/^(?:ji-(?:hero-headline|gate-title)|[a-z]+-hero-title|(?:[a-z]+-)?env-(?:title|headline)|nw-pub-(?:env-title|headline)|tpl3-headline|bmf-headline|bcl-title-hero|bcp-monumental-title|card-headline|xv-footer-title|eleganza-intro-title|rosas-intro-title|perle-intro-names)$/.test(name)) return 'headline';
    if (/^(?:ji-hero-subheadline|[a-z]+-hero-(?:subtitle|cursive)|(?:[a-z]+-)?env-(?:sub|subtitle)|nw-pub-(?:env-subtitle|subheadline)|tpl3-subheadline|card-subtitle|bmf-cursive-tag|bcp-cursive-accent|bcl-cursive-hero|md-hero-invitation-text)$/.test(name)) return 'subheadline';
    if (/^(?:ji-story-prose|story-paragraph|story-text|bmf-story-text|nw-pub-message-text|md-welcome-text|story-body-text)$/.test(name)) return 'storyBody';
    if ((key.includes('sec:story') || key.includes('ji-editorial-sheet')) && /^(?:ji-section-title|section-title|bdf-section-heading|md-section-title|bcp-heading|h2)$/.test(name)) return 'storyTitle';
  }
}

function linkedEntries(draft, content) {
  return draft.entries.map(([key,value]) => {
    const field = binding(key);
    return [key, field && draft.linked?.includes(field) ? content[field] ?? '' : value];
  });
}

function withTexts(content, drafts, preview = false) {
  const template = active(content);
  const draft = template && drafts?.find(item => item.template === template);
  if (draft) content.textLayer = { template, entries: linkedEntries(draft, content) };
  else delete content.textLayer;
  if (preview && draft) {
    content.textLayer.bindings = Object.fromEntries(draft.entries.map(([key]) => [key,binding(key)]).filter(([,field])=>field));
  }
  return content;
}

// A checkpoint can predate the first inline edit, when the template's DOM key
// is still unknown. Keep the original form values private until a slot is linked.
function textVersion(content, time, label, entries) {
  const known = new Set(entries.map(([key]) => binding(key)));
  const unbound = {};
  for (const field of sharedFields) {
    if (known.has(field)) continue;
    const value = content?.[field] ?? (field === 'storyBody' ? content?.message : '') ?? '';
    if (typeof value === 'string' && value.length <= 4000) unbound[field] = value;
  }
  return { time, label, entries, unbound };
}

function bindVersion(version, before) {
  if (!version.unbound || !before.length) return version;
  const unbound = { ...version.unbound };
  const entries = [...version.entries];
  for (const [key] of before) {
    const field = binding(key);
    if (!field || !Object.hasOwn(unbound, field)) continue;
    entries.push([key, unbound[field]]);
    delete unbound[field];
  }
  if (entries.length > 250 || Buffer.byteLength(JSON.stringify(entries)) > 64000) {
    fail(413, 'No hay espacio para guardar una versión recuperable.');
  }
  return { ...version, entries, unbound };
}

function nextHistory(current, input, now, before = []) {
  const {template, entries, checkpoint, label} = input;
  if (new Set(entries.map(([key]) => key)).size !== entries.length) fail(400, 'Texto repetido.');
  if (Buffer.byteLength(JSON.stringify(entries)) > 64000) fail(413, 'Reduce el tamaño de los textos.');
  const drafts = current.textDrafts || [];
  const item = drafts.find(d => d.template === template);
  const previous = item ? linkedEntries(item,current.content) : [];
  const versions = (item?.versions || []).map(version => bindVersion(version, before));
  const changed = JSON.stringify(previous) !== JSON.stringify(entries);
  if (changed && !drafts.some(d => d.template === template) && drafts.length >= 12) {
    fail(409, 'Alcanzaste el límite de diseños con textos guardados.');
  }
  // Autosaves within one editing burst share an undo point. Explicit checkpoints
  // remain separate, and the first subsequent edit must not erase one.
  const stamp = now.toISOString();
  const automatic = changed && (!item || now - Date.parse(item.lastCheckpoint) >= 300000);
  if (automatic || (checkpoint && changed)) {
    versions.unshift(textVersion(current.content, stamp, checkpoint && item ? 'Borrador anterior' : 'Antes de editar', [...previous,...before]));
  }
  if (checkpoint) versions.unshift(textVersion(current.content, stamp, label || 'Versión guardada', entries));
  const draft = { template, entries, linked:item?.linked || [], versions: versions.slice(0, 12),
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
    const current = await Invitation.findOne(owner(req)).select('status publishedContent content updatedAt +textDrafts').lean();
    if (!current) fail(404, 'Invitación no encontrada.');
    return current;
  };
  const respond = (res, doc, tpl, shared = {}) => {
    const item = doc.textDrafts?.find(d => d.template === tpl);
    res.set('Cache-Control', 'private, no-store');
    const versions = (item?.versions || []).map(({ time, label, entries }) => ({ time, label, entries }));
    res.json({ template: tpl, revision: doc.updatedAt, entries: item ? linkedEntries(item,doc.content) : [], versions, shared });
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
    const item = current.textDrafts?.find(d => d.template === input.template);
    const previous = new Map(item ? linkedEntries(item,current.content) : []);
    const shared = {};
    const before = [];
    for (const [key,value] of input.entries) {
      const field = binding(key);
      if (!field || previous.get(key) === value) continue;
      if (!Object.hasOwn(shared,field) && !previous.has(key)) {
        before.push([key,current.content[field] ?? (field === 'storyBody' ? current.content.message : '') ?? '']);
      }
      shared[field] = value;
    }
    const next = nextHistory(current, input, new Date(), before);
    const set = {textDrafts:next, updatedAt:new Date(Math.max(Date.now(),+current.updatedAt+1))};
    for (const field of Object.keys(shared)) {
      set['content.'+field] = shared[field];
      if (field === 'storyBody') set['content.message'] = shared[field];
      for (const draft of next) {
        if (draft.entries.some(([key]) => binding(key) === field)) {
          draft.linked = [...new Set([...(draft.linked || []),field])];
        }
      }
    }
    if (Object.keys(shared).length && current.status === 'published' && !current.publishedContent) set.publishedContent = current.content;
    const sections = new Set();
    for (const [key,value] of input.entries) {
      if (previous.get(key)===value) continue;
      const field = binding(key);
      const section = key.match(/(?:^|\/)sec:([a-zA-Z]+)(?:\/|__)/)?.[1];
      if (field) sections.add(field.startsWith('story') ? 'story' : 'content');
      else if (section) sections.add(section==='hero' ? 'content' : section);
    }
    const update = { $set:set };
    if (sections.size) update.$addToSet = {editedSections:{$each:[...sections]}};
    const updated = await Invitation.findOneAndUpdate(
      { ...owner(req), updatedAt: current.updatedAt, 'content.template': input.template },
      update,
      { new: true, timestamps: false }
    ).select('updatedAt content.headline content.subheadline content.storyTitle content.storyBody +textDrafts').lean();
    if (!updated) fail(409, 'Otra sesión guardó primero.');
    respond(res, updated, input.template, shared);
  }));
}
function linkFormChanges(current, content) {
  if (!content || !current.textDrafts?.length) return;
  const changed = sharedFields.filter(field => Object.hasOwn(content,field) && content[field] !== current.content?.[field]);
  if (!changed.length) return;
  return current.textDrafts.map(draft => ({...draft, linked:[...new Set([...(draft.linked || []),
    ...changed.filter(field=>draft.entries.some(([key])=>binding(key)===field))])]}));
}
module.exports = { routes, withTexts, nextHistory, linkFormChanges };
