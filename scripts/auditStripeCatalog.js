const Stripe = require('stripe');
const env = require('../src/config/env');
const { checkoutItems, priceIdForPlan, productCatalogKey, priceMatchesPlan, keyMode, assertStripeAccount } = require('../src/config/stripeCatalog');
const { isSafePortalConfiguration } = require('../src/config/stripePortal');

const events = [
  'checkout.session.completed', 'checkout.session.async_payment_succeeded',
  'checkout.session.expired', 'checkout.session.async_payment_failed',
  'invoice.paid', 'invoice.payment_failed',
  'customer.subscription.updated', 'customer.subscription.deleted'
];

async function main() {
  if (!env.stripeSecretKey) throw new Error('STRIPE_SECRET_KEY not configured');
  const mode = keyMode(env.stripeSecretKey);
  if (mode === 'unknown') throw new Error('Unknown Stripe key mode');
  if (!env.stripeExpectedAccountId) throw new Error('Set STRIPE_EXPECTED_ACCOUNT_ID to the intended account before auditing');
  const stripe = new Stripe(env.stripeSecretKey, { timeout: 15000, maxNetworkRetries: 1 });
  await assertStripeAccount(stripe);
  const account = await stripe.accounts.retrieve();
  const products = new Map();
  for await (const product of stripe.products.list({ active: true, limit: 100 })) {
    products.set(product.id, product);
  }
  const prices = [];
  for await (const price of stripe.prices.list({ active: true, limit: 100 })) prices.push(price);
  const rows = checkoutItems().map(plan => {
    const compatible = prices.filter(price => priceMatchesPlan(price, plan) &&
      products.get(price.product)?.metadata?.catalog_key === productCatalogKey(plan) &&
      price.livemode === (mode === 'live'));
    const configured = priceIdForPlan(plan);
    const match = compatible.find(price => price.id === configured) || (compatible.length === 1 ? compatible[0] : null);
    return {
      package: plan.key, mxn: plan.amount / 100, status: !match ? 'missing_or_ambiguous'
        : configured === match.id ? 'ok' : configured ? 'incorrect_env' : 'missing_env',
      env: plan.stripePriceEnv, priceId: match?.id
    };
  });
  const endpoints = [];
  for await (const hook of stripe.webhookEndpoints.list({ limit: 100 })) {
    if (hook.status !== 'enabled' || hook.livemode !== (mode === 'live')) continue;
    const missing = events.filter(event => !hook.enabled_events.includes('*') && !hook.enabled_events.includes(event));
    endpoints.push({ url: hook.url, missing });
  }
  const expectedUrl = process.env.STRIPE_EXPECTED_WEBHOOK_URL;
  const ready = endpoints.some(hook => hook.missing.length === 0 && expectedUrl && hook.url === expectedUrl);
  const portal = env.stripeBillingPortalConfigurationId
    ? await stripe.billingPortal.configurations.retrieve(env.stripeBillingPortalConfigurationId)
    : null;
  const billingPortalReady = isSafePortalConfiguration(portal, mode === 'live');
  console.log(JSON.stringify({ mode, account: account.id, chargesEnabled: account.charges_enabled,
    products: products.size, prices: prices.length, rows, webhookSecretConfigured: !!env.stripeWebhookSecret,
    webhookReady: ready, endpoints, billingPortalReady }, null, 2));
  if (rows.some(row => row.status !== 'ok') || !ready || !env.stripeWebhookSecret ||
      (mode === 'live' && !account.charges_enabled) || !billingPortalReady) {
    process.exitCode = 1;
  }
}

main().catch(error => {
  console.error('Stripe audit failed:', error.code || error.message);
  process.exitCode = 1;
});
