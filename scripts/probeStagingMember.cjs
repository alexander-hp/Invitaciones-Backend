const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const env = require('../src/config/env');
const User = require('../src/models/User');
const Event = require('../src/models/Event');
const EventMember = require('../src/models/EventMember');

const base = 'http://127.0.0.1:4000/api';
const inbox = 'http://velisse-staging-mailpit:8025/api/v1';
const run = crypto.randomUUID();
const ownerEmail = `owner-${run}@example.test`;
const memberEmail = `member-${run}@example.test`;
let owner, event;

async function request(path, method, token, body, expected) {
  const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  assert.equal(response.status, expected, `${method} ${path.split('/member-invites/')[0]}: HTTP ${response.status}`);
  return response.json();
}

async function main() {
  assert.equal(new URL(process.env.MONGODB_URI).pathname, '/velisse_staging');
  assert.equal(process.env.SMTP_HOST, 'velisse-staging-mailpit');
  assert.equal(process.env.STRIPE_MODE, 'test');
  assert.equal(process.env.WHATSAPP_PROVIDER, 'disabled');
  await mongoose.connect(process.env.MONGODB_URI);
  assert.equal(mongoose.connection.name, 'velisse_staging');
  owner = await User.create({ name: 'Owner QA', email: ownerEmail });
  event = await Event.create({ owner: owner.id, title: 'Member QA', date: new Date(Date.now() + 86400000 * 30), type: 'boda', plan: 'signature', planExpiresAt: new Date(Date.now() + 86400000) });
  const ownerToken = jwt.sign({ sub: owner.id }, env.jwtSecret, { expiresIn: '15m' });
  const invitation = await request(`/events/${event.id}/members`, 'POST', ownerToken, { email: memberEmail, name: 'Member QA', role: 'client', emailConsent: true }, 201);
  assert.equal(invitation.inviteEmailSent, true);
  let message;
  for (let attempt = 0; attempt < 10; attempt++) {
    const box = await (await fetch(inbox + '/messages')).json();
    message = box.messages.find(m => m.To?.some(t => t.Address === memberEmail));
    if (message) break;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  assert(message, 'Member mail missing');
  const details = await (await fetch(inbox + '/message/' + message.ID)).json();
  const link = (details.Text + ' ' + details.HTML).match(/https:\/\/d3rcpqu85e5dwp\.cloudfront\.net\/new\/member-invite\/([a-f0-9]{64})/);
  assert(link, 'Member link missing');
  const path = `/events/member-invites/${link[1]}`;
  const initial = await request(path, 'GET', null, null, 200);
  assert.equal(initial.invite.hasAccount, false);
  await request(path + '/accept', 'POST', ownerToken, null, 403);
  const account = await request('/auth/register', 'POST', null, { name: 'Member QA', email: memberEmail, password: crypto.randomBytes(24).toString('base64url'), role: 'organizer' }, 201);
  const accepted = await request(path + '/accept', 'POST', account.token, null, 200);
  assert.equal(accepted.member.status, 'active');
  await request(`/events/${event.id}`, 'GET', account.token, null, 200);
  await request(path + '/accept', 'POST', account.token, null, 404);
  console.log('PASS: collaborator email, new account onboarding, wrong account rejected, event readable, token single-use');
}

main().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(async () => {
  if (mongoose.connection.readyState === 1 && mongoose.connection.name === 'velisse_staging') {
    if (event) {
      await EventMember.deleteMany({ event: event.id, owner: owner.id });
      await Event.deleteOne({ _id: event.id, owner: owner.id });
    }
    await User.deleteMany({ email: { $in: [ownerEmail, memberEmail] } });
  }
  await mongoose.disconnect();
});
