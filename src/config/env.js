require('dotenv').config();

const nodeEnv = process.env.NODE_ENV || 'development';
const jwtSecret = process.env.JWT_SECRET || (nodeEnv === 'production' ? '' : 'dev_secret');

if (nodeEnv === 'production' && (jwtSecret.length < 32 || jwtSecret === 'change_me_in_production')) {
  throw new Error('JWT_SECRET must be configured with a non-default value in production');
}

// Trust only explicitly configured proxy networks, never arbitrary forwarded headers.
const trustedProxies = String(process.env.TRUST_PROXY || '').split(',').map(value => value.trim()).filter(Boolean);
if (trustedProxies.some(value => /^(true|false|\d+)$/i.test(value))) {
  throw new Error('TRUST_PROXY must contain trusted IP addresses or CIDR networks');
}

module.exports = {
  port: Number(process.env.PORT || 4000),
  nodeEnv,
  trustedProxies,
  clientUrl: process.env.CLIENT_URL || 'http://localhost:4200',
  frontendUrl: process.env.FRONTEND_URL || process.env.CLIENT_URL || 'http://localhost:4200',
  apiPublicBaseUrl: process.env.API_PUBLIC_BASE_URL || '',
  privateMediaApiBaseUrl: process.env.PRIVATE_MEDIA_API_BASE_URL || '',
  externalAllowedOrigins: String(process.env.EXTERNAL_ALLOWED_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
  mongoUri: process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/invitaciones',
  jwtSecret,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  googleClientId: process.env.GOOGLE_CLIENT_ID || '',
  googleMapsApiKey: process.env.GOOGLE_MAPS_API_KEY || '',
  facebookAppId: process.env.FACEBOOK_APP_ID || '',
  facebookAppSecret: process.env.FACEBOOK_APP_SECRET || '',
  appleClientId: process.env.APPLE_CLIENT_ID || '',
  allowUnverifiedSocialLogin: false,
  facebookGraphVersion: process.env.FACEBOOK_GRAPH_VERSION || 'v24.0',
  allowDevPlanSwitch: nodeEnv !== 'production' && String(process.env.ALLOW_DEV_PLAN_SWITCH || 'true').toLowerCase() === 'true',
  publicBaseUrl: process.env.PUBLIC_BASE_URL || 'http://localhost:4200',
  awsRegion: process.env.AWS_REGION || 'us-east-1',
  s3Bucket: process.env.AWS_S3_BUCKET || '',
  mediaPublicBaseUrl: process.env.MEDIA_PUBLIC_BASE_URL || '',
  privateMediaEnabled: process.env.PRIVATE_MEDIA_ENABLED === 'true',
  mediaLegacyBaseUrls: String(process.env.MEDIA_LEGACY_BASE_URLS || '').split(',').map(value => value.trim()).filter(Boolean),
  unsplashAccessKey: process.env.UNSPLASH_ACCESS_KEY || '',
  stripeSecretKey: process.env.STRIPE_SECRET_KEY || '',
  stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET || '',
  stripeExpectedAccountId: process.env.STRIPE_EXPECTED_ACCOUNT_ID || '',
  stripeMode: process.env.STRIPE_MODE || '',
  stripeBillingPortalConfigurationId: process.env.STRIPE_BILLING_PORTAL_CONFIGURATION_ID || '',
  stripePriceEssential6m: process.env.STRIPE_PRICE_ESSENTIAL_6M || '',
  stripePriceSignature12m: process.env.STRIPE_PRICE_SIGNATURE_12M || process.env.STRIPE_PRICE_EVENT_12M || '',
  stripePriceExperience12m: process.env.STRIPE_PRICE_EXPERIENCE_12M || '',
  stripePriceEvent12m: process.env.STRIPE_PRICE_EVENT_12M || '',
  stripePriceExternalDashboard12m: process.env.STRIPE_PRICE_EXTERNAL_DASHBOARD_12M || '',
  stripePricePlannerStudioMonthly: process.env.STRIPE_PRICE_PLANNER_STUDIO_MONTHLY || '',
  stripePricePlannerStudioYearly: process.env.STRIPE_PRICE_PLANNER_STUDIO_YEARLY || '',
  stripePricePlannerProMonthly: process.env.STRIPE_PRICE_PLANNER_PRO_MONTHLY || '',
  stripePricePlannerProYearly: process.env.STRIPE_PRICE_PLANNER_PRO_YEARLY || '',
  stripePriceAddonWhiteLabel: process.env.STRIPE_PRICE_ADDON_WHITE_LABEL || '',
  stripePriceAddonExtraGuests: process.env.STRIPE_PRICE_ADDON_EXTRA_GUESTS || '',
  stripePriceAddonExtraPhotos: process.env.STRIPE_PRICE_ADDON_EXTRA_PHOTOS || '',
  stripePriceAddonDj: process.env.STRIPE_PRICE_ADDON_DJ || '',
  stripePriceAddonPremiumTemplate: process.env.STRIPE_PRICE_ADDON_PREMIUM_TEMPLATE || '',
  stripePriceAddonExtraCollaborators: process.env.STRIPE_PRICE_ADDON_EXTRA_COLLABORATORS || '',
  stripePriceAddonExtension: process.env.STRIPE_PRICE_ADDON_EXTENSION || '',
  stripePriceProductAlbumBasic: process.env.STRIPE_PRICE_PRODUCT_ALBUM_BASIC || '',
  stripePriceProductAlbumLarge: process.env.STRIPE_PRICE_PRODUCT_ALBUM_LARGE || '',
  stripePriceProductRenewal: process.env.STRIPE_PRICE_PRODUCT_RENEWAL || '',
  stripePriceServiceAssistance: process.env.STRIPE_PRICE_SERVICE_ASSISTANCE || '',
  stripePriceServiceCustomDesign: process.env.STRIPE_PRICE_SERVICE_CUSTOM_DESIGN || '',
  stripePriceServiceConcierge: process.env.STRIPE_PRICE_SERVICE_CONCIERGE || '',
  resendApiKey: process.env.RESEND_API_KEY || '',
  emailFrom: process.env.EMAIL_FROM || 'Invitaciones <hola@tudominio.com>',
  emailTo: process.env.EMAIL_TO || process.env.emailAddress || '',
  emailReplyTo: process.env.EMAIL_REPLY_TO || '',
  emailConsentRequired: String(process.env.EMAIL_CONSENT_REQUIRED || 'false').toLowerCase() === 'true',
  emailDailyOwnerLimit: Math.max(1, Math.min(5000, Math.floor(Number(process.env.EMAIL_DAILY_OWNER_LIMIT) || 1000))),
  emailDailyGlobalLimit: Math.max(1, Math.min(25000, Math.floor(Number(process.env.EMAIL_DAILY_GLOBAL_LIMIT) || 10000))),
  emailSendRateLimit: Math.max(1, Math.min(7, Math.floor(Number(process.env.EMAIL_SEND_RATE_LIMIT) || 5))),
  smtpHost: process.env.SMTP_HOST || '',
  smtpPort: Number(process.env.SMTP_PORT || 587),
  smtpSecure: String(process.env.SMTP_SECURE || 'false').toLowerCase() === 'true',
  smtpRequireTls: String(process.env.SMTP_REQUIRE_TLS || 'false').toLowerCase() === 'true',
  smtpService: process.env.SMTP_SERVICE || '',
  smtpUser: process.env.SMTP_USER || process.env.emailAddress || '',
  smtpPass: process.env.SMTP_PASS || process.env.emailPssw || '',
  whatsappProvider: process.env.WHATSAPP_PROVIDER || 'disabled',
  whatsappPilotRecipients: String(process.env.WHATSAPP_PILOT_RECIPIENTS || '').split(',').map(value => value.trim()).filter(Boolean),
  whatsappPilotDailyLimit: Number(process.env.WHATSAPP_PILOT_DAILY_LIMIT || 5),
  whatsappFallbackProvider: process.env.WHATSAPP_FALLBACK_PROVIDER || '',
  whatsappOpenWaTimeoutMs: Number(process.env.WHATSAPP_OPENWA_TIMEOUT_MS || 12000),
  whatsappPhoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || '',
  whatsappAccessToken: process.env.WHATSAPP_ACCESS_TOKEN || '',
  whatsappApiVersion: process.env.WHATSAPP_API_VERSION || 'v22.0',
  whatsappWebhookVerifyToken: process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || '',
  whatsappAppSecret: process.env.WHATSAPP_APP_SECRET || '',
  openWaBaseUrl: process.env.OPENWA_BASE_URL || '',
  openWaMediaBaseUrl: process.env.OPENWA_MEDIA_BASE_URL || '',
  openWaApiKey: process.env.OPENWA_API_KEY || '',
  openWaWebhookSecret: process.env.OPENWA_WEBHOOK_SECRET || '',
  openWaSessionId: process.env.OPENWA_SESSION_ID || '',
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  geminiProjectId: process.env.GEMINI_PROJECT_ID || '',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-1.5-flash',
  openaiApiKey: process.env.OPENAI_API_KEY || '',
  openaiModel: process.env.OPENAI_MODEL || 'gpt-4o'
};
