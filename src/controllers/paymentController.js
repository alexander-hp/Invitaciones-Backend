const Stripe = require('stripe');
const Event = require('../models/Event');
const Invitation = require('../models/Invitation');
const Payment = require('../models/Payment');
const ServiceRequest = require('../models/ServiceRequest');
const User = require('../models/User');
const VisualTemplateUsage = require('../models/VisualTemplateUsage');
const env = require('../config/env');
const {
  COMMERCIAL_CATALOG,
  PLAN_DEFINITIONS,
  EXTRA_PACKAGE_DEFINITIONS,
  normalizePlan,
  getPlanDefinition,
  getExtraPackageDefinition,
  getCheckoutItemDefinition,
  getEffectivePlanDefinition,
  isSubscriptionActive,
  isEventPlanActive,
  eventValidityEnd,
  eventPublicAvailability,
  hasActiveAlbumProduct,
  effectivePlanKey,
  planExpiresAt
} = require('../config/plans');
const asyncHandler = require('../utils/asyncHandler');
const { requireEventAccess } = require('../utils/eventAccess');

const stripe = env.stripeSecretKey ? new Stripe(env.stripeSecretKey) : null;
const CANONICAL_PLAN_KEYS = [
  'free',
  'essential',
  'signature',
  'experience',
  'external_dashboard_12m',
  'planner_studio_monthly',
  'planner_studio_yearly',
  'planner_pro_monthly',
  'planner_pro_yearly'
];

function canonicalPlans() {
  return CANONICAL_PLAN_KEYS.map((key) => PLAN_DEFINITIONS[key]);
}

function groupedPlans() {
  const plans = canonicalPlans();
  return {
    free: plans.filter((plan) => plan.billingType === 'free'),
    oneTime: plans.filter((plan) => plan.billingType === 'one_time' && plan.key !== 'external_dashboard_12m'),
    externalDashboard: plans.filter((plan) => plan.key === 'external_dashboard_12m'),
    subscriptions: plans.filter((plan) => plan.billingType === 'subscription')
  };
}

