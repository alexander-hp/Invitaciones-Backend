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
process.env.STRIPE_EXPECTED_ACCOUNT_ID = '';
process.env.STRIPE_MODE = '';
const env = require('../src/config/env');
const { assertStripeAccount, keyMode, checkoutItems, priceMatchesPlan } = require('../src/config/stripeCatalog');
const { isSafePortalConfiguration } = require('../src/config/stripePortal');
const { getCheckoutItemDefinition, getEffectivePlanLimits, planExpiresAt } = require('../src/config/plans');
const Event = require('../src/models/Event');
const Guest = require('../src/models/Guest');
const User = require('../src/models/User');
const Payment = require('../src/models/Payment');
const EventMember = require('../src/models/EventMember');
const Invitation = require('../src/models/Invitation');
const Rsvp = require('../src/models/Rsvp');
const AlbumAsset = require('../src/models/AlbumAsset');
const EventAccessToken = require('../src/models/EventAccessToken');
const { S3Client, PutObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
// Never write to the actual S3 bucket during regression tests.
env.s3Bucket = 'hardening-test-bucket';
let storedFiles = 0;
S3Client.prototype.send = async function(command) {
  if (command instanceof PutObjectCommand) storedFiles++;
  if (command instanceof DeleteObjectCommand) storedFiles--;
  return {};
};
const sessions = new Map();
const charges = new Map();
const subscriptions = new Map();
let checkoutPayload;
let portalPayload;
let simulateLostCheckoutResponse = false;
const checkoutIdempotency = new Map();
const portalConfig = { id: 'bpc_test_velisse', active: true, livemode: false, features: {
  invoice_history: { enabled: true }, payment_method_update: { enabled: true },
  subscription_cancel: { enabled: true, mode: 'at_period_end', proration_behavior: 'none' },
  subscription_update: { enabled: false }
} };
const stripeModule = require.resolve('stripe');
require('stripe');
require.cache[stripeModule].exports = class {
  constructor() {
    this.charges = { retrieve: async id => charges.get(id) };
    this.checkout = { sessions: {
      create: async (payload, options) => {
        if (checkoutIdempotency.has(options.idempotencyKey)) return checkoutIdempotency.get(options.idempotencyKey);
        checkoutPayload = payload;
        const session = {
          id: 'cs_test_' + crypto.randomUUID(), url: 'https://example.com/checkout',
          metadata: payload.metadata, mode: payload.mode, currency: 'mxn',
          amount_total: getCheckoutItemDefinition(payload.metadata.package).amount,
          status: payload.mode === 'subscription' ? 'open' : 'complete', payment_status: 'unpaid'
        };
        sessions.set(session.id, session);
        checkoutIdempotency.set(options.idempotencyKey, session);
        if (simulateLostCheckoutResponse) {
          simulateLostCheckoutResponse = false;
          throw new Error('Simulated lost response');
        }
        return session;
      },
      retrieve: async (id) => sessions.get(id)
    } };
    this.prices = { retrieve: async () => { throw new Error('Client price must not be retrieved'); } };
    this.subscriptions = { retrieve: async (id) => subscriptions.get(id) };
    this.billingPortal = {
      configurations: { retrieve: async () => portalConfig },
      sessions: { create: async payload => { portalPayload = payload; return { url: 'https://billing.stripe.com/test' }; } }
    };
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
  const previousStripeAccount = env.stripeExpectedAccountId;
  const previousStripeMode = env.stripeMode;
  env.stripeExpectedAccountId = 'acct_velisse_test';
  env.stripeMode = 'test';
  await assert.rejects(assertStripeAccount({ accounts: { retrieve: async () => ({ id: 'acct_wrong' }) } }), { statusCode: 503 });
  await assertStripeAccount({ accounts: { retrieve: async () => ({ id: 'acct_velisse_test' }) } });
  env.stripeMode = 'live';
  await assert.rejects(assertStripeAccount({}), { statusCode: 503 });
  env.stripeExpectedAccountId = previousStripeAccount;
  env.stripeMode = previousStripeMode;
  assert.equal(keyMode('rk_test_fake'), 'test');
  assert.equal(checkoutItems().length, 21);
  for (const item of checkoutItems()) {
    const price = { active: true, currency: 'mxn', unit_amount: item.amount,
      type: item.billingType === 'subscription' ? 'recurring' : 'one_time',
      recurring: { interval: item.billingCycle === 'yearly' ? 'year' : 'month', interval_count: 1 } };
    assert(priceMatchesPlan(price, item));
    assert(!priceMatchesPlan({ ...price, unit_amount: price.unit_amount - 1 }, item));
  }
  console.log('Stripe account, mode and catalog contract: OK');
  const dbName = 'hardening_test_' + crypto.randomBytes(8).toString('hex');
  await mongoose.connect(process.env.HARDENING_TEST_MONGO_URI || 'mongodb://127.0.0.1:27017', { dbName });
  await Promise.all([Event.init(), Guest.init(), User.init(), Payment.init(), EventMember.init(), Rsvp.init()]);
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  await request('/health');
  await request('/ready');
  await request('/api/auth/me', 'GET', null, 'invalid-token', 401);
  await request('/api/auth/me', 'GET', null, jwt.sign({ sub: 'test' }, env.jwtSecret, { expiresIn: -1 }), 401);
  const previousNodeEnv = env.nodeEnv;
  env.nodeEnv = 'production';
  const write = process.stdout.write;
  const captured = [];
  try {
    process.stdout.write = function(chunk, ...args) {
      captured.push(String(chunk));
      return write.call(this, chunk, ...args);
    };
    const invalidUrl = await fetch(base + '/api/not-present?token=never-log-this');
    assert.equal(invalidUrl.status, 404);
    assert.match(invalidUrl.headers.get('X-Request-Id'), /^[a-f0-9-]{36}$/);
    assert(!(await invalidUrl.text()).includes('never-log-this'));
    assert.equal((await fetch(base + '/api/media/private-bucket/file')).status, 404);
    const previousMode = env.stripeMode;
    env.stripeMode = 'test';
    try {
      await request('/webhook', 'POST', { livemode: true, type: 'checkout.session.completed' },
        null, 400, { 'stripe-signature': 'test-valid' });
    } finally { env.stripeMode = previousMode; }
    const previousMetaSecret = env.whatsappAppSecret;
    const previousOpenWaSecret = env.openWaWebhookSecret;
    try {
      env.whatsappAppSecret = '';
      env.openWaWebhookSecret = '';
      for (const provider of ['meta', 'openwa']) {
        assert.equal((await fetch(base + '/api/webhooks/whatsapp/' + provider,
          { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
      }
      env.whatsappAppSecret = 'meta-fixture';
      env.openWaWebhookSecret = 'openwa-fixture';
      const sign = 'sha256=' + crypto.createHmac('sha256', env.whatsappAppSecret).update('{}').digest('hex');
      for (const [provider, headers] of [
        ['meta', { 'x-hub-signature-256': sign }],
        ['openwa', { 'X-Webhook-Token': env.openWaWebhookSecret }]
      ]) {
        assert.equal((await fetch(base + '/api/webhooks/whatsapp/' + provider,
          { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: '{}' })).status, 200);
      }
    } finally {
      env.whatsappAppSecret = previousMetaSecret;
      env.openWaWebhookSecret = previousOpenWaSecret;
    }
    for (let i = 0; i < 30; i++) await request('/api/auth/login', 'POST', { email: 'missing@example.test', password: 'test' }, null, 401);
    await request('/api/auth/login', 'POST', { email: 'missing@example.test', password: 'test' }, null, 429);
    await request('/ready');
    assert(captured.some(line => line.includes('"type":"http_request"')));
    assert(!captured.some(line => line.includes('never-log-this')));
  } finally {
    process.stdout.write = write;
    env.nodeEnv = previousNodeEnv;
  }
  const owner = await User.create({ name: 'Owner', email: 'owner@example.test' });
  const auth = jwt.sign({ sub: owner.id }, env.jwtSecret, { expiresIn: '1h' });
  await request('/api/assets/inspect-url', 'POST', { url: 'http://127.0.0.1/secret.png' }, auth, 400);
  await request('/api/assets/inspect-url', 'POST', { url: 'http://169.254.169.254/latest/meta-data/' }, auth, 400);
  const event = await Event.create({ owner: owner.id, title: 'Test event', date: new Date(), type: 'otro',
    mode: 'external_dashboard', externalPortalSlug: 'hardening', plan: 'signature', planExpiresAt: new Date('2030-01-01') });
  const guest = await Guest.create({ owner: owner.id, event: event.id, name: 'Guest', email: 'guest@example.test', phone: '+52 272 123 4567', accessPin: '1234' });
  const other = await Guest.create({ owner: owner.id, event: event.id, name: 'Other', email: 'other@example.test' });

  const fakeApple = jwt.sign({ sub: 'forged', email: owner.email, aud: env.appleClientId }, 'attacker-key');
  await request('/api/auth/social', 'POST', { provider: 'apple', idToken: fakeApple }, null, 401);
  await request('/api/auth/social', 'POST', { provider: 'facebook', profile: { email: owner.email } }, null, 400);
  const originalFetch = global.fetch;
  const previousGoogleId = env.googleClientId;
  const previousFacebookId = env.facebookAppId;
  const previousFacebookSecret = env.facebookAppSecret;
  try {
    env.googleClientId = 'client-fixture.apps.googleusercontent.com';
    env.facebookAppId = '12345';
    env.facebookAppSecret = 'secret-fixture';
    const config = await request('/api/auth/social/providers');
    assert.equal(config.googleClientId, env.googleClientId);
    assert.equal(config.facebookAppId, env.facebookAppId);
    assert(!JSON.stringify(config).includes(env.facebookAppSecret));
    let googleProfile = { aud: env.googleClientId, iss: 'https://accounts.google.com',
      sub: 'google-fixture', email: 'google-fixture@gmail.com', email_verified: 'true',
      exp: Math.floor(Date.now() / 1000) + 600, name: 'Google Fixture' };
    let facebookProfile = { id: 'fb-fixture', email: 'facebook-fixture@example.test', name: 'Facebook Fixture' };
    let facebookAppId = env.facebookAppId;
    global.fetch = async (url, options) => {
      if (String(url).startsWith('https://oauth2.googleapis.com/tokeninfo')) return Response.json(googleProfile);
      if (String(url).includes('graph.facebook.com/') && String(url).includes('/debug_token')) {
        return Response.json({ data: { is_valid: true, app_id: facebookAppId, user_id: 'fb-fixture' } });
      }
      if (String(url).includes('graph.facebook.com/') && String(url).includes('/me?')) return Response.json(facebookProfile);
      return originalFetch(url, options);
    };
    const loginGoogle = () => request('/api/auth/social', 'POST', { provider: 'google', idToken: 'fixture-token' });
    const google = await loginGoogle();
    assert.equal((await loginGoogle()).user.id, google.user.id);
    googleProfile = { ...googleProfile, sub: 'attacker', email: owner.email };
    await request('/api/auth/social', 'POST', { provider: 'google', idToken: 'fixture-token' }, null, 409);
    googleProfile = { ...googleProfile, aud: 'wrong-client' };
    await request('/api/auth/social', 'POST', { provider: 'google', idToken: 'fixture-token' }, null, 401);
    const fb = await request('/api/auth/social', 'POST', { provider: 'facebook', accessToken: 'fixture-token' });
    assert.equal(fb.user.email, facebookProfile.email);
    facebookProfile = { ...facebookProfile, id: 'wrong-id' };
    await request('/api/auth/social', 'POST', { provider: 'facebook', accessToken: 'fixture-token' }, null, 401);
    facebookAppId = 'wrong-app';
    await request('/api/auth/social', 'POST', { provider: 'facebook', accessToken: 'fixture-token' }, null, 401);
  } finally {
    global.fetch = originalFetch;
    env.googleClientId = previousGoogleId;
    env.facebookAppId = previousFacebookId;
    env.facebookAppSecret = previousFacebookSecret;
  }
  console.log('Real social token contract, account linking and provider discovery: OK');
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
  const anotherEvent = await Event.create({ owner: owner.id, title: 'Another event', date: new Date(), type: 'otro' });
  const responseData = { name: 'Guest', emailNormalized: guest.email, response: 'confirmed' };
  await Rsvp.create({ ...responseData, event: anotherEvent.id });
  await assert.rejects(Rsvp.create({ ...responseData, event: event.id }), { code: 11000 });
  await assert.rejects(Rsvp.create({ ...responseData, event: anotherEvent.id, invitation: null }), { code: 11000 });
  assert.equal(await Rsvp.countDocuments({ emailNormalized: guest.email }), 2);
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

  const branded = await Event.create({ owner: owner.id, title: 'Branding', date: new Date(), type: 'boda',
    mode: 'invitation', plan: 'essential', planExpiresAt: new Date(Date.now() + 86400000) });
  const logo = 'https://example.test/logo.png';
  const card = await Invitation.create({ owner: owner.id, event: branded.id, slug: 'branding-test',
    content: { brandLogoUrl: logo, template: 'boda-cards-lateral' } });
  const editBrand = async (content, status = 200) => request('/api/invitations/' + card.id + '/draft', 'PATCH',
    { revision: (await Invitation.findById(card.id)).updatedAt.toISOString(), content, fields: {}, rsvpSettings: {}, clear: [] }, auth, status);
  const publicBrand = async hidden => {
    const { invitation } = await request('/api/invitations/public/' + card.slug);
    assert.equal(invitation.content.hideBranding, hidden);
    assert.equal(invitation.content.brandLogoUrl, logo);
  };
  await editBrand({ hideBranding: true }, 402);
  await Event.updateOne({ _id: branded.id }, { $push: { addons: { packageKey: 'addon_white_label' } } });
  await editBrand({ hideBranding: true });
  await request('/api/invitations/' + card.id + '/publish', 'POST', { source: 'standard' }, auth);
  await publicBrand(true);
  await Event.updateOne({ _id: branded.id }, { $set: { addons: [] } });
  await publicBrand(false);
  await editBrand({ hideBranding: true }, 402);
  await editBrand({ headline: 'New headline' });
  const revised = await Invitation.findById(card.id);
  assert.equal(revised.content.hideBranding, false);
  assert.equal(revised.content.headline, 'New headline');
  console.log('Branding add-on, publication and editing after revocation: OK');

  const previousMode = env.stripeMode;
  env.stripeMode = 'test';
  const extra = await request('/api/payments/checkout', 'POST', {package:'addon_white_label', event:branded.id}, auth);
  const sandbox = sessions.get(extra.sessionId);
  assert.deepEqual(checkoutPayload.payment_intent_data.metadata, sandbox.metadata);
  Object.assign(sandbox, {livemode:false, payment_intent:'pi_test_brand', payment_status:'paid'});
  const refund = {id:'re_test', charge:'ch_test_brand', payment_intent:sandbox.payment_intent,
    currency:'mxn', amount:sandbox.amount_total, status:'pending'};
  const charge = {id:refund.charge, payment_intent:sandbox.payment_intent, livemode:false,
    metadata:sandbox.metadata, currency:'mxn', amount:sandbox.amount_total, status:'succeeded',
    captured:true, paid:true, disputed:false, amount_refunded:0, refunded:false,
    refunds:{has_more:false,data:[refund]}};
  charges.set(charge.id,charge);
  const deliver = (type, object, status=200, livemode=false) => request('/webhook','POST',
    {type,id:'evt_'+type,livemode,data:{object}},null,status,{'stripe-signature':'test-valid'});
  const paymentRow = () => Payment.findById(extra.payment._id).select('+stripePaymentIntentId');
  await deliver('refund.created',refund,400,true);
  await deliver('refund.created',refund,503);
  await deliver('checkout.session.completed',sandbox);
  assert.equal((await paymentRow()).stripePaymentIntentId,sandbox.payment_intent);
  await deliver('refund.created',refund);
  assert.equal((await paymentRow()).reconciliation.state,'pending');
  refund.status='succeeded';
  charge.amount_refunded=charge.amount;
  charge.refunded=true;
  charge.refunds.has_more=true;
  await deliver('refund.updated',refund);
  assert.equal((await paymentRow()).status,'paid');
  charge.refunds.has_more=false;
  const otherPayment = new mongoose.Types.ObjectId();
  await Event.updateOne({_id:branded.id},{$push:{addons:{packageKey:'addon_white_label',paymentId:otherPayment}}});
  await deliver('charge.refunded',charge);
  await deliver('refund.updated',refund);
  await deliver('checkout.session.completed',sandbox);
  const finalPayment = await paymentRow();
  assert.equal(finalPayment.status,'refunded');
  assert.equal(finalPayment.reconciliation.state,'reconciled');
  assert.deepEqual((await Event.findById(branded.id)).addons.map(row=>String(row.paymentId)),[String(otherPayment)]);
  // Start a fresh Checkout with no other white-label entitlement. Read the same
  // status and published invitation as the shop and the public templates.
  await Event.updateOne({_id:branded.id}, {$pull:{addons:{paymentId:otherPayment}}});
  await request('/api/invitations/' + card.id + '/publish', 'POST', { source: 'standard' }, auth);
  await publicBrand(false);
  const purchase = await request('/api/payments/checkout', 'POST', {package:'addon_white_label', event:branded.id}, auth);
  const paid = Object.assign(sessions.get(purchase.sessionId), {
    livemode:false, payment_intent:'pi_test_joint', payment_status:'paid'
  });
  await deliver('checkout.session.completed', paid);
  await editBrand({ hideBranding:true });
  await request('/api/invitations/' + card.id + '/publish', 'POST', { source:'standard' }, auth);
  await publicBrand(true);
  const part = { ...refund, id:'re_joint_1', charge:'ch_test_joint', payment_intent:paid.payment_intent,
    amount:Math.floor(paid.amount_total / 2) };
  const snapshot = { ...charge, id:part.charge, payment_intent:paid.payment_intent, metadata:paid.metadata,
    amount:paid.amount_total, amount_refunded:part.amount, refunded:false, refunds:{has_more:false,data:[part]} };
  charges.set(snapshot.id,snapshot);
  const checkPurchase = async (active, state, amount) => {
    const status = await request('/api/payments/status?eventId=' + branded.id, 'GET', null, auth);
    const row = status.payments.find(p => p._id === purchase.payment._id);
    assert.equal(status.eventPlan, 'essential');
    assert.equal(status.eventPlanDefinition.limits.whiteLabel, active);
    assert.equal(row.status, active ? 'paid' : 'refunded');
    assert.equal(row.reconciliation.state, state);
    assert.equal(row.reconciliation.refundedAmount, amount);
    await publicBrand(active);
  };
  await deliver('refund.created',part);
  await deliver('refund.updated',part);
  await checkPurchase(true, 'partial_review', part.amount);
  const balance = {...part, id:'re_joint_2', amount:paid.amount_total - part.amount};
  snapshot.refunds.data.push(balance);
  snapshot.amount_refunded = paid.amount_total;
  snapshot.refunded = true;
  await deliver('charge.refunded',snapshot);
  await deliver('checkout.session.completed',paid);
  await checkPurchase(false, 'reconciled', paid.amount_total);
  await editBrand({ headline:'After the full refund' });
  await request('/api/invitations/' + card.id + '/publish', 'POST', {source:'standard'}, auth);
  await publicBrand(false);
  assert.equal((await Invitation.findById(card.id)).content.headline,'After the full refund');
  console.log('Joint checkout, partial then full refund, brand, logo and republication: OK');
  env.stripeMode = previousMode;
  console.log('Test refunds, early delivery, mode isolation, incomplete evidence and independent add-ons: OK');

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

  simulateLostCheckoutResponse = true;
  await request('/api/payments/checkout', 'POST', { package: 'planner_studio_monthly', event: event.id }, auth, 500);
  const incomplete = await Payment.findOne({ owner: owner.id, billingType: 'subscription' });
  assert(incomplete && !incomplete.stripeSessionId);
  assert(!incomplete.event);
  await request('/api/payments/checkout', 'POST', { package: 'planner_pro_monthly' }, auth, 409);
  const plannerCheckouts = await Promise.all(Array.from({ length: 4 }, () =>
    request('/api/payments/checkout', 'POST', { package: 'planner_studio_monthly' }, auth)));
  const planner = plannerCheckouts[0];
  assert(plannerCheckouts.every(result => result.sessionId === planner.sessionId));
  assert.equal(await Payment.countDocuments({ owner: owner.id, billingType: 'subscription' }), 1);
  assert.equal(planner.sessionId, checkoutIdempotency.get('velisse-checkout-' + incomplete.id).id);
  const plannerSession = sessions.get(planner.sessionId);
  plannerSession.subscription = 'sub_test_planner';
  const sub = { id: plannerSession.subscription, status: 'active', customer: 'cus_test',
    current_period_end: Math.floor(Date.now() / 1000) + 86400 * 30, metadata: plannerSession.metadata };
  subscriptions.set(sub.id, sub);
  assert.equal(checkoutPayload.mode, 'subscription');
  assert.equal(checkoutPayload.line_items[0].price_data.recurring.interval, 'month');
  assert.equal((await request('/api/payments/confirm-session', 'POST', { sessionId: plannerSession.id }, auth)).confirmed, false);
  plannerSession.status = 'complete';
  plannerSession.customer = sub.customer;
  plannerSession.payment_status = 'paid';
  assert.equal((await request('/api/payments/confirm-session', 'POST', { sessionId: plannerSession.id }, auth)).confirmed, true);
  assert.equal((await User.findById(owner.id)).subscriptionStatus, 'active');
  const previousPortalConfig = env.stripeBillingPortalConfigurationId;
  env.stripeBillingPortalConfigurationId = '';
  await request('/api/payments/billing-portal', 'POST', {}, auth, 503);
  env.stripeBillingPortalConfigurationId = portalConfig.id;
  await request('/api/payments/billing-portal', 'POST', {}, null, 401);
  assert(isSafePortalConfiguration(portalConfig, false));
  assert(!isSafePortalConfiguration(portalConfig, true));
  portalConfig.features.subscription_update.enabled = true;
  await request('/api/payments/billing-portal', 'POST', {}, auth, 503);
  portalConfig.features.subscription_update.enabled = false;
  const portal = await request('/api/payments/billing-portal', 'POST', {}, auth);
  assert.equal(portal.url, 'https://billing.stripe.com/test');
  assert.equal(portalPayload.customer, sub.customer);
  assert.equal(portalPayload.configuration, portalConfig.id);
  env.stripeBillingPortalConfigurationId = previousPortalConfig;
  console.log('Concurrent subscription checkout and explicit safe billing portal: OK');
  const created = await Promise.all(Array.from({ length: 7 }, (_, i) => request('/api/events', 'POST', {
    title: 'Concurrent planner ' + i, type: 'boda', date: new Date(Date.now() + 86400000).toISOString()
  }, auth, 201)));
  assert.equal(created.filter(result => result.event.plannerCovered).length, 3);
  const usage = (await request('/api/payments/status', 'GET', null, auth)).plannerUsage;
  assert.equal(usage.monthUsed, 3);
  const uncovered = created.find(result => !result.event.plannerCovered).event;
  await request('/api/payments/planner-slots', 'POST', { eventId: uncovered._id, covered: true }, auth, 402);
  await request('/api/payments/planner-slots', 'POST', { eventId: event.id, covered: true }, auth, 400);
  sub.cancel_at_period_end = true;
  await request('/webhook', 'POST', { type: 'customer.subscription.updated', data: { object: sub } }, null, 200, { 'stripe-signature': 'test-valid' });
  const scheduled = await request('/api/payments/status', 'GET', null, auth);
  assert.equal(scheduled.subscriptionCancelAtPeriodEnd, true);
  assert.equal(scheduled.subscriptionActive, true);
  await request('/api/payments/checkout', 'POST', { package: 'planner_pro_monthly' }, auth, 409);
  sub.status = 'past_due';
  await request('/webhook', 'POST', { type: 'customer.subscription.updated', data: { object: sub } }, null, 200, { 'stripe-signature': 'test-valid' });
  assert.equal((await User.findById(owner.id)).subscriptionStatus, 'past_due');
  console.log('Planner subscription waits for payment and follows Stripe status: OK');

  const expired = await Event.create({ owner: owner.id, title: 'Expired', date: new Date(), type: 'otro',
    mode: 'invitation', plan: 'signature', planExpiresAt: new Date('2020-01-01'),
    addons: [{ packageKey: 'addon_white_label' }] });
  const invitation = await Invitation.create({ owner: owner.id, event: expired.id, slug: 'expired-test', status: 'published',
    content: { headline: 'Test', privateAlbumEnabled: true } });
  assert.equal(getEffectivePlanLimits(owner, expired).whiteLabel, false);
  await request('/api/invitations/public/expired-test', 'GET', null, null, 410);
  await request('/api/rsvps/public/expired-test', 'POST', { name: 'Guest', response: 'confirmed' }, null, 410);
  await request('/api/invitations/preview/expired-test', 'GET', null, auth);
  const renewal = await request('/api/payments/checkout', 'POST', { package: 'product_renewal', event: expired.id }, auth);
  sessions.get(renewal.sessionId).payment_status = 'paid';
  assert.equal((await request('/api/payments/confirm-session', 'POST', { sessionId: renewal.sessionId }, auth)).confirmed, true);
  await request('/api/invitations/public/expired-test', 'GET');
  assert.equal((await Invitation.findById(invitation.id)).status, 'published');
  assert.equal(planExpiresAt(new Date('2027-08-31T12:00:00Z'), 'essential').toISOString(), '2028-02-29T12:00:00.000Z');
  await Event.updateOne({ _id: event.id }, { planExpiresAt: new Date('2020-01-01') });
  await request('/api/external/hardening/config', 'GET', null, null, 410);
  await request('/api/external/hardening/my-status', 'GET', null, linked.guestSessionToken, 410);
  console.log('Expired portals, private preview, renewal and calendar rollover: OK');

  const album = await Event.create({ owner: owner.id, title: 'Album draft', date: new Date(), type: 'otro',
    mode: 'standalone_album', externalPortalSlug: 'album-draft' });
  await request('/api/events/public/album-draft/album', 'GET', null, null, 410);
  const albumCheckout = await request('/api/payments/checkout', 'POST', { package: 'product_album_basic', event: album.id }, auth);
  sessions.get(albumCheckout.sessionId).payment_status = 'paid';
  const activated = await request('/api/payments/confirm-session', 'POST', { sessionId: albumCheckout.sessionId }, auth);
  assert.equal(activated.createdEventId, album.id);
  await request('/api/events/public/album-draft/album', 'GET');
  const accessLink = await EventAccessToken.create({ owner: owner.id, event: album.id, token: 'test-photo-link',
    role: 'photographer', expiresAt: new Date(Date.now() + 86400000) });
  const uploadPhoto = async (url, expected) => {
    const form = new FormData();
    form.append('file', new Blob([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' }), 'test.png');
    const response = await fetch(base + url, { method: 'POST', body: form });
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    return data;
  };
  const photo = await uploadPhoto('/api/events/public/album-draft/album', 201);
  assert.equal(storedFiles, 1);
  await AlbumAsset.updateOne({ _id: photo.asset.id }, { status: 'rejected', size: 512 * 1024 * 1024 });
  await uploadPhoto('/api/event-access/' + accessLink.token + '/album', 402);
  assert.equal(storedFiles, 1);
  await request('/api/events/' + album.id + '/album/' + photo.asset.id, 'DELETE', null, auth);
  assert.equal(storedFiles, 0);
  await uploadPhoto('/api/event-access/' + accessLink.token + '/album', 201);
  assert.equal((await AlbumAsset.findOne({ event: album.id })).size, 8);
  const rows = Array.from({ length: 249 }, (_, i) => ({ owner: owner.id, event: album.id, key: 'fixture-' + i,
    url: 'https://example.com/test.png', size: 1, status: 'rejected' }));
  await AlbumAsset.insertMany(rows);
  await uploadPhoto('/api/events/public/album-draft/album', 402);
  await uploadPhoto('/api/event-access/' + accessLink.token + '/album', 402);
  await Event.updateOne({ _id: album.id }, { albumUploadLockToken: 'other-worker', albumUploadLockUntil: new Date(Date.now() + 60000) });
  await uploadPhoto('/api/events/public/album-draft/album', 409);
  await Event.updateOne({ _id: album.id }, { $unset: { albumUploadLockToken: '', albumUploadLockUntil: '' } });
  await Event.updateOne({ _id: album.id }, { planExpiresAt: new Date('2020-01-01') });
  await uploadPhoto('/api/events/public/album-draft/album', 410);
  await uploadPhoto('/api/event-access/' + accessLink.token + '/album', 410);
  console.log('Album activation, physical file quota, deletion, photographer and expiration: OK');
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (mongoose.connection.readyState === 1 && /^hardening_test_[0-9a-f]{16}$/.test(mongoose.connection.name)) {
    await mongoose.connection.dropDatabase();
  }
  await mongoose.disconnect();
});
