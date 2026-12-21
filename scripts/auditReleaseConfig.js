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
  check('S3 bucket and media origin', config.s3Bucket && publicHttps(config.mediaPublicBaseUrl));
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
