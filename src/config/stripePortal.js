function isSafePortalConfiguration(configuration, live) {
  const features = configuration?.features;
  return Boolean(configuration?.active && configuration.livemode === live &&
    features?.invoice_history?.enabled &&
    features?.payment_method_update?.enabled &&
    features?.subscription_cancel?.enabled &&
    features.subscription_cancel.mode === 'at_period_end' &&
    features.subscription_cancel.proration_behavior === 'none' &&
    features?.subscription_update?.enabled === false);
}

module.exports = { isSafePortalConfiguration };
