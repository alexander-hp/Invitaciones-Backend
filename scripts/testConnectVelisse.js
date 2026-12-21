const assert = require('node:assert/strict');
const dotenv = require('dotenv');
const { checkoutItems, productCatalogKey } = require('../src/config/stripeCatalog');
const { resolveConfig, mergeConfig, TEST_ACCOUNT } = require('./connectVelisseTest');

async function main() {
  const items = checkoutItems();
  const products = items.map(item => ({ id: 'prod_' + item.key, metadata: { catalog_key: productCatalogKey(item) } }));
  const prices = items.map(item => ({ id: 'price_' + item.key, product: 'prod_' + item.key,
    active: true, livemode: false, currency: 'mxn', unit_amount: item.amount,
    type: item.billingType === 'subscription' ? 'recurring' : 'one_time',
    recurring: { interval: item.billingCycle === 'yearly' ? 'year' : 'month', interval_count: 1 } }));
  const stripe = { accounts: { retrieve: async () => ({ id: TEST_ACCOUNT }) },
    products: { list: async function* () { yield* products; } },
    prices: { list: async function* () { yield* prices; } } };
  const config = await resolveConfig(stripe, 'test-placeholder', 'webhook-placeholder');
  assert.equal(Object.keys(config).filter(k => k.startsWith('STRIPE_PRICE_')).length, 22);
  const original = 'NODE_ENV=development\n# Keep comment\nFOO=bar\nSTRIPE_SECRET_KEY=old\nSTRIPE_SECRET_KEY=old2\n';
  const result = mergeConfig(original, config);
  assert.equal(dotenv.parse(result).FOO, 'bar');
  assert.equal(dotenv.parse(result).STRIPE_SECRET_KEY, 'test-placeholder');
  assert.equal(result.match(/STRIPE_SECRET_KEY=/g).length, 1);
  assert.throws(() => mergeConfig('NODE_ENV=production', config));
  prices.push({ ...prices[0], id: 'price_duplicate' });
  await assert.rejects(resolveConfig(stripe), /ambiguous/);
  stripe.accounts.retrieve = async () => ({ id: 'wrong-account' });
  await assert.rejects(resolveConfig(stripe), /does not belong/);
  console.log('Velisse catalog mapping, wrong-account rejection, ambiguity and env preservation: OK');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
