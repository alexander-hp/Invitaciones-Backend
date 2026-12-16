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

function priceIdForPlan(plan, overridePriceId) {
  if (overridePriceId && String(overridePriceId).startsWith('price_')) {
    return String(overridePriceId).trim();
  }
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

function lineItemForPlan(plan, overridePriceId) {
  const price = priceIdForPlan(plan, overridePriceId);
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
  const event = await Event.findOne({ _id: eventId, owner }).select('_id title mode plan planActivatedAt planExpiresAt addons');
  if (!event) {
    const error = new Error('Evento no encontrado');
    error.statusCode = 404;
    throw error;
  }
  return event;
}

async function activateExtraPayment(payment, stripeEventId) {
  const extra = getExtraPackageDefinition(payment.package);
  if (!extra) return;

  const activatedAt = new Date();
  payment.status = 'paid';
  payment.paidAt = activatedAt;
  payment.stripeEventId = stripeEventId;
  await payment.save();

  await ServiceRequest.findOneAndUpdate(
    { payment: payment._id },
    { paymentStatus: 'paid' }
  ).catch(() => {});

  if (!payment.event && (extra.key === 'product_album_basic' || extra.key === 'product_album_large')) {
    const created = await Event.create({
      owner: payment.owner,
      mode: 'standalone_album',
      type: 'otro',
      title: extra.key === 'product_album_large' ? 'Álbum Independiente (2,000 fotos)' : 'Álbum Independiente',
      date: activatedAt,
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
    });
    payment.event = created._id;
    await payment.save();
  } else if (payment.event) {
    const ev = await Event.findOne({ _id: payment.event, owner: payment.owner });
    if (ev) {
      ev.addons = Array.isArray(ev.addons) ? ev.addons : [];
      const existing = ev.addons.find((a) => a.packageKey === extra.key);
      if (existing) {
        existing.quantity = (existing.quantity || 1) + 1;
        existing.paymentId = payment._id;
        existing.activatedAt = activatedAt;
      } else {
        ev.addons.push({
          packageKey: extra.key,
          quantity: 1,
          paymentId: payment._id,
          activatedAt
        });
      }
      if (extra.extensionMonths) {
        const base = ev.planExpiresAt && new Date(ev.planExpiresAt) > activatedAt
          ? new Date(ev.planExpiresAt)
          : new Date(activatedAt);
        base.setMonth(base.getMonth() + extra.extensionMonths);
        ev.planExpiresAt = base;
      }
      await ev.save();
    }
  }
}

async function activateOneTimePayment(payment, stripeEventId) {
  if (getExtraPackageDefinition(payment.package)) {
    await activateExtraPayment(payment, stripeEventId);
    return;
  }
  const plan = getPlanDefinition(payment.package);
  const isStandaloneDashboard = plan.key === 'external_dashboard_12m';
  if (plan.scope !== 'event' || (!payment.event && !isStandaloneDashboard)) return;

  const activatedAt = new Date();
  const expiresAt = planExpiresAt(activatedAt, plan.key);
  payment.status = 'paid';
  payment.paidAt = activatedAt;
  payment.expiresAt = expiresAt;
  payment.stripeEventId = stripeEventId;

  if (!payment.event && isStandaloneDashboard) {
    const created = await Event.create({
      owner: payment.owner,
      mode: 'external_dashboard',
      type: 'otro',
      title: 'Dashboard Externo',
      date: activatedAt,
      plan: plan.key,
      planActivatedAt: activatedAt,
      planExpiresAt: expiresAt,
      externalPortalEnabled: true
    });
    payment.event = created._id;
    await payment.save();
  } else {
    await payment.save();
    await Event.findOneAndUpdate(
      { _id: payment.event, owner: payment.owner },
      {
        plan: plan.key,
        planActivatedAt: activatedAt,
        planExpiresAt: expiresAt,
        ...(isStandaloneDashboard ? { mode: 'external_dashboard', externalPortalEnabled: true } : {})
      }
    );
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

async function applySubscriptionToUser({ userId, planKey, status, customerId, subscriptionId, currentPeriodEnd }) {
  await User.findByIdAndUpdate(userId, {
    subscriptionPlan: planKey,
    subscriptionStatus: status || 'active',
    stripeCustomerId: customerId,
    stripeSubscriptionId: subscriptionId,
    subscriptionCurrentPeriodEnd: currentPeriodEnd ? new Date(currentPeriodEnd * 1000) : undefined
  });
}

async function applySubscriptionObject(subscription) {
  const metadata = subscription.metadata || {};
  const userId = metadata.userId;
  const planKey = normalizePlan(metadata.package || metadata.plan || 'planner_pro_monthly');
  if (!userId) return;
  await applySubscriptionToUser({
    userId,
    planKey,
    status: subscription.status,
    customerId: subscription.customer,
    subscriptionId: subscription.id,
    currentPeriodEnd: subscription.current_period_end
  });
}

exports.listPlans = asyncHandler(async (_req, res) => {
  res.json({
    plans: canonicalPlans(),
    groups: groupedPlans(),
    catalog: COMMERCIAL_CATALOG,
    devPlanSwitchEnabled: env.allowDevPlanSwitch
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
    Event.countDocuments({ owner: user._id, plannerCovered: true, plannerAssignedAt: { $gte: monthStart } })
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
  const payments = await Payment.find({ owner: paymentOwner }).sort('-createdAt').limit(10);

  const accountUser = event ? ownerPlanUser : req.user;
  const subscriptionActive = isSubscriptionActive(accountUser);
  const accountPlan = subscriptionActive ? normalizePlan(accountUser.subscriptionPlan) : normalizePlan(accountUser.plan);
  const plannerUsage = subscriptionActive ? await getPlannerUsageForUser(accountUser) : null;

  res.json({
    plan: accountPlan,
    planDefinition: getPlanDefinition(accountPlan),
    subscriptionPlan: accountUser.subscriptionPlan,
    subscriptionStatus: accountUser.subscriptionStatus || 'inactive',
    subscriptionActive,
    subscriptionCurrentPeriodEnd: accountUser.subscriptionCurrentPeriodEnd,
    plannerUsage,
    eventPlan: event ? normalizePlan(event.plan) : undefined,
    eventPlanDefinition: event ? getEffectivePlanDefinition(ownerPlanUser, event) : undefined,
    eventPlanActive: event ? isEventPlanActive(event) : undefined,
    eventPlanActivatedAt: event?.planActivatedAt,
    eventPlanExpiresAt: event?.planExpiresAt,
    eventPlannerCovered: event ? Boolean(event.plannerCovered) : undefined,
    eventMode: event?.mode,
    payments,
    inheritedFromEventOwner: event ? String(event.owner) !== String(req.user._id) : false,
    devPlanSwitchEnabled: env.allowDevPlanSwitch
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
  const event = isStandaloneProduct ? null : await eventForCheckout({ payload, owner: req.user._id });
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

  const resolvedPriceId = priceIdForPlan(selected, payload.stripePriceId);
  let checkoutMode = selected.billingType === 'subscription' ? 'subscription' : 'payment';
  if (stripe && resolvedPriceId) {
    try {
      const stripePrice = await stripe.prices.retrieve(resolvedPriceId);
      checkoutMode = stripePrice.type === 'recurring' ? 'subscription' : 'payment';
    } catch (err) {
      console.warn('[createCheckout] Could not inspect Stripe price type:', err.message);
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
    line_items: [lineItemForPlan(selected, payload.stripePriceId)],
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

    if (session.payment_status === 'paid' || session.status === 'complete') {
      payment.stripeCustomerId = session.customer || payment.stripeCustomerId;
      payment.stripeSubscriptionId = session.subscription || payment.stripeSubscriptionId;

      if (payment.billingType === 'subscription' && payment.scope === 'account') {
        payment.status = 'paid';
        payment.paidAt = new Date();
        await payment.save();
        let currentPeriodEnd;
        if (session.subscription) {
          try {
            const sub = await stripe.subscriptions.retrieve(session.subscription);
            currentPeriodEnd = sub.current_period_end;
          } catch (_) {}
        }
        await applySubscriptionToUser({
          userId: payment.owner,
          planKey: payment.package,
          status: 'active',
          customerId: session.customer,
          subscriptionId: session.subscription,
          currentPeriodEnd
        });
      } else {
        await activateOneTimePayment(payment, `session_${session.id}`);
      }
      confirmedPayments.push(payment);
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
  const event = stripe.webhooks.constructEvent(req.body, signature, env.stripeWebhookSecret);
  console.log('Stripe event:', event.type);

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;
    const payment = await Payment.findById(session.metadata?.paymentId) || await Payment.findOne({ stripeSessionId: session.id });
    if (payment && session.metadata?.userId && String(payment.owner) !== String(session.metadata.userId)) {
      console.warn('Stripe webhook user mismatch:', { paymentId: payment._id, eventId: event.id });
      return res.json({ received: true });
    }

    if (payment && payment.status !== 'paid') {
      payment.stripeSessionId = payment.stripeSessionId || session.id;
      payment.stripeCustomerId = session.customer;
      payment.stripeSubscriptionId = session.subscription;

      if (payment.billingType === 'subscription' && payment.scope === 'account') {
        payment.status = 'paid';
        payment.paidAt = new Date();
        payment.stripeEventId = event.id;
        await payment.save();
        await applySubscriptionToUser({
          userId: payment.owner,
          planKey: payment.package,
          status: 'active',
          customerId: session.customer,
          subscriptionId: session.subscription,
          currentPeriodEnd: undefined
        });
      } else {
        await activateOneTimePayment(payment, event.id);
      }
    }
  }

  if (event.type === 'checkout.session.expired') {
    const session = event.data.object;
    const payment = await Payment.findById(session.metadata?.paymentId) || await Payment.findOne({ stripeSessionId: session.id });
    if (payment && payment.status === 'pending') {
      payment.status = 'failed';
      payment.stripeEventId = event.id;
      await payment.save();
    }
  }

  if (event.type === 'invoice.paid') {
    const invoice = event.data.object;
    if (invoice.subscription) {
      const subscription = await stripe.subscriptions.retrieve(invoice.subscription);
      await applySubscriptionObject(subscription);
    }
  }

  if (event.type === 'invoice.payment_failed') {
    const invoice = event.data.object;
    if (invoice.subscription) {
      const user = await User.findOne({ stripeSubscriptionId: invoice.subscription });
      if (user) {
        user.subscriptionStatus = 'past_due';
        await user.save();
      }
    }
  }

  if (event.type === 'customer.subscription.updated') {
    await applySubscriptionObject(event.data.object);
  }

  if (event.type === 'customer.subscription.deleted') {
    const subscription = event.data.object;
    const user = await User.findOne({ stripeSubscriptionId: subscription.id });
    if (user) {
      user.subscriptionStatus = 'canceled';
      user.subscriptionCurrentPeriodEnd = subscription.current_period_end ? new Date(subscription.current_period_end * 1000) : user.subscriptionCurrentPeriodEnd;
      await user.save();
    }
  }

  res.json({ received: true });
});
