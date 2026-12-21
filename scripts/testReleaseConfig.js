const assert = require('node:assert/strict');
const { checkRelease, publicHttps } = require('./auditReleaseConfig');
const { checkoutItems } = require('../src/config/stripeCatalog');

const origin = 'https://velisse.staging-domain.com';
const config = {
  nodeEnv: 'production', jwtSecret: 'a'.repeat(40), clientUrl: origin, frontendUrl: origin,
  publicBaseUrl: origin, apiPublicBaseUrl: origin + '/api', externalAllowedOrigins: [],
  s3Bucket: 'stage-bucket', mediaPublicBaseUrl: 'https://media.staging-domain.com',
  stripeMode: 'test', stripeSecretKey: 'rk_test_fixture', stripeExpectedAccountId: 'acct_fixture',
  stripeWebhookSecret: 'whsec_fixture', stripeBillingPortalConfigurationId: 'bpc_fixture',
  smtpHost: 'smtp.staging-domain.com', smtpUser: 'fixture', smtpPass: 'fixture',
  emailFrom: 'Velisse <billing@staging-domain.com>', whatsappProvider: 'openwa',
  openWaBaseUrl: 'http://openwa:2785', openWaApiKey: 'fixture', openWaSessionId: 'fixture',
  openWaWebhookSecret: 'b'.repeat(40), googleClientId: 'fixture'
};
const options = { target: 'test', nodeMajor: 22, mongoConfigured: true, webhookUrl: origin + '/webhook',
  priceIds: checkoutItems().map((_, index) => 'price_fixture' + index) };
assert(checkRelease(config, options).ready);
assert(!checkRelease(config, { ...options, target: 'live' }).ready);
assert(!checkRelease({ ...config, openWaWebhookSecret: '' }, options).ready);
assert(!checkRelease({ ...config, stripeBillingPortalConfigurationId: '' }, options).ready);
assert(!checkRelease({ ...config, clientUrl: 'http://localhost:4200' }, options).ready);
assert(!checkRelease(config, { ...options, priceIds: options.priceIds.map(() => 'price_duplicate') }).ready);
assert(!checkRelease(config, { ...options, nodeMajor: 20 }).ready);
assert(!publicHttps('https://localhost'));
assert(!publicHttps('https://127.0.0.1'));
assert(!publicHttps('https://user:password@velisse.staging-domain.com'));
assert(!publicHttps('https://velisse.staging-domain.com/?token=secret'));
assert(!publicHttps('https://example.com'));
console.log('Release config rejects wrong mode, URLs, missing provider secrets and invalid catalog: OK');
