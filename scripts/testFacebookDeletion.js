const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const env = require('../src/config/env');
const User = require('../src/models/User');
const Request = require('../src/models/FacebookDeletionRequest');
const app = require('../src/app');
const { parseSignedRequest } = require('../src/controllers/facebookDeletionController');

const secret = 'synthetic-secret-for-data-deletion';
env.facebookAppSecret = secret;
env.apiPublicBaseUrl = 'https://api.example.test';
const signed = (data, key = secret) => {
  const payload = Buffer.from(JSON.stringify(data)).toString('base64url');
  return crypto.createHmac('sha256', key).update(payload).digest('base64url') + '.' + payload;
};
const payload = { algorithm: 'HMAC-SHA256', user_id: '123456789' };
let server;

async function main() {
  assert.equal(parseSignedRequest(signed(payload), secret), payload.user_id);
  assert.throws(() => parseSignedRequest(signed(payload, 'wrong'), secret));
  assert.throws(() => parseSignedRequest(signed({ ...payload, algorithm: 'none' }), secret));
  assert.throws(() => parseSignedRequest(signed(payload), ''));
  await mongoose.connect('mongodb://127.0.0.1:27017', { dbName: 'privacy_test_' + crypto.randomBytes(8).toString('hex') });
  await Request.init();
  const user = await User.create({ name: 'Privacy QA', email: 'facebook-qa@example.test', authProviders: ['facebook'], socialAccounts: [{ provider: 'facebook', providerUserId: payload.user_id }] });
  const admin = await User.create({ name: 'Admin QA', email: 'admin-qa@example.test', role: 'admin' });
  const token = u => jwt.sign({ sub: u.id }, env.jwtSecret, { expiresIn: '10m' });
  server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  const base = `http://127.0.0.1:${server.address().port}/api/privacy`;
  const send = value => fetch(base + '/facebook/delete', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ signed_request: value }) });
  assert.equal((await send(signed(payload, 'wrong'))).status, 400);
  const results = await Promise.all(Array.from({ length: 3 }, () => send(signed(payload))));
  for (const response of results) assert.equal(response.status, 200);
  const confirmations = await Promise.all(results.map(r => r.json()));
  const code = confirmations[0].confirmation_code;
  assert(confirmations.every(r => r.confirmation_code === code));
  assert.equal(await Request.countDocuments(), 1);
  assert.equal(confirmations[0].url, `https://api.example.test/api/privacy/facebook/status/${code}`);
  const status = await fetch(base + `/facebook/status/${code}`);
  assert.equal(status.status, 200); assert.equal(status.headers.get('cache-control'), 'no-store');
  const text = await status.text(); assert(text.includes('Pendiente')); assert(!text.includes(payload.user_id)); assert(!text.includes(user.email));
  assert.equal((await fetch(base + '/facebook/status/' + 'a'.repeat(48))).status, 404);
  assert.equal((await fetch(base + '/admin/facebook', { headers: { Authorization: `Bearer ${token(user)}` } })).status, 403);
  const update = body => fetch(base + `/admin/facebook/${code}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token(admin)}` }, body: JSON.stringify(body) });
  assert.equal((await update({ status: 'completed' })).status, 400);
  assert.equal((await update({ status: 'completed', resolution: 'Verificacion de datos de prueba' })).status, 409);
  await User.updateOne({ _id: user.id }, { $set: { socialAccounts: [], authProviders: [] } });
  assert.equal((await update({ status: 'completed', resolution: 'Datos de prueba eliminados' })).status, 200);
  assert.equal((await send(signed(payload))).status, 200);
  assert.equal((await Request.findOne()).status, 'completed');
  assert((await (await fetch(base + `/facebook/status/${code}`)).text()).includes('concluido'));
  console.log('PASS: signature, duplicate requests, private status, admin protection, resolution and replay');
}
main().catch(e => { console.error(e.message); process.exitCode = 1; }).finally(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  if (mongoose.connection.readyState === 1 && /^privacy_test_[0-9a-f]{16}$/.test(mongoose.connection.name)) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});
