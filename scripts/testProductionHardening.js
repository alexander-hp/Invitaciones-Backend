const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');

// Stripe is fully simulated; test data lives in a disposable database.
process.env.STRIPE_SECRET_KEY = 'sk_test_simulated';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_simulated';
process.env.APPLE_CLIENT_ID = 'hardening.test';
process.env.ALLOW_DEV_PLAN_SWITCH = 'false';
process.env.ALLOW_UNVERIFIED_SOCIAL_LOGIN = 'false';
const env = require('../src/config/env');
const { getCheckoutItemDefinition } = require('../src/config/plans');
const Event = require('../src/models/Event');
const Guest = require('../src/models/Guest');
const User = require('../src/models/User');
const Payment = require('../src/models/Payment');
const EventMember = require('../src/models/EventMember');
const sessions = new Map();
const subscriptions = new Map();
let checkoutPayload;
const stripeModule = require.resolve('stripe');
require('stripe');
require.cache[stripeModule].exports = class {
  constructor() {
    this.checkout = { sessions: {
      create: async (payload) => {
        checkoutPayload = payload;
        const session = {
          id: 'cs_test_' + crypto.randomUUID(), url: 'https://example.com/checkout',
          metadata: payload.metadata, mode: payload.mode, currency: 'mxn',
          amount_total: getCheckoutItemDefinition(payload.metadata.package).amount,
          status: 'complete', payment_status: 'unpaid'
        };
        sessions.set(session.id, session);
        return session;
      },
      retrieve: async (id) => sessions.get(id)
    } };
    this.prices = { retrieve: async () => { throw new Error('Client price must not be retrieved'); } };
    this.subscriptions = { retrieve: async (id) => subscriptions.get(id) };
    this.webhooks = { constructEvent: (body, signature) => {
      if (signature !== 'test-valid') throw new Error('Bad signature');
      return JSON.parse(body.toString());
    } };
  }
};
// Avoid relying on any account-specific configured Stripe price in the fixture.
for (const key of Object.keys(env)) if (key.startsWith('stripePrice')) env[key] = '';
const app = require('../src/app');
let server;
let base;

async function request(path, method = 'GET', body, token, expected = 200, headers = {}) {
  const response = await fetch(base + path, {
    method, headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers
    }, body: body ? JSON.stringify(body) : undefined
  });
  const data = await response.json();
  assert.equal(response.status, expected, JSON.stringify(data));
  return data;
}