function priceIdForPlan(plan) {
  const map = {
    STRIPE_PRICE_ESSENTIAL_6M: env.stripePriceEssential6m,
    STRIPE_PRICE_SIGNATURE_12M: env.stripePriceSignature12m,
    STRIPE_PRICE_EXPERIENCE_12M: env.stripePriceExperience12m,
    STRIPE_PRICE_EVENT_12M: env.stripePriceEvent12m,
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
  return plan.stripePriceEnv ? map[plan.stripePriceEnv] : '';
}

function lineItemForPlan(plan) {
  const price = priceIdForPlan(plan);
  if (price) return { price, quantity: 1 };

  return {
    price_data: {
      currency: 'mxn',
      unit_amount: plan.amount,
      product_data: { name: plan.name },
      ...(plan.billingType === 'subscription'
        ? { recurring: { interval: plan.billingCycle === 'yearly' ? 'year' : 'month' } }
        : {})
    },
    quantity: 1
  };
}

function resolveRequestedPlan(payload) {
  const raw = normalizePlan(payload.package);
  if (raw === 'planner_studio_monthly' || raw === 'planner_studio_yearly') {
    if (payload.package === 'studio') {
      return payload.billingCycle === 'yearly' ? 'planner_studio_yearly' : 'planner_studio_monthly';
    }
    return raw;
  }
  if (raw === 'planner_pro_monthly' || raw === 'planner_pro_yearly') {
    if (payload.package === 'pro') {
      return payload.billingCycle === 'yearly' ? 'planner_pro_yearly' : 'planner_pro_monthly';
    }
    return raw;
  }
  return raw;
}

async function eventForCheckout({ payload, owner }) {
  let eventId = payload.event;
  if (payload.invitation) {
    const invitation = await Invitation.findOne({ _id: payload.invitation, owner }).select('_id event');
    if (!invitation) {
      const error = new Error('Invitacion no encontrada');
      error.statusCode = 404;
      throw error;
    }
    eventId = String(invitation.event);
  }

  if (!eventId) return null;
  const event = await Event.findOne({ _id: eventId, owner });
  if (!event) {
    const error = new Error('Evento no encontrado');
    error.statusCode = 404;
    throw error;
  }
  return event;
}

async function activateExtraPayment(payment) {
  const extra = getExtraPackageDefinition(payment.package);
  if (!extra) return;

  const activatedAt = payment.activationStartedAt;

  if (!payment.event && (extra.key === 'product_album_basic' || extra.key === 'product_album_large')) {
    const created = await Event.findOneAndUpdate({ _id: payment._id, owner: payment.owner }, { $setOnInsert: {
      owner: payment.owner,
      mode: 'standalone_album',
      type: 'otro',
      title: extra.key === 'product_album_large' ? 'Álbum Independiente (2,000 fotos)' : 'Álbum Independiente',
      date: activatedAt,
      externalPortalSlug: `album-${payment._id}`,
      plan: 'free',
      planActivatedAt: activatedAt,
      planExpiresAt: planExpiresAt(activatedAt, 'essential'),
      guestPortalSettings: {
        albumEnabled: true,
        songsEnabled: false,
        dedicationsEnabled: false,
        passEnabled: false
      },
      addons: [
        {
          packageKey: extra.key,
          quantity: 1,
          paymentId: payment._id,
          activatedAt
        }
      ]
    } }, { upsert: true, new: true, setDefaultsOnInsert: true });
    payment.event = created._id;
  } else if (payment.event && extra.scope === 'event') {
    const isAlbum = ['product_album_basic', 'product_album_large'].includes(extra.key);
    // Atomic per-payment marker prevents duplicate extras and extensions on webhook retries.
    const filter = { _id: payment.event, owner: payment.owner, appliedPaymentIds: { $ne: payment._id } };
    await Event.updateOne(filter, [{ $set: {
      appliedPaymentIds: { $concatArrays: [{ $ifNull: ['$appliedPaymentIds', []] }, [payment._id]] },
      addons: { $concatArrays: [{ $ifNull: ['$addons', []] }, [{
        packageKey: extra.key, quantity: 1, paymentId: payment._id, activatedAt
      }]] },
      ...(isAlbum ? {
        planActivatedAt: activatedAt,
        planExpiresAt: { $max: [{ $ifNull: ['$planExpiresAt', activatedAt] }, planExpiresAt(activatedAt, 'essential')] },
        guestPortalSettings: { albumEnabled: true, songsEnabled: false, dedicationsEnabled: false, passEnabled: false }
      } : {}),
      ...(extra.extensionMonths ? { planExpiresAt: { $dateAdd: {
        startDate: { $max: [{ $ifNull: ['$planExpiresAt', activatedAt] }, activatedAt] },
        unit: 'month', amount: extra.extensionMonths
      } } } : {})
    } }]);
    if (!await Event.exists({ _id: payment.event, owner: payment.owner, appliedPaymentIds: payment._id })) {
      throw new Error('No se pudo aplicar el extra al evento');
    }
  }
  await ServiceRequest.updateOne({ payment: payment._id }, { paymentStatus: 'paid' });
}

async function activateOneTimePayment(payment) {
  if (getExtraPackageDefinition(payment.package)) {
    await activateExtraPayment(payment);
    return;
  }
  const plan = getPlanDefinition(payment.package);
  const isStandaloneDashboard = plan.key === 'external_dashboard_12m';
  if (plan.scope !== 'event' || (!payment.event && !isStandaloneDashboard)) throw new Error('Pago sin evento valido');

  const activatedAt = payment.activationStartedAt;
  const expiresAt = planExpiresAt(activatedAt, plan.key);
  payment.expiresAt = expiresAt;

  if (!payment.event && isStandaloneDashboard) {
    const created = await Event.findOneAndUpdate({ _id: payment._id, owner: payment.owner }, { $setOnInsert: {
      owner: payment.owner,
      mode: 'external_dashboard',
      type: 'otro',
      title: 'Dashboard Externo',
      date: activatedAt,
      plan: plan.key,
      planActivatedAt: activatedAt,
      planExpiresAt: expiresAt,
      externalPortalEnabled: true,
      externalPortalSlug: `dashboard-${payment._id}`
    } }, { upsert: true, new: true, setDefaultsOnInsert: true });
    payment.event = created._id;
  } else {
    await Event.updateOne(
      { _id: payment.event, owner: payment.owner, appliedPaymentIds: { $ne: payment._id } },
      {
        $set: { plan: plan.key,
        planActivatedAt: activatedAt,
        ...(isStandaloneDashboard ? { mode: 'external_dashboard', externalPortalEnabled: true } : {}) },
        $max: { planExpiresAt: expiresAt },
        $addToSet: { appliedPaymentIds: payment._id }
      }
    );
    if (!await Event.exists({ _id: payment.event, owner: payment.owner, appliedPaymentIds: payment._id })) {
      throw new Error('No se pudo activar el plan del evento');
    }
  }

  // Update any published community template usage record with the paid amount so 5% reward is accurate
  try {
    const usages = await VisualTemplateUsage.find({ event: payment.event });
    for (const usage of usages) {
      const paidAmount = payment.amount || plan.amount || 0;
      usage.payment = payment._id;
      usage.eventPlan = plan.key;
      usage.eventPaidAmount = paidAmount;
      usage.currency = payment.currency || 'mxn';
      usage.rewardAmount = usage.isSelfUse ? 0 : Math.round(paidAmount * ((usage.rewardPercent || 5) / 100));
      await usage.save();
    }
  } catch (err) {
    console.warn('[activateOneTimePayment] Failed to sync VisualTemplateUsage:', err.message);
  }
}

async function applySubscriptionToUser({ userId, planKey, status, customerId, subscriptionId, currentPeriodEnd, cancelAtPeriodEnd }) {
  await User.findByIdAndUpdate(userId, {
    subscriptionPlan: planKey,
    subscriptionStatus: status || 'inactive',
    stripeCustomerId: customerId,
    stripeSubscriptionId: subscriptionId,
    subscriptionCurrentPeriodEnd: currentPeriodEnd ? new Date(currentPeriodEnd * 1000) : null,
    subscriptionCancelAtPeriodEnd: Boolean(cancelAtPeriodEnd)
  });
}

async function applySubscriptionObject(subscription) {
  const metadata = subscription.metadata || {};
  const userId = metadata.userId;
  const planKey = normalizePlan(metadata.package || metadata.plan);
  if (!userId || getPlanDefinition(planKey).billingType !== 'subscription') return;
  const payment = await Payment.findOne({
    owner: userId, package: planKey, stripeSubscriptionId: subscription.id, status: 'paid'
  });
  if (!payment) return;
  const periodEnd = subscription.current_period_end || subscription.items?.data?.[0]?.current_period_end;
  await User.updateOne({ _id: userId, stripeSubscriptionId: subscription.id }, {
    subscriptionPlan: planKey,
    subscriptionStatus: subscription.status || 'inactive',
    ...(periodEnd ? { subscriptionCurrentPeriodEnd: new Date(periodEnd * 1000) } : {}),
    subscriptionCancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end)
  });
}

