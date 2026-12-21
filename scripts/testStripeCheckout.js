require('dotenv').config();

const Stripe = require('stripe');
const env = require('../src/config/env');
const { assertStripeAccount, priceIdForPlan, keyMode } = require('../src/config/stripeCatalog');

const apiUrl = (process.env.STRIPE_TEST_API_URL || 'http://localhost:4000/api').replace(/\/$/, '');
const webhookUrl = process.env.STRIPE_TEST_WEBHOOK_URL || 'http://localhost:4000/webhook';
const runId = Date.now();
const email = `stripe.${runId}@example.com`;
const password = 'StripeTest123!';
const packageKey = process.env.STRIPE_TEST_PACKAGE || 'signature';

function assertEnv() {
  if (!process.env.STRIPE_SECRET_KEY) throw new Error('STRIPE_SECRET_KEY no configurado');
  if (keyMode(process.env.STRIPE_SECRET_KEY) !== 'test') throw new Error('STRIPE_SECRET_KEY no esta en modo test');
  if (!env.stripeExpectedAccountId) throw new Error('Configura STRIPE_EXPECTED_ACCOUNT_ID antes de realizar pruebas');
  if (!process.env.STRIPE_WEBHOOK_SECRET) throw new Error('STRIPE_WEBHOOK_SECRET no configurado');
  if (!process.env.STRIPE_WEBHOOK_SECRET.startsWith('whsec_')) throw new Error('STRIPE_WEBHOOK_SECRET no parece valido');
}

function idOf(document) {
  return document?._id || document?.id;
}

async function request(url, { method = 'GET', token, body, headers = {}, expected = [200] } = {}) {
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers
      },
      body: body ? JSON.stringify(body) : undefined
    });
  } catch (error) {
    throw new Error(`No se pudo conectar a ${url}. Verifica que Mongo este activo y que el backend este corriendo en localhost:4000.`);
  }

  const text = await response.text();
  let data = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (_error) {
      data = { raw: text };
    }
  }

  if (!expected.includes(response.status)) {
    throw new Error(`${method} ${url} expected ${expected.join('/')} got ${response.status}: ${data.message || data.raw || response.statusText}`);
  }

  return data;
}

async function api(path, options = {}) {
  return request(`${apiUrl}${path}`, options);
}

async function postSignedWebhook(stripe, session) {
  const payload = JSON.stringify({
    id: `evt_local_${runId}`,
    object: 'event',
    api_version: '2026-05-27.dahlia',
    created: Math.floor(Date.now() / 1000),
    livemode: false,
    type: 'checkout.session.completed',
    data: {
      object: session
    }
  });
  const signature = stripe.webhooks.generateTestHeaderString({
    payload,
    secret: process.env.STRIPE_WEBHOOK_SECRET
  });

  return fetch(webhookUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Stripe-Signature': signature
    },
    body: payload
  });
}

