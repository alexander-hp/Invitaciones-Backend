const fs = require('node:fs');
const path = require('node:path');
const Stripe = require('stripe');
const dotenv = require('dotenv');
const { checkoutItems, productCatalogKey, priceMatchesPlan, keyMode } = require('../src/config/stripeCatalog');

const TEST_ACCOUNT = 'acct_1UkAE9Fw5otRkxgP';

async function resolveConfig(stripe, key, webhook) {
  const account = await stripe.accounts.retrieve();
  if (account.id !== TEST_ACCOUNT) throw new Error('The key does not belong to Velisse TEST');
  const products = new Map();
  for await (const product of stripe.products.list({ active: true, limit: 100 })) products.set(product.id, product);
  const prices = [];
  for await (const price of stripe.prices.list({ active: true, limit: 100 })) prices.push(price);
  const config = { STRIPE_SECRET_KEY: key, STRIPE_WEBHOOK_SECRET: webhook,
    STRIPE_MODE: 'test', STRIPE_EXPECTED_ACCOUNT_ID: TEST_ACCOUNT };
  for (const item of checkoutItems()) {
    const matches = prices.filter(price => !price.livemode && priceMatchesPlan(price, item) &&
      products.get(price.product)?.metadata?.catalog_key === productCatalogKey(item));
    if (matches.length !== 1) throw new Error('Price missing or ambiguous: ' + item.key);
    config[item.stripePriceEnv] = matches[0].id;
  }
  config.STRIPE_PRICE_EVENT_12M = config.STRIPE_PRICE_SIGNATURE_12M;
  return config;
}

function mergeConfig(original, config) {
  if (dotenv.parse(original).NODE_ENV === 'production') throw new Error('Refusing to edit a production environment');
  const lines = original.split(/\r?\n/).filter(line => {
    const name = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=/i)?.[1];
    return !name || !Object.hasOwn(config, name);
  });
  return lines.join('\n').trimEnd() + '\n\n' +
    Object.entries(config).map(([name, value]) => name + '=' + value).join('\n') + '\n';
}

async function main() {
  const key = process.env.VELISSE_SETUP_KEY;
  const webhook = process.env.VELISSE_SETUP_WEBHOOK;
  if (!key || keyMode(key) !== 'test' || !webhook?.startsWith('whsec_')) {
    throw new Error('A TEST API key and webhook secret are required');
  }
  const file = path.resolve(__dirname, '../.env');
  const original = fs.readFileSync(file, 'utf8');
  if (dotenv.parse(original).NODE_ENV === 'production') throw new Error('Refusing to edit a production environment');
  const stripe = new Stripe(key, { timeout: 15000, maxNetworkRetries: 1 });
  const config = await resolveConfig(stripe, key, webhook);
  // Preserve all unrelated values; replace only the verified Stripe configuration.
  const next = mergeConfig(original, config);
  fs.writeFileSync(file, next);
  console.log('Velisse TEST connected: ' + checkoutItems().length + ' verified prices. Restart API before checkout.');
}

if (require.main === module) main().catch(error => {
  console.error('Stripe setup failed:', error.code || error.message);
  process.exitCode = 1;
});

module.exports = { resolveConfig, mergeConfig, TEST_ACCOUNT };
