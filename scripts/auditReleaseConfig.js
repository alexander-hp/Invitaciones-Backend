const net = require('node:net');
const env = require('../src/config/env');
const { checkoutItems, keyMode, priceIdForPlan } = require('../src/config/stripeCatalog');

function publicHttps(value, originOnly = false) {
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    return url.protocol === 'https:' && !url.username && !url.password &&
      !url.search && !url.hash && host.includes('.') && !net.isIP(host) &&
      !/\.(localhost|local|internal|test|invalid|example)$/.test(host) &&
      !/(^|\.)example\.(com|net|org)$/.test(host) &&
      (!originOnly || url.pathname === '/');
  } catch { return false; }
}

function checkRelease(config, options) {
  const checks = [];
  const check = (name, ok) => checks.push({ name, ok: Boolean(ok) });
  const live = options.target === 'live';
  check('production runtime', config.nodeEnv === 'production');
  check('JWT secret', config.jwtSecret?.length >= 32 && !/^(dev_secret|change_me|placeholder)/i.test(config.jwtSecret));
  check('CLIENT_URL', publicHttps(config.clientUrl, true));
  check('FRONTEND_URL', publicHttps(config.frontendUrl, true));
  check('PUBLIC_BASE_URL', publicHttps(config.publicBaseUrl));
  check('API_PUBLIC_BASE_URL', publicHttps(config.apiPublicBaseUrl) && /\/api\/?$/.test(config.apiPublicBaseUrl));
  check('external origins', config.externalAllowedOrigins.every(origin => publicHttps(origin, true)));
  check('Mongo configured explicitly', options.mongoConfigured);
  check('S3 bucket and media origin', config.s3Bucket && (config.privateMediaEnabled || publicHttps(config.mediaPublicBaseUrl)));
  if (live) {
    let isolatedMongo = false;
    try {
      const uri = new URL(config.mongoUri);
      isolatedMongo = uri.protocol === 'mongodb+srv:' && uri.hostname === 'velisse-prod.4e5khpw.mongodb.net' &&
        uri.pathname === '/velisse_prod' && uri.username === 'velisse_prod_app';
    } catch { /* Missing or malformed production URI. */ }
    check('production Mongo isolation', isolatedMongo);
    check('production public origins', [config.clientUrl, config.frontendUrl, config.publicBaseUrl].every(value => {
      try { return new URL(value).origin === 'https://velisse.kyndrasoft.com'; } catch { return false; }
    }) && config.apiPublicBaseUrl?.replace(/\/$/, '') === 'https://velisse.kyndrasoft.com/api');
    check('production media isolation', config.privateMediaEnabled === true && config.s3Bucket === 'kyndrasoft-velisse-prod-media' &&
      (!config.privateMediaApiBaseUrl || config.privateMediaApiBaseUrl.replace(/\/$/, '') === 'https://velisse.kyndrasoft.com/api') &&
      !config.mediaPublicBaseUrl && (config.mediaLegacyBaseUrls || []).every(value => publicHttps(value) && !/staging|d3rcpqu85e5dwp/i.test(value)));
    check('explicit email consent', config.emailConsentRequired === true);
    check('production SES sender and TLS', config.smtpHost === 'email-smtp.us-east-1.amazonaws.com' &&
      !config.smtpService && ((config.smtpPort === 587 && config.smtpRequireTls) || (config.smtpPort === 465 && config.smtpSecure)) &&
      /^(?:[^<>]*<)?invitaciones@mail\.velisse\.kyndrasoft\.com>?$/i.test(config.emailFrom || '') &&
      config.emailReplyTo === 'soporte@kyndrasoft.com');
  }
  check('Stripe mode and intended account', config.stripeMode === options.target &&
    keyMode(config.stripeSecretKey) === options.target && /^acct_[A-Za-z0-9]+$/.test(config.stripeExpectedAccountId));
  check('Stripe webhook secret and URL', /^whsec_/.test(config.stripeWebhookSecret) &&
    publicHttps(options.webhookUrl) && /\/webhook\/?$/.test(options.webhookUrl));
  check('Stripe price IDs', options.priceIds.length === checkoutItems().length &&
    options.priceIds.every(id => /^price_[A-Za-z0-9]+$/.test(id)) && new Set(options.priceIds).size === options.priceIds.length);
  check('Stripe billing portal', /^bpc_[A-Za-z0-9]+$/.test(config.stripeBillingPortalConfigurationId));
  check('SMTP sender and credentials', (config.smtpHost || config.smtpService) && config.smtpUser && config.smtpPass &&
    config.emailFrom && !config.emailFrom.includes('tudominio.com'));
  const providers = [config.whatsappProvider, config.whatsappFallbackProvider].filter(Boolean);
  check('WhatsApp provider selection', providers.every(p => ['disabled', 'openwa', 'meta'].includes(p)));
  if (providers.some(p => p !== 'disabled')) {
    const recipients = config.whatsappPilotRecipients;
    check('WhatsApp bounded pilot', Array.isArray(recipients) && recipients.length > 0 && recipients.length <= 10 &&
      recipients.every(value => typeof value === 'string' && /^[1-9][0-9]{7,14}$/.test(value)) &&
      Number.isInteger(config.whatsappPilotDailyLimit) && config.whatsappPilotDailyLimit > 0 && config.whatsappPilotDailyLimit <= 20 &&
      !config.whatsappFallbackProvider);
  }
  if (providers.includes('openwa')) {
    check('OpenWA credentials and callback token', config.openWaBaseUrl && config.openWaApiKey &&
      config.openWaSessionId && config.openWaWebhookSecret?.length >= 32);
  }
  if (providers.includes('meta')) {
    check('Meta credentials and webhook verification', config.whatsappPhoneNumberId && config.whatsappAccessToken &&
      config.whatsappWebhookVerifyToken && config.whatsappAppSecret);
  }
  check('Google OAuth', config.googleClientId);
  check('Facebook OAuth pair', Boolean(config.facebookAppId) === Boolean(config.facebookAppSecret));
  check('Development bypasses disabled', !config.allowDevPlanSwitch && !config.allowUnverifiedSocialLogin);
  check('Node runtime', options.nodeMajor >= 22);
  return { target: live ? 'live' : 'test', checks, ready: checks.every(row => row.ok) };
}

if (require.main === module) {
  const target = process.argv.includes('--staging') ? 'test' : 'live';
  const result = checkRelease(env, {
    target, nodeMajor: Number(process.versions.node.split('.')[0]),
    mongoConfigured: Boolean(process.env.MONGODB_URI),
    webhookUrl: process.env.STRIPE_EXPECTED_WEBHOOK_URL,
    priceIds: checkoutItems().map(priceIdForPlan)
  });
  console.log(JSON.stringify(result, null, 2));
  if (!result.ready) process.exitCode = 1;
}

module.exports = { checkRelease, publicHttps };
