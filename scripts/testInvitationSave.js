// Local only: real Express, Zod and mongoose casting, no AWS or Mongo connections.
const assert = require('node:assert/strict');
const express = require('express');
const { routes } = require('../src/services/invitationSave');
const Invitation = require('../src/models/Invitation');
const router = require('../src/routes/invitationRoutes');
const id = 'a'.repeat(24), owner = 'b'.repeat(24);
const revision = new Date().toISOString();
const original = { updatedAt: new Date(revision), content: { headline: 'Old', message: 'Keep', gallery: ['x'] } };
const parts = new Map();
const fake = {
  findOne: filter => ({ select: () => ({ lean: async () => filter.owner === owner && filter._id === id ? original : null }) })
};
const storage = {
  async updateOne(filter, update) {
    if (parts.has(filter._id) && parts.get(filter._id) !== filter.data) throw Object.assign(new Error(), { code: 11000 });
    parts.set(filter._id, filter.data);
  },
  find(filter) { return { lean: async () => filter._id.$in.filter(k => parts.has(k)).reverse().map(k => ({ _id: k, data: parts.get(k) })) }; },
  async deleteMany(filter) { filter._id.$in.forEach(k => parts.delete(k)); }
};
const patch = router.stack.find(l => l.route?.path === '/:id' && l.route.methods.patch).route.stack[0].handle;
const schema = { safeParse: body => {
  const req = { body };
  let bad;
  patch(req, {}, err => { bad = err; });
  return bad ? { success: false, error: { issues: bad.details.issues } } : { success: true, data: req.validated.body };
} };
let commits = 0, persisted;
const api = express();
api.use(express.json());
api.use((req, res, next) => { req.user = { _id: req.get('X-Test-Owner') || owner }; next(); });
routes(api, { Invitation: fake, schema, protectPart: storage, update: (req, res) => {
  assert.equal(+req.saveRevision, +original.updatedAt);
  const doc = new Invitation({ owner, event: id, slug: 'test', ...req.validated.body });
  persisted = doc.toObject();
  commits++;
  res.json({ ok: true });
} });
api.use((err, req, res, next) => res.status(err.statusCode || 500).json({ message: err.message }));
async function run() {
  const server = api.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/' + id + '/draft';
  async function request(method, path, body, status, user = owner) {
    const result = await fetch(url + path, { method, body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', 'X-Test-Owner': user } });
    assert.equal(result.status, status, await result.text());
  }
  try {
    const change = { revision, fields: {}, content: { headline: 'New' }, rsvpSettings: {}, clear: [] };
    await request('PATCH', '', change, 404, id);
    await request('PATCH', '', { ...change, fields: { owner } }, 400);
    await request('PATCH', '', { ...change, content: { invalid: 'x' } }, 400);
    await request('PATCH', '', { ...change, revision: new Date(0).toISOString() }, 409);
    await request('PATCH', '', { ...change, clear: ['owner'] }, 400);
    await request('PATCH', '', { ...change, clear: ['content.unknownField'] }, 400);
    await request('PATCH', '', { ...change, clear: ['content.constructor'] }, 400);
    await request('PATCH', '', { ...change, clear: ['content.headline'] }, 400);
    await request('PATCH', '', { ...change, clear: ['content.message.nested'] }, 400);
    await request('PATCH', '', { ...change, clear: ['content.subheadline'], revision: new Date(0).toISOString() }, 409);
    assert.equal(commits, 0);
    await request('PATCH', '', { ...change, clear: ['content.message', 'content.subheadline', 'rsvpSettings.deadline'] }, 200);
    assert.equal(persisted.content.headline, 'New');
    assert.equal(persisted.content.message, undefined);
    assert.deepEqual(persisted.content.gallery, ['x']);
    const headline = '🌷".á'.repeat(1536);
    const raw = JSON.stringify({ ...change, content: { headline }, clear: ['content.subheadline'] });
    const meta = { revision, upload: 'c'.repeat(32), bytes: Buffer.byteLength(raw), count: 4 };
    const chunks = Array.from(raw);
    const step = Math.ceil(chunks.length / meta.count);
    const piece = index => ({ ...meta, index, data: chunks.slice(index * step, (index+1) * step).join('') });
    await request('PUT', '/parts', piece(0), 204);
    await request('PUT', '/parts', piece(0), 204);
    await request('PUT', '/parts', { ...piece(0), data: 'bad' }, 409);
    await request('PUT', '/parts', piece(2), 204);
    await request('POST', '/complete', meta, 409);
    assert.equal(commits, 1);
    await request('PUT', '/parts', piece(1), 204);
    await request('PUT', '/parts', piece(3), 204);
    await request('POST', '/complete', meta, 409, id);
    original.updatedAt = new Date(0);
    await request('POST', '/complete', meta, 409);
    assert.equal(commits, 1);
    original.updatedAt = new Date(revision);
    await request('POST', '/complete', meta, 200);
    assert.equal(commits, 2);
    assert.equal(persisted.content.headline, headline);
    assert.equal(persisted.content.message, 'Keep');
    await request('POST', '/complete', meta, 409);
    assert.equal(parts.size, 0);
    console.log('PASS scoped draft, schema, conflict, incomplete/duplicate/reordered parts, atomic finalization and cleanup');
  } finally { server.close(); }
}
run().catch(err => { console.error(err); process.exitCode = 1; });
