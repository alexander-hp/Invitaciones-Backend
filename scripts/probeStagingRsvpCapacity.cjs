const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const User = require('../src/models/User');
const Event = require('../src/models/Event');
const Guest = require('../src/models/Guest');
const Invitation = require('../src/models/Invitation');
const Rsvp = require('../src/models/Rsvp');
const RsvpActivity = require('../src/models/RsvpActivity');
const EventLog = require('../src/models/EventLog');
const { signGuestSession } = require('../src/utils/guestSession');
const run = crypto.randomBytes(8).toString('hex');
const ownerEmail = `capacity-${run}@example.test`;
const events = [], invitations = [];
let owner;

async function main() {
  const uri = new URL(process.env.MONGODB_URI);
  assert.equal(uri.hostname, 'velisse-staging.hhjajk0.mongodb.net');
  assert.equal(uri.pathname, '/velisse_staging');
  assert.equal(process.env.STRIPE_MODE, 'test');
  assert.equal(process.env.WHATSAPP_PROVIDER, 'disabled');
  assert.equal(process.env.SMTP_HOST, 'velisse-staging-mailpit');
  assert(!process.env.SMTP_SERVICE);
  await mongoose.connect(process.env.MONGODB_URI);
  assert.equal(mongoose.connection.name, 'velisse_staging');
  owner = await User.create({ name: 'Capacity QA', email: ownerEmail });
  const fixture = async (suffix, max) => {
    const slug = `capacity-${run}-${suffix}`;
    const event = await Event.create({ owner: owner.id, title: slug, date: new Date(Date.now() + 30 * 864e5),
      type: 'boda', status: 'published', plan: 'signature', planExpiresAt: new Date(Date.now() + 864e5) });
    events.push(event.id);
    const invitation = await Invitation.create({ owner: owner.id, event: event.id, slug, status: 'published',
      accessMode: 'open', rsvpSettings: { maxAttendees: max, allowCompanionsDefault: true, defaultAllowedCompanions: 2 },
      content: { headline: slug }, publishedContent: { headline: slug } });
    invitations.push(invitation.id);
    return { event, invitation, slug };
  };
  const request = async (path, body, token, method = 'POST') => {
    const response = await fetch('http://127.0.0.1:4000/api' + path, { method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    await response.arrayBuffer();
    return response.status;
  };
  const confirmed = (suffix, companions = 0) => ({ name: 'Capacity QA guest', email: `capacity-${run}-${suffix}@example.test`, response: 'confirmed', companions });
  const first = await fixture('one', 1);
  const firstPath = '/rsvps/public/' + first.slug;
  const results = await Promise.all(Array.from({ length: 5 }, (_, i) => request(firstPath, confirmed(i))));
  assert.deepEqual(results.slice().sort(), [201,409,409,409,409]);
  assert.equal(await Rsvp.countDocuments({ invitation: first.invitation.id, response: 'confirmed' }), 1);
  const winner = await Rsvp.findOne({ invitation: first.invitation.id });
  assert.equal(await request(firstPath, { ...confirmed('winner'), email: winner.email, response: 'declined', declineConfirmed: true }), 200);
  assert.equal(await request(firstPath, confirmed('replacement')), 201);
  const second = await fixture('mixed', 2);
  const guest = await Guest.create({ owner: owner.id, event: second.event.id, name: 'Capacity QA pass',
    email: `capacity-${run}-pass@example.test`, allowedCompanions: 1 });
  const token = signGuestSession(second.event, guest, second.slug);
  const mixed = await Promise.all([
    request('/rsvps/public/' + second.slug, confirmed('pair', 1)),
    request('/invitations/public/' + second.slug + '/my-status/rsvp', { response: 'confirmed', companions: 1 }, token, 'PATCH'),
    request('/invitations/public/' + second.slug + '/self-register-guest', { name: 'Self register', email: `capacity-${run}-self@example.test`, companions: 1, status: 'confirmed' })
  ]);
  assert.equal(mixed.filter(code => code === 200 || code === 201).length, 1);
  assert.equal(mixed.filter(code => code === 409).length, 2);
  const rows = await Rsvp.find({ invitation: second.invitation.id, response: 'confirmed' }).lean();
  assert.equal(rows.reduce((n, row) => n + row.attendingCount, 0), 2);
  console.log('STAGING_RSVP_CAPACITY_PASS', JSON.stringify({ results, mixed, run }));
}

main().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(async () => {
  if (mongoose.connection.readyState === 1 && mongoose.connection.name === 'velisse_staging' && owner) {
    await RsvpActivity.deleteMany({ event: { $in: events }, invitation: { $in: invitations } });
    await Rsvp.deleteMany({ event: { $in: events }, invitation: { $in: invitations } });
    await EventLog.deleteMany({ event: { $in: events } });
    await Guest.deleteMany({ event: { $in: events }, owner: owner.id });
    await Invitation.deleteMany({ _id: { $in: invitations }, owner: owner.id });
    await Event.deleteMany({ _id: { $in: events }, owner: owner.id });
    await User.deleteOne({ _id: owner.id, email: ownerEmail });
    console.log('FIXTURES_CLEANED', run);
  }
  await mongoose.disconnect();
});
