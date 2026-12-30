// Run with a local MongoDB. The test never uses the application's configured database.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const mongoose = require('mongoose');
const name = 'vel03_test_' + randomUUID().replaceAll('-', '');
const uri = 'mongodb://127.0.0.1:27017/' + name;
Object.assign(process.env, {
  NODE_ENV: 'test', MONGODB_URI: uri, JWT_SECRET: randomUUID(),
  WHATSAPP_PROVIDER: 'disabled', DOTENV_CONFIG_PATH: require('node:os').devNull,
  SMTP_HOST: '', SMTP_SERVICE: '', RESEND_API_KEY: ''
});
const app = require('../src/app');
const Event = require('../src/models/Event');
const Access = require('../src/models/EventAccessToken');

async function run() {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port + '/api';
    let token;
    async function call(method, path, body, expected = 200, authenticated = true) {
      const response = await fetch(base + path, {
        method, body: body && JSON.stringify(body),
        headers: { 'Content-Type': 'application/json',
          ...(authenticated && token ? { Authorization: 'Bearer ' + token } : {}) }
      });
      const data = response.status === 204 ? {} : await response.json();
      assert.equal(response.status, expected, method + ' ' + path + ' ' + (data.message || ''));
      return data;
    }
    const session = await call('POST', '/auth/register', {
      name: 'Prueba local', email: name + '@example.com', password: randomUUID(), role: 'organizer'
    }, 201);
    token = session.token;
    assert.ok(token);
    const { event } = await call('POST', '/events', {
      type: 'boda', title: 'Prueba local', hosts: ['A', 'B'],
      date: new Date(Date.now() + 120 * 86400000).toISOString().slice(0, 10)
    }, 201);
    const schedule = '/events/' + event._id + '/invitation-schedule';
    const timing = { revision: event.updatedAt, time: '18:00' };
    assert.equal((await call('PATCH', schedule, timing)).event.time, timing.time);
    await call('PATCH', schedule, timing, 409);
    const { invitation } = await call('POST', '/invitations', {
      event: event._id, accessMode: 'open', content: { headline: 'Original' }
    }, 201);
    const path = '/invitations/' + invitation._id;
    const slug = '/invitations/public/' + invitation.slug;
    const draft = path + '/draft';
    const delta = { revision: invitation.updatedAt, fields: {}, content: { headline: 'Prueba' }, rsvpSettings: {}, clear: [] };
    const saved = await call('PATCH', draft, delta);
    await call('PATCH', draft, delta, 409);
    const message = 'Prueba de guardado. '.repeat(500);
    const raw = JSON.stringify({ ...delta, revision: saved.invitation.updatedAt,
      content: { message, template: 'jardin-imperial',
        sectionMusic: { story: 'https://example.test/story.mp3' },
        sectionMusicCues: { story: { startSeconds: 12, endSeconds: 25 } }
      } });
    const meta = { revision: saved.invitation.updatedAt, count: 2, bytes: Buffer.byteLength(raw),
      upload: randomUUID().replaceAll('-', '') };
    await call('PUT', draft + '/parts', { ...meta, index: 0, data: raw.slice(0, 5000) }, 204);
    await call('POST', draft + '/complete', meta, 409);
    await call('PUT', draft + '/parts', { ...meta, index: 1, data: raw.slice(5000) }, 204);
    const complete = await call('POST', draft + '/complete', meta);
    assert.equal(complete.invitation.content.message, message);
    assert.equal(complete.invitation.content.headline, 'Prueba');
    await call('GET', slug, null, 404, false);
    await call('POST', path + '/publish', { source: 'standard' });
    const published = await call('GET', slug, null, 200, false);
    assert.equal(published.invitation.content.message, message);
    assert.equal(published.invitation.content.template, 'jardin-imperial');
    assert.deepEqual(published.invitation.content.sectionMusic, JSON.parse(raw).content.sectionMusic);
    assert.deepEqual(published.invitation.content.sectionMusicCues, JSON.parse(raw).content.sectionMusicCues);
    const link = await Access.create({
      event: event._id, owner: event.owner, token: randomUUID(), role: 'guest_portal',
      expiresAt: new Date(Date.now() + 86400000)
    });
    const portal = '/event-access/' + link.token;
    await call('GET', portal, null, 200, false);
    await Event.updateOne({ _id: event._id }, { planExpiresAt: new Date(0) });
    for (const route of [portal, slug]) {
      assert.equal((await call('GET', route, null, 410, false)).code, 'EVENT_PLAN_EXPIRED');
    }
    link.revokedAt = new Date();
    await link.save();
    assert.equal((await call('GET', portal, null, 410, false)).code, 'ACCESS_LINK_REVOKED');
    const dashboard = await Event.create({
      title: 'Portal', type: 'boda', date: event.date, owner: event.owner,
      mode: 'external_dashboard', externalPortalSlug: 'portal-test', externalPortalEnabled: true,
      plan: 'experience', planExpiresAt: new Date(Date.now() + 180 * 86400000)
    });
    const external = '/external/portal-test/config';
    await call('GET', external, null, 200, false);
    await Event.updateOne({ _id: dashboard._id }, { planExpiresAt: new Date(0) });
    assert.equal((await call('GET', external, null, 410, false)).code, 'EVENT_PLAN_EXPIRED');
    console.log('PASS VEL-03 draft, publish, public read, link and event validity');
    if (process.argv.includes('--smoke')) {
      const smoke = require('node:child_process').spawn(process.execPath, [require.resolve('./smokeMvpFlow')], {
        env: { ...process.env, SMOKE_API_URL: base }, stdio: 'inherit'
      });
      assert.equal((await once(smoke, 'exit'))[0], 0);
    }
  } finally {
    server.close();
    if (mongoose.connection.name === name) await mongoose.connection.dropDatabase();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => mongoose.disconnect());