async function main() {
  const dbName = 'hardening_test_' + crypto.randomBytes(8).toString('hex');
  await mongoose.connect(process.env.HARDENING_TEST_MONGO_URI || 'mongodb://127.0.0.1:27017', { dbName });
  await Promise.all([Event.init(), Guest.init(), User.init(), Payment.init(), EventMember.init()]);
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  const owner = await User.create({ name: 'Owner', email: 'owner@example.test' });
  const auth = jwt.sign({ sub: owner.id }, env.jwtSecret, { expiresIn: '1h' });
  const event = await Event.create({ owner: owner.id, title: 'Test event', date: new Date(), type: 'otro',
    mode: 'external_dashboard', externalPortalSlug: 'hardening', plan: 'signature', planExpiresAt: new Date('2030-01-01') });
  const guest = await Guest.create({ owner: owner.id, event: event.id, name: 'Guest', email: 'guest@example.test', phone: '+52 272 123 4567', accessPin: '1234' });
  const other = await Guest.create({ owner: owner.id, event: event.id, name: 'Other', email: 'other@example.test' });

  const fakeApple = jwt.sign({ sub: 'forged', email: owner.email, aud: env.appleClientId }, 'attacker-key');
  await request('/api/auth/social', 'POST', { provider: 'apple', idToken: fakeApple }, null, 401);
  const identify = '/api/external/hardening/guest/identify';
  await request(identify, 'POST', { email: guest.email }, null, 401);
  await request(identify, 'POST', { email: guest.email, pin: '9999' }, null, 401);
  await request('/api/events/public/hardening/guest-access', 'POST', { email: guest.email }, null, 401);
  const identified = await request(identify, 'POST', { phone: '2721234567', pin: '1234' });
  assert.equal(identified.guest.id, guest.id);
  const linked = await request(identify, 'POST', { token: guest.invitationToken });
  assert.equal(linked.guest.id, guest.id);
  const legacySession = jwt.sign({ event: event.id, guest: guest.id, portalSlug: 'hardening' }, env.jwtSecret, { audience: 'external_guest', expiresIn: '1h' });
  await request('/api/external/hardening/my-status', 'GET', null, legacySession, 401);
  await request('/api/external/hardening/rsvp', 'POST', { guest: guest.id, response: 'confirmed' }, null, 401);
  await request('/api/external/hardening/rsvp', 'POST', { guest: other.id, response: 'confirmed' }, linked.guestSessionToken, 403);
  await request('/api/rsvps/public-event/hardening', 'POST', { name: guest.name, email: guest.email, response: 'confirmed' }, null, 401);
  await request('/api/external/hardening/rsvp', 'POST', { guest: guest.id, response: 'confirmed', dietaryRestrictions: 'None' }, linked.guestSessionToken);
  await request('/api/external/hardening/song-requests', 'POST', { guest: guest.id, title: 'Test song' }, null, 401);
  const inviteToken = crypto.randomBytes(32).toString('hex');
  const collaborator = await User.create({ name: 'Collaborator', email: 'member@example.test' });
  const collaboratorToken = jwt.sign({ sub: collaborator.id }, env.jwtSecret, { expiresIn: '1h' });
  await EventMember.create({ owner: owner.id, event: event.id, email: collaborator.email, status: 'invited',
    permissions: ['view_event'], inviteTokenHash: crypto.createHash('sha256').update(inviteToken).digest('hex'),
    inviteTokenExpiresAt: new Date(Date.now() + 60000) });
  await request('/api/events/' + event.id, 'GET', null, collaboratorToken, 404);
  await request('/api/events/member-invites/' + inviteToken + '/accept', 'POST', {}, collaboratorToken);
  await request('/api/events/' + event.id, 'GET', null, collaboratorToken);
  console.log('Guest identity, RSVP and forged Apple token: OK');

  const checkout = await request('/api/payments/checkout', 'POST', { package: 'addon_extension', event: event.id, stripePriceId: 'price_attacker' }, auth);
  assert.equal(checkoutPayload.line_items[0].price, undefined);
  assert.equal(checkoutPayload.line_items[0].price_data.unit_amount, getCheckoutItemDefinition('addon_extension').amount);
  const session = sessions.get(checkout.sessionId);
  const confirm = () => request('/api/payments/confirm-session', 'POST', { sessionId: session.id }, auth);
  assert.equal((await confirm()).confirmed, false);
  const webhook = (type) => request('/webhook', 'POST', { id: 'evt_test', type, data: { object: session } }, null, 200, { 'stripe-signature': 'test-valid' });
  await webhook('checkout.session.completed');
  assert.equal((await Payment.findById(checkout.payment._id)).status, 'pending');
  await request('/webhook', 'POST', { type: 'checkout.session.completed' }, null, 400, { 'stripe-signature': 'invalid' });
  session.payment_status = 'paid';
  session.amount_total -= 1;
  assert.equal((await confirm()).confirmed, false);
  session.amount_total += 1;
  const [confirmed] = await Promise.all([confirm(), webhook('checkout.session.async_payment_succeeded')]);
  assert.equal(confirmed.confirmed, true);
  await webhook('checkout.session.completed');
  const updated = await Event.findById(event.id);
  assert.equal(updated.addons.length, 1);
  assert.equal(updated.planExpiresAt.toISOString(), '2030-07-01T00:00:00.000Z');
  assert.equal((await Payment.findById(checkout.payment._id)).status, 'paid');
  console.log('Server price, pending payment, amount validation and idempotent extension: OK');

  const standalone = await request('/api/payments/checkout', 'POST', { package: 'external_dashboard_12m' }, auth);
  const standaloneSession = sessions.get(standalone.sessionId);
  standaloneSession.payment_status = 'paid';
  const confirmedDashboard = await request('/api/payments/confirm-session', 'POST', { sessionId: standaloneSession.id }, auth);
  assert.equal(confirmedDashboard.confirmed, true);
  assert.ok((await Event.findById(confirmedDashboard.createdEventId)).externalPortalSlug);
  assert.equal(await Event.countDocuments({ _id: standalone.payment._id }), 1);
  console.log('Standalone dashboard activation: OK');

  const service = await request('/api/service-requests', 'POST', { packageKey: 'service_assistance', itemName: 'Fake',
    price: 1, paymentStatus: 'paid', userName: 'Fake', userEmail: 'fake@example.test' }, auth, 201);
  assert.equal(service.request.paymentStatus, 'unpaid');
  assert.equal(service.request.userEmail, owner.email);
  assert.equal(service.request.price, getCheckoutItemDefinition('service_assistance').amount / 100);
  console.log('Service request price and payment status: OK');

  const planner = await request('/api/payments/checkout', 'POST', { package: 'planner_studio_monthly' }, auth);
  const plannerSession = sessions.get(planner.sessionId);
  plannerSession.subscription = 'sub_test_planner';
  const sub = { id: plannerSession.subscription, status: 'active', customer: 'cus_test',
    current_period_end: Math.floor(Date.now() / 1000) + 86400 * 30, metadata: plannerSession.metadata };
  subscriptions.set(sub.id, sub);
  assert.equal(checkoutPayload.mode, 'subscription');
  assert.equal(checkoutPayload.line_items[0].price_data.recurring.interval, 'month');
  assert.equal((await request('/api/payments/confirm-session', 'POST', { sessionId: plannerSession.id }, auth)).confirmed, false);
  plannerSession.payment_status = 'paid';
  assert.equal((await request('/api/payments/confirm-session', 'POST', { sessionId: plannerSession.id }, auth)).confirmed, true);
  assert.equal((await User.findById(owner.id)).subscriptionStatus, 'active');
  sub.status = 'past_due';
  await request('/webhook', 'POST', { type: 'customer.subscription.updated', data: { object: sub } }, null, 200, { 'stripe-signature': 'test-valid' });
  assert.equal((await User.findById(owner.id)).subscriptionStatus, 'past_due');
  console.log('Planner subscription waits for payment and follows Stripe status: OK');
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (mongoose.connection.readyState === 1 && /^hardening_test_[0-9a-f]{16}$/.test(mongoose.connection.name)) {
    await mongoose.connection.dropDatabase();
  }
  await mongoose.disconnect();
});