exports.billingPortal = asyncHandler(async (req, res) => {
  if (!stripe || !req.user.stripeCustomerId || !req.user.stripeSubscriptionId) {
    return res.status(409).json({ message: 'No hay una suscripcion de Stripe vinculada a tu cuenta.' });
  }
  const session = await stripe.billingPortal.sessions.create({
    customer: req.user.stripeCustomerId,
    return_url: `${env.clientUrl}/new/plan`
  });
  res.json({ url: session.url });
});

async function fulfillCheckout(payment, session, stripeEventId) {
  const metadata = session.metadata || {};
  const mode = payment.billingType === 'subscription' ? 'subscription' : 'payment';
  const matches = (!payment.stripeSessionId || payment.stripeSessionId === session.id) &&
    String(payment._id) === metadata.paymentId &&
    String(payment.owner) === metadata.userId && payment.package === metadata.package &&
    (!metadata.eventId || String(payment.event) === metadata.eventId) &&
    session.mode === mode && session.currency === payment.currency && session.amount_total === payment.amount;
  if (!matches || session.status !== 'complete' || session.payment_status !== 'paid' ||
      payment.status === 'refunded') return false;
  if (payment.status === 'paid') return true;

  payment = await Payment.findOneAndUpdate({ _id: payment._id, status: { $in: ['pending', 'failed'] } }, [
    { $set: { activationStartedAt: { $ifNull: ['$activationStartedAt', new Date()] } } }
  ], { new: true });
  if (!payment) return Boolean(await Payment.exists({ stripeSessionId: session.id, status: 'paid' }));

  payment.stripeSessionId = session.id;
  payment.stripeCustomerId = session.customer || payment.stripeCustomerId;
  payment.stripeSubscriptionId = session.subscription || payment.stripeSubscriptionId;
  if (mode === 'subscription') {
    if (!session.subscription) throw new Error('Pago sin suscripcion de Stripe');
    const sub = await stripe.subscriptions.retrieve(session.subscription);
    const periodEnd = sub.current_period_end || sub.items?.data?.[0]?.current_period_end;
    if (!periodEnd || sub.metadata?.paymentId !== String(payment._id)) throw new Error('Suscripcion no verificable');
    await applySubscriptionToUser({
      userId: payment.owner, planKey: payment.package, status: sub.status,
      customerId: session.customer, subscriptionId: sub.id, currentPeriodEnd: periodEnd,
      cancelAtPeriodEnd: sub.cancel_at_period_end
    });
  } else {
    await activateOneTimePayment(payment);
  }
  payment.status = 'paid';
  payment.paidAt = payment.activationStartedAt;
  payment.stripeEventId = stripeEventId;
  await payment.save();
  return true;
}

