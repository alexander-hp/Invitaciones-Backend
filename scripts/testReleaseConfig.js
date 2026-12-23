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
  openWaWebhookSecret: 'b'.repeat(40), googleClientId: 'fixture',
  whatsappPilotRecipients: ['15550101010'], whatsappPilotDailyLimit: 5
};
const options = { target: 'test', nodeMajor: 22, mongoConfigured: true, webhookUrl: origin + '/webhook',
  priceIds: checkoutItems().map((_, index) => 'price_fixture' + index) };
assert(checkRelease(config, options).ready);
assert(!checkRelease(config, { ...options, target: 'live' }).ready);
assert(!checkRelease({ ...config, openWaWebhookSecret: '' }, options).ready);
assert(!checkRelease({ ...config, whatsappPilotRecipients: [] }, options).ready);
assert(!checkRelease({ ...config, whatsappPilotDailyLimit: 100 }, options).ready);
assert(!checkRelease({ ...config, whatsappFallbackProvider: 'meta' }, options).ready);
assert(!checkRelease({ ...config, stripeBillingPortalConfigurationId: '' }, options).ready);
assert(!checkRelease({ ...config, clientUrl: 'http://localhost:4200' }, options).ready);
assert(!checkRelease(config, { ...options, priceIds: options.priceIds.map(() => 'price_duplicate') }).ready);
assert(!checkRelease(config, { ...options, nodeMajor: 20 }).ready);
assert(!publicHttps('https://localhost'));
assert(!publicHttps('https://127.0.0.1'));
assert(!publicHttps('https://user:password@velisse.staging-domain.com'));
assert(!publicHttps('https://velisse.staging-domain.com/?token=secret'));
assert(!publicHttps('https://example.com'));
const liveConfig = { ...config, mongoUri: 'mongodb+srv://velisse_prod_app:fixture@velisse-prod.4e5khpw.mongodb.net/velisse_prod',
  clientUrl: 'https://velisse.kyndrasoft.com', frontendUrl: 'https://velisse.kyndrasoft.com', publicBaseUrl: 'https://velisse.kyndrasoft.com',
  apiPublicBaseUrl: 'https://velisse.kyndrasoft.com/api', s3Bucket: 'kyndrasoft-velisse-prod-media',
  mediaPublicBaseUrl: '', privateMediaEnabled: true, mediaLegacyBaseUrls: ['https://d3qkhrbm36g9qm.cloudfront.net/media'], stripeMode: 'live', stripeSecretKey: 'rk_live_fixture',
  stripeExpectedAccountId: 'acct_fixture', emailConsentRequired: true, smtpHost: 'email-smtp.us-east-1.amazonaws.com',
  smtpPort: 587, smtpRequireTls: true, emailFrom: 'Velisse <invitaciones@mail.velisse.kyndrasoft.com>', emailReplyTo: 'soporte@kyndrasoft.com' };
const liveOptions = { ...options, target: 'live', webhookUrl: 'https://api-velisse.kyndrasoft.com/webhook' };
assert(checkRelease(liveConfig, liveOptions).ready);
for (const incompatible of [
  { mongoUri: 'mongodb+srv://velisse_prod_app:fixture@velisse-staging.hhjajk0.mongodb.net/velisse_prod' },
  { mongoUri: 'mongodb+srv://velisse_prod_app:fixture@velisse-prod.4e5khpw.mongodb.net/velisse_staging' },
  { s3Bucket: 'kyndrasoft-velisse-staging-media' },
  { apiPublicBaseUrl: 'https://d3rcpqu85e5dwp.cloudfront.net/api' },
  { privateMediaEnabled: false }, { mediaPublicBaseUrl: 'https://media-velisse.kyndrasoft.com' },
  { privateMediaApiBaseUrl: 'https://d3rcpqu85e5dwp.cloudfront.net/api' },
  { mediaLegacyBaseUrls: ['https://d3rcpqu85e5dwp.cloudfront.net/media'] },
  { emailConsentRequired: false }, { smtpHost: 'velisse-staging-mailpit' }, { smtpRequireTls: false }
]) assert(!checkRelease({ ...liveConfig, ...incompatible }, liveOptions).ready);
console.log('Release config rejects wrong mode, URLs, missing provider secrets and invalid catalog: OK');