async function main() {
  assertEnv();
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
  await assertStripeAccount(stripe);
  console.log(`[stripe:test] API ${apiUrl}`);
  console.log(`[stripe:test] webhook ${webhookUrl}`);

  const registered = await api('/auth/register', {
    method: 'POST',
    expected: [201],
    body: { name: 'Stripe Tester', email, password, role: 'organizer' }
  });
  const token = registered.token;
  if (!token) throw new Error('Register no devolvio token');
  console.log('[stripe:test] user registered');

  const eventResult = await api('/events', {
    method: 'POST',
    token,
    expected: [201],
    body: {
      type: 'boda',
      title: `Stripe Test ${runId}`,
      hosts: ['Stripe Tester'],
      date: '2027-12-12',
      venue: { name: 'Stripe Venue', address: 'Test Address' }
    }
  });
  const eventId = idOf(eventResult.event);
  if (!eventId) throw new Error('Create event no devolvio id');
  console.log('[stripe:test] event created');

  const checkout = await api('/payments/checkout', {
    method: 'POST',
    token,
    body: { package: packageKey, ...(packageKey === 'signature' ? { event: eventId } : {}) }
  });
  if (!checkout.sessionId || !checkout.checkoutUrl) throw new Error('Checkout no devolvio sessionId/checkoutUrl');
  console.log(`[stripe:test] checkout session ${checkout.sessionId}`);

  const session = await stripe.checkout.sessions.retrieve(checkout.sessionId);
  if (session.livemode || session.metadata?.package !== packageKey) throw new Error('Stripe session metadata.package inesperado');
  if (packageKey === 'signature' && session.metadata?.eventId !== eventId) throw new Error('Stripe session metadata.eventId inesperado');
  if (!session.metadata?.paymentId) throw new Error('Stripe session sin metadata.paymentId');
  console.log('[stripe:test] stripe session retrieved');
  const configuredPrice = priceIdForPlan(require('../src/config/plans').getCheckoutItemDefinition(packageKey));
  const items = await stripe.checkout.sessions.listLineItems(session.id, { limit: 10 });
  if (!configuredPrice || items.data.length !== 1 || items.data[0].price?.id !== configuredPrice) {
    if (session.status === 'open') await stripe.checkout.sessions.expire(session.id);
    throw new Error('Checkout no esta usando el precio registrado del catalogo');
  }

  if (session.amount_total !== require('../src/config/plans').getPlanDefinition(packageKey).amount || session.currency !== 'mxn') {
    throw new Error('Stripe no coincide con el catalogo');
  }
  const pending = await api('/payments/confirm-session', { method: 'POST', token, body: { sessionId: session.id } });
  if (pending.confirmed) throw new Error('Se activo una sesion sin pagar');
  const webhookResponse = await postSignedWebhook(stripe, { ...session, status: 'complete', payment_status: 'paid' });
  if (!webhookResponse.ok) {
    const text = await webhookResponse.text();
    throw new Error(`Webhook fallo ${webhookResponse.status}: ${text}`);
  }
  console.log('[stripe:test] signed webhook accepted');

  const unpaidStatus = await api(`/payments/status?eventId=${eventId}`, { token });
  if (unpaidStatus.eventPlan !== 'free' || unpaidStatus.subscriptionActive) throw new Error('Webhook de sesion impaga activo plan');
  console.log('[stripe:test] real unpaid session cannot activate an event');
  if (process.env.STRIPE_TEST_COMPLETE === 'true') {
    console.log('[stripe:test] Complete the TEST checkout with a test card:');
    console.log(checkout.checkoutUrl);
    let confirmed;
    for (let i = 0; i < 180; i++) {
      confirmed = await api('/payments/confirm-session', { method: 'POST', token, body: { sessionId: session.id } });
      if (confirmed.confirmed) break;
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
    if (!confirmed?.confirmed) throw new Error('No se completo el pago de prueba');
    const status = await api(`/payments/status?eventId=${eventId}`, { token });
    if (session.mode === 'subscription') {
      if (!status.subscriptionActive || status.subscriptionPlan !== packageKey) throw new Error('Suscripcion no activada');
      const completed = await stripe.checkout.sessions.retrieve(session.id);
      const subscription = await stripe.subscriptions.retrieve(completed.subscription);
      if (subscription.livemode) throw new Error('Suscripcion no pertenece al entorno Test');
      console.log('[stripe:test] real test subscription activated');
      if (env.stripeBillingPortalConfigurationId) {
        const portal = await api('/payments/billing-portal', { method: 'POST', token, body: {} });
        const portalUrl = new URL(portal.url);
        if (portalUrl.hostname !== 'billing.stripe.com' || portalUrl.protocol !== 'https:') throw new Error('Portal Stripe invalido');
        console.log('[stripe:test] real billing portal session created');
        const scheduled = await stripe.subscriptions.update(subscription.id, { cancel_at_period_end: true });
        const payload = JSON.stringify({ id: `evt_local_schedule_${runId}`, type: 'customer.subscription.updated',
          data: { object: scheduled }, livemode: false });
        await request(webhookUrl, { method: 'POST', body: JSON.parse(payload),
          headers: { 'Stripe-Signature': stripe.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET }) } });
        const afterSchedule = await api('/payments/status', { token });
        if (!afterSchedule.subscriptionActive || !afterSchedule.subscriptionCancelAtPeriodEnd) throw new Error('Cancelacion programada no sincronizada');
        console.log('[stripe:test] cancellation at period end preserves access until renewal');
      }
      const canceled = await stripe.subscriptions.cancel(subscription.id);
      const payload = JSON.stringify({ id: `evt_local_cancel_${runId}`, type: 'customer.subscription.deleted',
        data: { object: canceled }, livemode: false });
      await request(webhookUrl, { method: 'POST', body: JSON.parse(payload),
        headers: { 'Stripe-Signature': stripe.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET }) } });
      const afterCancel = await api('/payments/status', { token });
      if (afterCancel.subscriptionActive || afterCancel.subscriptionStatus !== 'canceled') throw new Error('Cancelacion no sincronizada');
      console.log('[stripe:test] test subscription canceled and access disabled');
    } else {
      if (status.eventPlan !== packageKey || !status.eventPlanExpiresAt) throw new Error('Plan no activado');
      console.log('[stripe:test] real paid session activates the event');
    }
  } else {
    await stripe.checkout.sessions.expire(session.id);
    console.log('[stripe:test] unpaid session expired; no charge made');
  }
  console.log('[stripe:test] PASS');
}

main().catch((error) => {
  console.error('[stripe:test] FAIL');
  console.error(error.message);
  process.exit(1);
});
