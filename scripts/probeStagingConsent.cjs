const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const env = require('../src/config/env');
const User = require('../src/models/User');
const Event = require('../src/models/Event');
const Guest = require('../src/models/Guest');
const Invitation = require('../src/models/Invitation');
const EventLog = require('../src/models/EventLog');
const EventMember = require('../src/models/EventMember');
const EmailSuppression = require('../src/models/EmailSuppression');
const { hash } = require('../src/services/emailConsent');

const run = crypto.randomBytes(8).toString('hex');
const email = `consent-${run}@example.test`;
const otherEmail = `changed-${run}@example.test`;
const memberEmail = `member-${run}@example.test`;
const base = 'http://127.0.0.1:4000/api';
const inbox = 'http://velisse-staging-mailpit:8025/api/v1';
let owner, event, invitation, token;

function assertStaging() {
  const uri = new URL(process.env.MONGODB_URI);
  assert.equal(uri.hostname, 'velisse-staging.hhjajk0.mongodb.net');
  assert.equal(uri.pathname, '/velisse_staging');
  assert.equal(process.env.STRIPE_MODE, 'test');
  assert.equal(process.env.WHATSAPP_PROVIDER, 'disabled');
  assert.equal(process.env.SMTP_HOST, 'velisse-staging-mailpit');
  assert(!process.env.SMTP_SERVICE);
  assert.equal(process.env.EMAIL_CONSENT_REQUIRED, 'true');
}

async function request(path, method, body, expected, authenticated = true) {
  const response = await fetch(base + path, {
    method, headers: { 'Content-Type': 'application/json',
      ...(authenticated ? { Authorization: 'Bearer ' + token } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20000)
  });
  assert.equal(response.status, expected, `${method} ${path.split('/unsubscribe')[0]}: expected ${expected}, got ${response.status}`);
  return response.json();
}

async function mailFor(address) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const box = await (await fetch(inbox + '/messages', { signal: AbortSignal.timeout(5000) })).json();
    const row = box.messages.find(m => m.To?.some(t => t.Address === address));
    if (row) return { row, contents: await (await fetch(inbox + '/message/' + row.ID)).json() };
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw Error('Mailpit did not receive expected test message');
}

async function main() {
  assertStaging();
  await mongoose.connect(process.env.MONGODB_URI);
  assert.equal(mongoose.connection.name, 'velisse_staging');
  owner = await User.create({ name: 'Consent QA', email: `owner-${run}@example.test` });
  event = await Event.create({ owner: owner.id, title: 'Consent QA ' + run, type: 'boda', status: 'published',
    date: new Date(Date.now() + 30 * 864e5), plan: 'signature', planExpiresAt: new Date(Date.now() + 864e5) });
  invitation = await Invitation.create({ owner: owner.id, event: event.id, slug: 'consent-qa-' + run, status: 'published',
    content: { headline: 'Consent QA' }, publishedContent: { headline: 'Consent QA' } });
  token = jwt.sign({ sub: owner.id }, env.jwtSecret, { expiresIn: '15m' });
  const create = async (address, permission) => (await request('/guests', 'POST',
    { event: event.id, name: 'Consent QA guest', email: address, emailConsent: permission }, 201)).guest;
  let guest = await create(email, false);
  const id = g => g._id;
  const send = (g, status) => request('/guests/' + id(g) + '/send-email', 'POST', { messageType: 'invitation' }, status);
  assert.equal((await send(guest, 403)).code, 'EMAIL_CONSENT_REQUIRED');
  guest = (await request('/guests/' + id(guest), 'PATCH', { emailConsent: true }, 200)).guest;
  assert.equal(guest.emailConsentAddress, email);
  await send(guest, 200);
  const { contents } = await mailFor(email);
  const text = contents.Text || '';
  const link = text.match(/https:\/\/d3rcpqu85e5dwp\.cloudfront\.net\/api\/email-preferences\/unsubscribe\/[A-Za-z0-9._-]+\?ngsw-bypass=true/);
  assert(link, 'Opt-out link missing or wrong origin');
  // The staging CloudFront gate blocks server IPs. Exercise the identical path
  // over the deployed API and check the real public origin's CORS handling.
  const url = new URL(link[0]);
  const local = 'http://127.0.0.1:4000' + url.pathname + url.search;
  const confirmation = await fetch(local);
  assert.equal(confirmation.status, 200);
  assert.equal(confirmation.headers.get('referrer-policy'), 'same-origin');
  assert.equal(await EmailSuppression.countDocuments({ addressHash: hash(email), scope: event.id }), 0);
  const posted = await fetch(local, { method: 'POST', headers: { Origin: 'https://d3rcpqu85e5dwp.cloudfront.net',
    'Content-Type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' });
  assert.equal(posted.status, 200);
  assert.equal((await send(guest, 403)).code, 'EMAIL_SUPPRESSED');
  await request('/guests/' + id(guest), 'DELETE', null, 200);
  guest = await create(email, true);
  assert.equal((await send(guest, 403)).code, 'EMAIL_SUPPRESSED');
  guest = (await request('/guests/' + id(guest), 'PATCH', { email: otherEmail }, 200)).guest;
  assert(!guest.emailConsentAt);
  assert.equal((await send(guest, 403)).code, 'EMAIL_CONSENT_REQUIRED');
  const member = await request('/events/' + event.id + '/members', 'POST', { email: memberEmail, name: 'Member QA', role: 'client', emailConsent: false }, 201);
  assert.equal(member.inviteEmailSent, false);
  const allowedMember = await request('/events/' + event.id + '/members', 'POST', { email: memberEmail, name: 'Member QA', role: 'client', emailConsent: true }, 201);
  assert.equal(allowedMember.inviteEmailSent, true);
  assert(await EventMember.exists({ event: event.id, email: memberEmail, inviteEmailConsentAt: { $type: 'date' } }));
  await mailFor(memberEmail);
  console.log('STAGING_CONSENT_PASS', run);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(async () => {
  if (mongoose.connection.readyState === 1 && mongoose.connection.name === 'velisse_staging' && owner) {
    if (event) {
      await EmailSuppression.deleteMany({ scope: event.id, addressHash: { $in: [hash(email), hash(otherEmail), hash(memberEmail)] } });
      await EventLog.deleteMany({ event: event.id });
      await EventMember.deleteMany({ event: event.id, owner: owner.id });
      await Guest.deleteMany({ event: event.id, owner: owner.id });
      await Invitation.deleteMany({ event: event.id, owner: owner.id });
      await Event.deleteOne({ _id: event.id, owner: owner.id });
    }
    await User.deleteOne({ _id: owner.id, email: `owner-${run}@example.test` });
    console.log('FIXTURES_CLEANED', run);
  }
  await mongoose.disconnect();
});
