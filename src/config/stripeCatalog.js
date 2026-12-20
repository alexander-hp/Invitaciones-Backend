const env = require('./env');
const { PLAN_DEFINITIONS, EXTRA_PACKAGE_DEFINITIONS } = require('./plans');

const canonicalKeys = [
  'free', 'essential', 'signature', 'experience', 'external_dashboard_12m',
  'planner_studio_monthly', 'planner_studio_yearly', 'planner_pro_monthly', 'planner_pro_yearly'
];

function canonicalPlans() {
  return canonicalKeys.map(key => PLAN_DEFINITIONS[key]);
}

function checkoutItems() {
  return [...canonicalPlans().filter(plan => plan.amount > 0), ...Object.values(EXTRA_PACKAGE_DEFINITIONS)];
}

function priceIdForPlan(plan) {
  const map = {
    STRIPE_PRICE_ESSENTIAL_6M: env.stripePriceEssential6m,
    STRIPE_PRICE_SIGNATURE_12M: env.stripePriceSignature12m,
    STRIPE_PRICE_EXPERIENCE_12M: env.stripePriceExperience12m,
    STRIPE_PRICE_EVENT_12M: env.stripePriceEvent12m || env.stripePriceSignature12m,
    STRIPE_PRICE_EXTERNAL_DASHBOARD_12M: env.stripePriceExternalDashboard12m,
    STRIPE_PRICE_PLANNER_STUDIO_MONTHLY: env.stripePricePlannerStudioMonthly,
    STRIPE_PRICE_PLANNER_STUDIO_YEARLY: env.stripePricePlannerStudioYearly,
    STRIPE_PRICE_PLANNER_PRO_MONTHLY: env.stripePricePlannerProMonthly,
    STRIPE_PRICE_PLANNER_PRO_YEARLY: env.stripePricePlannerProYearly,
    STRIPE_PRICE_ADDON_WHITE_LABEL: env.stripePriceAddonWhiteLabel,
    STRIPE_PRICE_ADDON_EXTRA_GUESTS: env.stripePriceAddonExtraGuests,
    STRIPE_PRICE_ADDON_EXTRA_PHOTOS: env.stripePriceAddonExtraPhotos,
    STRIPE_PRICE_ADDON_DJ: env.stripePriceAddonDj,
    STRIPE_PRICE_ADDON_PREMIUM_TEMPLATE: env.stripePriceAddonPremiumTemplate,
    STRIPE_PRICE_ADDON_EXTRA_COLLABORATORS: env.stripePriceAddonExtraCollaborators,
    STRIPE_PRICE_ADDON_EXTENSION: env.stripePriceAddonExtension,
    STRIPE_PRICE_PRODUCT_ALBUM_BASIC: env.stripePriceProductAlbumBasic,
    STRIPE_PRICE_PRODUCT_ALBUM_LARGE: env.stripePriceProductAlbumLarge,
    STRIPE_PRICE_PRODUCT_RENEWAL: env.stripePriceProductRenewal,
    STRIPE_PRICE_SERVICE_ASSISTANCE: env.stripePriceServiceAssistance,
    STRIPE_PRICE_SERVICE_CUSTOM_DESIGN: env.stripePriceServiceCustomDesign,
    STRIPE_PRICE_SERVICE_CONCIERGE: env.stripePriceServiceConcierge
  };
  return map[plan.stripePriceEnv] || '';
}

function productCatalogKey(plan) {
  if (plan.key === 'event_12m') return 'signature';
  if (plan.key === 'external_dashboard_12m') return 'external_dashboard';
  if (plan.key.startsWith('planner_')) return plan.key.split('_')[1];
  return plan.key.replace(/^(addon|product|service)_/, '');
}

function priceMatchesPlan(price, plan) {
  return Boolean(price?.active && price.currency === 'mxn' && price.unit_amount === plan.amount &&
    (plan.billingType === 'subscription'
      ? price.type === 'recurring' && price.recurring?.interval === (plan.billingCycle === 'yearly' ? 'year' : 'month') && price.recurring.interval_count === 1
      : price.type === 'one_time'));
}

function keyMode(key) {
  return /^(sk|rk)_test_/.test(key) ? 'test' : /^(sk|rk)_live_/.test(key) ? 'live' : 'unknown';
}

function configurationError() {
  return Object.assign(new Error('La cuenta de Stripe no coincide con la configuracion del entorno.'), { statusCode: 503 });
}

// Cache successful verification for this client, not a failed network request.
const verified = new WeakMap();
async function assertStripeAccount(stripe) {
  const { stripeExpectedAccountId: accountId, stripeMode: mode, stripeSecretKey: key, nodeEnv } = env;
  if (nodeEnv === 'production' && (!accountId || !mode)) throw configurationError();
  if (mode && (mode !== keyMode(key) || !['test', 'live'].includes(mode))) throw configurationError();
  if (!accountId) return;
  if (!verified.has(stripe)) {
    const check = stripe.accounts.retrieve().then(account => {
      if (account.id !== accountId) throw configurationError();
    }).catch(error => {
      verified.delete(stripe);
      throw error;
    });
    verified.set(stripe, check);
  }
  await verified.get(stripe);
}

module.exports = { canonicalPlans, checkoutItems, priceIdForPlan, productCatalogKey, priceMatchesPlan, keyMode, assertStripeAccount };
