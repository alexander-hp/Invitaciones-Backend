const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const env = require('../src/config/env');

env.nodeEnv = 'development';
env.stripeSecretKey = '';
const email = require('../src/services/emailService');
email.sendInvitationPublishedEmail = async () => {};
const app = require('../src/app');
const Event = require('../src/models/Event');
const User = require('../src/models/User');
const Invitation = require('../src/models/Invitation');

let server;
let base;
async function request(path, method, token, body, expected = 200) {
  const response = await fetch(base + path, {
    method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = await response.json();
  assert.equal(response.status, expected, JSON.stringify(data));
  return data;
}

function makeDesign(text) {
  return {
    version: 2, active: true, mode: 'advanced', documentType: 'web',
    presentationMode: 'continuous', responsiveMode: 'independent',
    sections: [{
      id: 'cover', type: 'custom', title: 'Cover', enabled: true, layout: 'canvas', height: 800,
      background: { color: '#fafafa', overlay: 0.2 },
      layers: [{
        id: 'title', groupId: 'title-group', type: 'text', name: 'Heading', text,
        x: 5, y: 15, width: 90, height: 20, zIndex: 1,
        animation: { type: 'fade', duration: 0.6 },
        layouts: { desktop: { x: 20, y: 15, width: 60, height: 20 } },
        style: { fontFamily: 'Georgia', fontSize: 28, color: '#123456', bold: true }
      }]
    }, {
      id: 'rsvp', type: 'rsvp', enabled: true, layout: 'canvas', height: 700, layers: [],
      pluginSettings: { enabled: true, variant: 'cards' },
      pluginDesign: { layout: 'free', minHeight: 700, parts: {
        identify: { label: 'Confirmar', x: 10, y: 20, width: 80, height: 12, borderRadius: 24 }
      } }
    }]
  };
}

async function main() {
  await mongoose.connect('mongodb://127.0.0.1:27017', {
    dbName: 'visual_check_' + crypto.randomBytes(8).toString('hex')
  });
  await Promise.all([Event, User, Invitation].map(model => model.init()));
  const owner = await User.create({ name: 'Design owner', email: 'design@example.test', role: 'admin' });
  const outsider = await User.create({ name: 'Other', email: 'other@example.test' });
  const auth = jwt.sign({ sub: owner.id }, env.jwtSecret);
  const other = jwt.sign({ sub: outsider.id }, env.jwtSecret);
  const event = await Event.create({ owner: owner.id, title: 'Design persistence', type: 'boda',
    date: new Date(Date.now() + 86400000 * 3), plan: 'signature', planExpiresAt: new Date(Date.now() + 86400000 * 30) });
  const invitation = await Invitation.create({ owner: owner.id, event: event.id, slug: 'design-persistence',
    content: { template: 'visual-builder', headline: 'Test' } });
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port + '/api';
  const path = '/invitations/' + invitation.id;
  const publicPath = '/invitations/public/' + invitation.slug;
  const previewPath = '/invitations/preview/' + invitation.slug;
  const first = makeDesign('Published title');
  const second = makeDesign('Unpublished changes');
  const save = design => request(path, 'PATCH', auth, { content: { template: 'visual-builder', visualDesignDraft: design } });
  const title = data => data.invitation.content.visualDesign.sections[0].layers[0].text;
  await save(first);
  assert.equal(title(await request(previewPath, 'GET', auth)), 'Published title');
  await request(publicPath, 'GET', null, null, 404);
  await request(previewPath, 'GET', other, null, 404);
  const revision = await request(path + '/visual-revisions', 'POST', auth, { label: 'Initial', design: first }, 201);
  await request(path + '/publish', 'POST', auth, { source: 'visual' });
  const live = await request(publicPath, 'GET');
  assert.equal(title(live), 'Published title');
  assert.deepEqual(live.invitation.content.visualDesign.sections[0].layers[0].layouts.desktop, first.sections[0].layers[0].layouts.desktop);
  assert.deepEqual(live.invitation.content.visualDesign.sections[0].layers[0].style, first.sections[0].layers[0].style);
  assert.equal(live.invitation.content.visualDesign.sections[1].pluginDesign.parts.identify.borderRadius, 24);
  await save(second);
  assert.equal(title(await request(previewPath, 'GET', auth)), 'Unpublished changes');
  assert.equal(title(await request(publicPath, 'GET')), 'Published title');
  const broken = makeDesign('Invalid draft');
  broken.sections[0].layers[0].height = 0.5;
  broken.sections[1].pluginDesign.parts.identify.borderRadius = 201;
  const failure = await request(path, 'PATCH', auth, { content: { visualDesignDraft: broken } }, 400);
  assert(failure.details.issues.some(issue => issue.path.join('.') === 'body.content.visualDesignDraft.sections.0.layers.0.height'));
  assert(failure.details.issues.some(issue => issue.path.join('.') === 'body.content.visualDesignDraft.sections.1.pluginDesign.parts.identify.borderRadius'));
  assert.equal(title(await request(previewPath, 'GET', auth)), 'Unpublished changes');
  await request(path + '/publish', 'POST', auth, { source: 'visual' });
  assert.equal(title(await request(publicPath, 'GET')), 'Unpublished changes');
  await request(path + '/visual-revisions/' + revision.revision._id + '/restore', 'POST', auth, {});
  assert.equal(title(await request(previewPath, 'GET', auth)), 'Published title');
  assert.equal(title(await request(publicPath, 'GET')), 'Unpublished changes');
  const template = await request('/templates', 'POST', auth, {
    name: 'Test config', eventType: 'boda', config: { metadata: { source: 'test' }, list: ['a', 'b'] }
  }, 201);
  assert.deepEqual(template.template.config.metadata, { source: 'test' });
  console.log('Visual draft, publication, responsive styles, nested validation, history and template config: OK');
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  if (mongoose.connection.readyState === 1) {
    assert(mongoose.connection.name.startsWith('visual_check_'));
    await mongoose.connection.dropDatabase();
  }
  await mongoose.disconnect();
});