exports.listPlans = asyncHandler(async (_req, res) => {
  res.json({
    plans: canonicalPlans(),
    groups: groupedPlans(),
    catalog: COMMERCIAL_CATALOG,
    devPlanSwitchEnabled: env.allowDevPlanSwitch,
    stripeCheckoutEnabled: Boolean(stripe),
    checkoutItems: [...canonicalPlans().filter((plan) => plan.key !== 'free'), ...Object.values(EXTRA_PACKAGE_DEFINITIONS)].map((item) => ({
      packageKey: item.key,
      mode: item.billingType === 'subscription' ? 'subscription' : 'payment',
      priceSource: !stripe ? 'disabled' : priceIdForPlan(item) ? 'stripe_price' : 'catalog'
    }))
  });
});

async function getPlannerUsageForUser(user) {
  if (!isSubscriptionActive(user)) return null;
  const subDef = getPlanDefinition(normalizePlan(user.subscriptionPlan || user.plan));
  const lim = subDef?.plannerLimits;
  if (!lim) return null;
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const [activeUsed, monthUsed] = await Promise.all([
    Event.countDocuments({ owner: user._id, plannerCovered: true, status: { $ne: 'archived' } }),
    Event.countDocuments({ owner: user._id, plannerAssignedAt: { $gte: monthStart } })
  ]);
  return {
    activeUsed,
    activeLimit: lim.activeEvents,
    monthUsed,
    monthLimit: lim.newEventsPerMonth,
    planName: subDef.name
  };
}

exports.status = asyncHandler(async (req, res) => {
  let event = null;
  let ownerPlanUser = req.user;
  if (req.query.eventId) {
    const access = await requireEventAccess({ eventId: req.query.eventId, user: req.user, permission: 'view_event', select: '_id title mode plan planActivatedAt planExpiresAt plannerCovered plannerAssignedAt addons' });
    event = access.event;
    ownerPlanUser = access.ownerPlanUser;
  }
  const paymentOwner = event ? event.owner : req.user._id;
  const payments = event && String(paymentOwner) !== String(req.user._id) ? []
    : await Payment.find({ owner: paymentOwner, ...(event ? { event: event._id } : {}) }).sort('-createdAt').limit(10);

  const accountUser = event ? ownerPlanUser : req.user;
  const subscriptionActive = isSubscriptionActive(accountUser);
  const accountPlan = effectivePlanKey(accountUser);
  const plannerUsage = subscriptionActive ? await getPlannerUsageForUser(accountUser) : null;

  res.json({
    plan: accountPlan,
    planDefinition: getPlanDefinition(accountPlan),
    subscriptionPlan: accountUser.subscriptionPlan,
    subscriptionStatus: accountUser.subscriptionStatus || 'inactive',
    subscriptionActive,
    subscriptionCurrentPeriodEnd: accountUser.subscriptionCurrentPeriodEnd,
    subscriptionCancelAtPeriodEnd: Boolean(accountUser.subscriptionCancelAtPeriodEnd),
    billingPortalAvailable: Boolean(stripe && !event && accountUser.stripeCustomerId && accountUser.stripeSubscriptionId),
    plannerUsage,
    eventPlan: event ? normalizePlan(event.plan) : undefined,
    eventPlanDefinition: event ? getEffectivePlanDefinition(ownerPlanUser, event) : undefined,
    eventPlanActive: event ? isEventPlanActive(event) || hasActiveAlbumProduct(event) : undefined,
    eventPlanActivatedAt: event?.planActivatedAt,
    eventPlanExpiresAt: event ? eventValidityEnd(event) : undefined,
    eventPublicAvailability: event ? eventPublicAvailability(ownerPlanUser, event) : undefined,
    eventPlannerCovered: event ? Boolean(event.plannerCovered) : undefined,
    eventMode: event?.mode,
    payments,
    inheritedFromEventOwner: event ? String(event.owner) !== String(req.user._id) : false,
    devPlanSwitchEnabled: env.allowDevPlanSwitch,
    stripeCheckoutEnabled: Boolean(stripe)
  });
});

