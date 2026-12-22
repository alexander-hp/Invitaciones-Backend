const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const env = require('../src/config/env');
env.nodeEnv = 'development';
env.stripeSecretKey = '';
env.whatsappProvider = 'disabled';
env.smtpHost = '';
env.smtpService = '';
require('../src/services/emailService').sendRsvpNotification = async () => {};
const app = require('../src/app');
const User = require('../src/models/User');
const Event = require('../src/models/Event');
const Guest = require('../src/models/Guest');
const Invitation = require('../src/models/Invitation');
const Rsvp = require('../src/models/Rsvp');
const RsvpActivity = require('../src/models/RsvpActivity');
const EventLog = require('../src/models/EventLog');
const { signGuestSession } = require('../src/utils/guestSession');
let server;

async function main() {
  const uri = process.argv.includes('--replica-set') ? 'mongodb://127.0.0.1:27018/?replicaSet=qa' : 'mongodb://127.0.0.1:27017';
  await mongoose.connect(uri, { dbName: 'rsvp_capacity_qa_' + crypto.randomBytes(8).toString('hex') });
  for (const model of [User, Event, Guest, Invitation, Rsvp, RsvpActivity, EventLog]) await model.init();
  const owner = await User.create({ name: 'QA owner', email: 'capacity-owner@example.test' });
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  async function fixture(slug, maxAttendees) {
    const event = await Event.create({ owner: owner.id, title: slug, date: new Date(Date.now() + 30 * 864e5), type: 'boda',
      status: 'published', plan: 'signature', planExpiresAt: new Date(Date.now() + 864e5) });
    const invitation = await Invitation.create({ owner: owner.id, event: event.id, slug, status: 'published',
      accessMode: 'open', rsvpSettings: { maxAttendees, allowCompanionsDefault: true, defaultAllowedCompanions: 2 },
      content: { headline: slug }, publishedContent: { headline: slug } });
    return { event, invitation };
  }
  async function request(path, body, token, method = 'POST') {
    const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    await response.arrayBuffer();
    return response.status;
  }
  const confirmed = (email, companions = 0) => ({ name: 'QA guest', email, response: 'confirmed', companions });
  const publicPath = slug => '/rsvps/public/' + slug;
  const first = await fixture('one-seat', 1);
  const statuses = await Promise.all(Array.from({ length: 5 }, (_, i) => request(publicPath('one-seat'), confirmed(`guest-${i}@example.test`))));
  assert.equal(statuses.filter(s => s === 201).length, 1);
  assert.equal(statuses.filter(s => s === 409).length, 4);
  assert.equal(await Rsvp.countDocuments({ invitation: first.invitation.id, response: 'confirmed' }), 1);
  const winner = await Rsvp.findOne({ invitation: first.invitation.id });
  assert.equal(await request(publicPath('one-seat'), { ...confirmed(winner.email), response: 'declined', declineConfirmed: true }), 200);
  assert.equal(await request(publicPath('one-seat'), confirmed('replacement@example.test')), 201);
  const second = await fixture('mixed-paths', 2);
  const guest = await Guest.create({ owner: owner.id, event: second.event.id, name: 'QA guest pass', email: 'pass@example.test', allowedCompanions: 1 });
  const token = signGuestSession(second.event, guest, second.invitation.slug);
  const results = await Promise.all([
    request(publicPath('mixed-paths'), confirmed('two-people@example.test', 1)),
    request('/invitations/public/mixed-paths/my-status/rsvp', { response: 'confirmed', companions: 1 }, token, 'PATCH'),
    request('/invitations/public/mixed-paths/self-register-guest', { name: 'Self register', email: 'self@example.test', companions: 1, status: 'confirmed' })
  ]);
  assert.equal(results.filter(s => s === 200 || s === 201).length, 1);
  assert.equal(results.filter(s => s === 409).length, 2);
  const rows = await Rsvp.find({ invitation: second.invitation.id, response: 'confirmed' }).lean();
  assert.equal(rows.reduce((n, r) => n + r.attendingCount, 0), 2);
  console.log('RSVP_CAPACITY_PASS', JSON.stringify({ statuses, mixedPaths: results, max: 2 }));
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  if (mongoose.connection.readyState === 1) {
    assert(mongoose.connection.name.startsWith('rsvp_capacity_qa_'));
    await mongoose.connection.dropDatabase();
  }
  await mongoose.disconnect();
});
