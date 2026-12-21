const Stripe = require('stripe');
const env = require('../src/config/env');
const { keyMode } = require('../src/config/stripeCatalog');
const { TEST_ACCOUNT } = require('./connectVelisseTest');
const { isSafePortalConfiguration } = require('../src/config/stripePortal');

async function main() {
  if (env.nodeEnv === 'production' || env.stripeMode !== 'test' ||
      keyMode(env.stripeSecretKey) !== 'test' || env.stripeExpectedAccountId !== TEST_ACCOUNT) {
    throw new Error('Velisse Test configuration required');
  }
  const stripe = new Stripe(env.stripeSecretKey);
  if ((await stripe.accounts.retrieve()).id !== TEST_ACCOUNT) throw new Error('Wrong Stripe account');
  const matches = [];
  for await (const config of stripe.billingPortal.configurations.list({ active: true, limit: 100 })) {
    if (config.metadata?.integration === 'velisse-portal-v1') matches.push(config);
  }
  if (matches.length > 1) throw new Error('Multiple Velisse portal configurations; review manually');
  let config = matches[0];
  if (config && !isSafePortalConfiguration(config, false)) throw new Error('Existing configuration is unsafe; review manually');
  if (!config) {
    config = await stripe.billingPortal.configurations.create({
      business_profile: { headline: 'Gestiona tu suscripcion de Velisse' },
      features: {
        invoice_history: { enabled: true },
        payment_method_update: { enabled: true },
        subscription_cancel: { enabled: true, mode: 'at_period_end', proration_behavior: 'none' },
        subscription_update: { enabled: false }
      },
      metadata: { integration: 'velisse-portal-v1' }
    }, { idempotencyKey: 'velisse-test-portal-v1' });
  }
  if (!isSafePortalConfiguration(config, false)) throw new Error('Stripe returned incompatible portal configuration');
  console.log('STRIPE_BILLING_PORTAL_CONFIGURATION_ID=' + config.id);
}

main().catch(error => {
  console.error('Portal setup failed:', error.code || error.message);
  process.exitCode = 1;
});