exports.updatePlannerSlot = asyncHandler(async (req, res) => {
  if (!isSubscriptionActive(req.user)) {
    const error = new Error('Necesitas una suscripción Wedding Planner activa para asignar cupos.');
    error.statusCode = 402;
    throw error;
  }

  const { eventId, covered } = req.validated.body;
  const event = await Event.findOne({ _id: eventId, owner: req.user._id });
  if (!event) {
    const error = new Error('Evento no encontrado');
    error.statusCode = 404;
    throw error;
  }

  if (covered && !event.plannerCovered) {
    const usage = await getPlannerUsageForUser(req.user);
    if (usage && usage.activeUsed >= usage.activeLimit) {
      const error = new Error(`Ya ocupaste tus ${usage.activeLimit} eventos activos simultáneos de ${usage.planName}. Libera uno o contrata su plan individual.`);
      error.statusCode = 402;
      throw error;
    }
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const alreadyCountedThisMonth = event.plannerAssignedAt && new Date(event.plannerAssignedAt) >= monthStart;
    if (usage && !alreadyCountedThisMonth && usage.monthUsed >= usage.monthLimit) {
      const error = new Error(`Ya asignaste tus ${usage.monthLimit} eventos nuevos de este mes en ${usage.planName}. Puedes pagar este evento por separado o esperar al próximo ciclo.`);
      error.statusCode = 402;
      throw error;
    }
    event.plannerCovered = true;
    if (!alreadyCountedThisMonth) {
      event.plannerAssignedAt = now;
    }
    await event.save();
  } else if (!covered && event.plannerCovered) {
    event.plannerCovered = false;
    await event.save();
  }

  const plannerUsage = await getPlannerUsageForUser(req.user);
  res.json({
    event,
    plannerUsage,
    eventPlanDefinition: getEffectivePlanDefinition(req.user, event),
    message: event.plannerCovered
      ? `«${event.title}» ahora está cubierto por tu suscripción ${plannerUsage?.planName || 'Planner'}.`
      : `«${event.title}» ahora usa su plan independiente (${normalizePlan(event.plan).toUpperCase()}).`
  });
});

exports.createCheckout = asyncHandler(async (req, res) => {
  const payload = req.validated.body;
  const isExtraKey = Boolean(EXTRA_PACKAGE_DEFINITIONS[payload.package]);
  const planKey = isExtraKey ? payload.package : resolveRequestedPlan(payload);
  const selected = getCheckoutItemDefinition(planKey);
  if (!selected || selected.key === 'free') {
    const error = new Error('Paquete invalido');
    error.statusCode = 400;
    throw error;
  }

  const isStandaloneProduct = ['external_dashboard_12m', 'product_album_basic', 'product_album_large'].includes(selected.key);
  const event = await eventForCheckout({ payload, owner: req.user._id });
  if (isStandaloneProduct && event && event.mode !== (selected.key === 'external_dashboard_12m' ? 'external_dashboard' : 'standalone_album')) {
    return res.status(400).json({ message: 'Selecciona un espacio compatible con este producto.' });
  }
  if (event && selected.extensionMonths && !isEventPlanActive(event) && event.plan === 'free' &&
      !(event.mode === 'standalone_album' && event.addons?.some(addon => ['product_album_basic', 'product_album_large'].includes(addon.packageKey)))) {
    return res.status(400).json({ message: 'Contrata primero un plan por evento o un album independiente.' });
  }
  if (event && !selected.isExtra && selected.scope === 'event' && event.mode === 'standalone_album') {
    return res.status(400).json({ message: 'Para este espacio, contrata un producto de album independiente.' });
  }
  if (event && !selected.isExtra && selected.scope === 'event' && isEventPlanActive(event) &&
      getPlanDefinition(event.plan).tierRank > selected.tierRank) {
    return res.status(409).json({ message: 'No puedes sustituir un plan vigente por otro inferior.' });
  }
  if (selected.billingType === 'subscription' && req.user.stripeSubscriptionId &&
      !['canceled', 'inactive', 'incomplete_expired'].includes(req.user.subscriptionStatus)) {
    return res.status(409).json({ message: 'Ya tienes una suscripcion. Gestiona tu plan actual antes de contratar otro.' });
  }
  const requiresEvent = isStandaloneProduct ? false : (selected.isExtra ? Boolean(selected.requiresEvent) : selected.scope === 'event');
  if (requiresEvent && !event) {
    const error = new Error('Selecciona el evento que se desbloqueara con este pago');
    error.statusCode = 400;
    throw error;
  }

  if (selected.isExtra && selected.minPlanKey && event) {
    const currentDef = getEffectivePlanDefinition(req.user, event);
    const requiredDef = getPlanDefinition(selected.minPlanKey);
    if ((currentDef.tierRank || 0) < (requiredDef.tierRank || 0)) {
      const error = new Error(`«${selected.name}» requiere al menos el plan ${requiredDef.name}.`);
      error.statusCode = 402;
      throw error;
    }
  }

  const resolvedPriceId = priceIdForPlan(selected);
  const checkoutMode = selected.billingType === 'subscription' ? 'subscription' : 'payment';
  if (stripe && checkoutMode === 'subscription') {
    const pending = await Payment.findOne({ owner: req.user._id, billingType: 'subscription', status: 'pending',
      stripeSessionId: { $exists: true, $ne: '' } }).sort('-createdAt');
    if (pending) {
      const session = await stripe.checkout.sessions.retrieve(pending.stripeSessionId);
      if (session.status === 'open' && session.url) {
        if (pending.package === selected.key) return res.json({ checkoutUrl: session.url, sessionId: session.id, payment: pending });
        await stripe.checkout.sessions.expire(session.id);
        await Payment.updateOne({ _id: pending._id, status: 'pending' }, { status: 'failed' });
      } else if (session.status === 'complete') {
        await fulfillCheckout(pending, session, `session_${session.id}`);
        return res.status(409).json({ message: 'Hay una suscripcion en proceso. Actualiza tu estado de pagos antes de continuar.' });
      } else {
        await Payment.updateOne({ _id: pending._id, status: 'pending' }, { status: 'failed' });
      }
    }
  }
  if (stripe && resolvedPriceId) {
    const price = await stripe.prices.retrieve(resolvedPriceId);
    const interval = selected.billingCycle === 'yearly' ? 'year' : 'month';
    if (!price.active || price.currency !== 'mxn' || price.unit_amount !== selected.amount ||
        (checkoutMode === 'subscription'
          ? price.type !== 'recurring' || price.recurring?.interval !== interval || price.recurring?.interval_count !== 1
          : price.type !== 'one_time')) {
      const error = new Error('El precio configurado en Stripe no coincide con el catalogo.');
      error.statusCode = 503;
      throw error;
    }
  }

  const payment = await Payment.create({
    owner: req.user._id,
    event: event ? event._id : undefined,
    invitation: payload.invitation,
    package: selected.key,
    billingType: checkoutMode === 'subscription' ? 'subscription' : 'one_time',
    scope: selected.scope || (event ? 'event' : 'account'),
    amount: selected.amount
  });

  if (selected.isExtra) {
    await ServiceRequest.create({
      owner: req.user._id,
      event: event ? event._id : undefined,
      payment: payment._id,
      packageKey: selected.key,
      category: selected.category || 'addon',
      itemName: selected.name,
      price: Math.round((selected.amount || 0) / 100),
      stripePriceId: resolvedPriceId || undefined,
      paymentStatus: stripe ? 'checkout_started' : 'unpaid',
      status: 'pending',
      userName: req.user.name || 'Usuario Velisse',
      userEmail: req.user.email || '',
      eventId: event ? String(event._id) : undefined,
      eventTitle: event?.title
    }).catch(() => {});
  }

  if (!stripe) {
    return res.json({
      checkoutUrl: null,
      sessionId: null,
      manualPayment: true,
      payment,
      message: 'Stripe no esta configurado. Registra este pago manualmente antes de activar el plan.'
    });
  }

  const metadata = {
    paymentId: String(payment._id),
    userId: String(req.user._id),
    eventId: event ? String(event._id) : '',
    package: selected.key,
    scope: selected.scope || (event ? 'event' : 'account'),
    billingType: checkoutMode === 'subscription' ? 'subscription' : 'one_time',
    isExtra: selected.isExtra ? 'true' : 'false'
  };
  const sessionPayload = {
    mode: checkoutMode,
    success_url: `${env.clientUrl}/new/plan?payment=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${env.clientUrl}/new/plan?payment=cancelled`,
    line_items: [lineItemForPlan(selected)],
    metadata
  };
  if (req.user.stripeCustomerId) {
    sessionPayload.customer = req.user.stripeCustomerId;
  } else {
    sessionPayload.customer_email = req.user.email;
  }
  if (checkoutMode === 'subscription') {
    sessionPayload.subscription_data = { metadata };
  }

  const session = await stripe.checkout.sessions.create(sessionPayload);
  payment.stripeSessionId = session.id;
  payment.stripeCustomerId = session.customer || req.user.stripeCustomerId;
  await payment.save();
  res.json({ checkoutUrl: session.url, sessionId: session.id, payment });
});

exports.confirmSession = asyncHandler(async (req, res) => {
  if (!stripe) {
    return res.json({ confirmed: false, message: 'Stripe no está configurado.' });
  }

  const sessionId = String(req.body?.sessionId || req.query?.sessionId || '').trim();
  const candidates = sessionId
    ? await Payment.find({ owner: req.user._id, stripeSessionId: sessionId }).limit(1)
    : await Payment.find({ owner: req.user._id, status: 'pending', stripeSessionId: { $exists: true, $ne: '' } })
      .sort('-createdAt')
      .limit(5);

  const confirmedPayments = [];

  for (const payment of candidates) {
    if (payment.status === 'paid') {
      confirmedPayments.push(payment);
      continue;
    }
    if (!payment.stripeSessionId) continue;

    let session;
    try {
      session = await stripe.checkout.sessions.retrieve(payment.stripeSessionId);
    } catch (err) {
      console.warn('[confirmSession] Stripe retrieve failed:', err.message);
      continue;
    }

    if (await fulfillCheckout(payment, session, `session_${session.id}`)) {
      confirmedPayments.push(await Payment.findById(payment._id));
    }
  }

  if (!confirmedPayments.length) {
    return res.json({
      confirmed: false,
      message: 'No se encontraron pagos completados pendientes de activar.'
    });
  }

  const latest = confirmedPayments[0];
  let confirmMessage = `Pago confirmado en Stripe. «${latest.package}» activado correctamente.`;
  if (latest.package === 'external_dashboard_12m') {
    confirmMessage = 'Pago confirmado. Se creó tu nuevo Dashboard Externo independiente listo para configurar.';
  } else if (latest.package === 'product_album_basic' || latest.package === 'product_album_large') {
    confirmMessage = 'Pago confirmado. Se creó tu nuevo Álbum Independiente con código QR listo para recibir fotos.';
  }
  res.json({
    confirmed: true,
    count: confirmedPayments.length,
    payment: latest,
    package: latest.package,
    createdEventId: latest.event ? String(latest.event) : undefined,
    message: confirmMessage
  });
});

exports.devSwitchPlan = asyncHandler(async (req, res) => {
  if (!env.allowDevPlanSwitch) {
    const error = new Error('El cambio directo de plan para pruebas no esta habilitado en este entorno.');
    error.statusCode = 403;
    throw error;
  }

  const payload = req.validated.body;
  const planKey = payload.package === 'free' ? 'free' : resolveRequestedPlan(payload);
  const selected = getPlanDefinition(planKey);
  if (!selected) {
    const error = new Error('Plan invalido');
    error.statusCode = 400;
    throw error;
  }

  const now = new Date();
  const expiresAt = planExpiresAt(now, selected.key);
  const user = await User.findById(req.user._id);
  if (!user) {
    const error = new Error('Usuario no encontrado');
    error.statusCode = 404;
    throw error;
  }

  const event = await eventForCheckout({ payload, owner: req.user._id });

  if (selected.scope === 'account') {
    const isStudio = selected.key.startsWith('planner_studio');
    user.plan = isStudio ? 'planner_studio' : 'pro';
    user.subscriptionPlan = selected.key;
    user.subscriptionStatus = 'active';
    user.subscriptionCurrentPeriodEnd = expiresAt;
    await user.save();

    return res.json({
      devSwitched: true,
      plan: selected.key,
      planDefinition: selected,
      subscriptionPlan: user.subscriptionPlan,
      subscriptionStatus: user.subscriptionStatus,
      subscriptionActive: true,
      subscriptionCurrentPeriodEnd: user.subscriptionCurrentPeriodEnd,
      eventPlan: event ? normalizePlan(event.plan) : undefined,
      eventPlanDefinition: event ? getEffectivePlanDefinition(user, event) : undefined,
      message: `Plan de cuenta cambiado a ${selected.name} (modo pruebas).`
    });
  }

  // Plan por evento o Free: desactivamos suscripción Planner de la cuenta para que no opaque el plan de prueba
  user.plan = event ? 'free' : (['free', 'essential', 'signature', 'experience'].includes(selected.key) ? selected.key : 'free');
  user.subscriptionPlan = undefined;
  user.subscriptionStatus = 'inactive';
  user.subscriptionCurrentPeriodEnd = undefined;
  await user.save();

  if (event) {
    event.plan = selected.key;
    event.planActivatedAt = selected.key === 'free' ? undefined : now;
    event.planExpiresAt = selected.key === 'free' ? undefined : expiresAt;
    await event.save();

    return res.json({
      devSwitched: true,
      plan: normalizePlan(user.plan),
      planDefinition: getPlanDefinition(user.plan),
      subscriptionStatus: 'inactive',
      subscriptionActive: false,
      eventPlan: normalizePlan(event.plan),
      eventPlanDefinition: getEffectivePlanDefinition(user, event),
      message: `Plan del evento "${event.title}" cambiado a ${selected.name} (modo pruebas).`
    });
  }

  await Event.updateMany(
    { owner: req.user._id },
    {
      $set: {
        plan: selected.key,
        planActivatedAt: selected.key === 'free' ? null : now,
        planExpiresAt: selected.key === 'free' ? null : (expiresAt || null)
      }
    }
  );

  return res.json({
    devSwitched: true,
    plan: selected.key,
    planDefinition: selected,
    subscriptionStatus: 'inactive',
    subscriptionActive: false,
    message: `Plan cambiado a ${selected.name} para tu cuenta y tus eventos (modo pruebas).`
  });
});

exports.webhook = asyncHandler(async (req, res) => {
  if (!stripe || !env.stripeWebhookSecret) return res.status(501).json({ message: 'Stripe webhook no configurado' });
  const signature = req.headers['stripe-signature'];
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, signature, env.stripeWebhookSecret);
  } catch {
    return res.status(400).json({ message: 'Firma Stripe invalida' });
  }
  console.log('Stripe event:', event.type);

  if (['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type)) {
    const session = await stripe.checkout.sessions.retrieve(event.data.object.id);
    const payment = await Payment.findById(session.metadata?.paymentId) || await Payment.findOne({ stripeSessionId: session.id });
    if (payment && !await fulfillCheckout(payment, session, event.id) && session.payment_status === 'paid') {
      console.warn('Stripe paid session does not match expected payment:', { paymentId: payment._id, eventId: event.id });
    }
  }

  if (['checkout.session.expired', 'checkout.session.async_payment_failed'].includes(event.type)) {
    const session = event.data.object;
    await Payment.updateOne({ stripeSessionId: session.id, status: 'pending', activationStartedAt: null },
      { status: 'failed', stripeEventId: event.id });
  }

  if (event.type === 'invoice.paid') {
    const invoice = event.data.object;
    const subscriptionId = invoice.subscription || invoice.parent?.subscription_details?.subscription;
    if (subscriptionId) {
      const subscription = await stripe.subscriptions.retrieve(subscriptionId);
      await applySubscriptionObject(subscription);
    }
  }

  if (event.type === 'invoice.payment_failed') {
    const invoice = event.data.object;
    const subscriptionId = invoice.subscription || invoice.parent?.subscription_details?.subscription;
    if (subscriptionId) {
      await applySubscriptionObject(await stripe.subscriptions.retrieve(subscriptionId));
    }
  }

  if (event.type === 'customer.subscription.updated') {
    await applySubscriptionObject(await stripe.subscriptions.retrieve(event.data.object.id));
  }

  if (event.type === 'customer.subscription.deleted') {
    const subscription = event.data.object;
    const user = await User.findOne({ stripeSubscriptionId: subscription.id });
    if (user) {
      user.subscriptionStatus = 'canceled';
      user.subscriptionCancelAtPeriodEnd = false;
      user.subscriptionCurrentPeriodEnd = subscription.current_period_end ? new Date(subscription.current_period_end * 1000) : user.subscriptionCurrentPeriodEnd;
      await user.save();
    }
  }

  res.json({ received: true });
});
