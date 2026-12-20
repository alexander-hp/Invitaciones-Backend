const COMMERCIAL_CATALOG = {
  schema: 'velisse.commercial-proposal',
  version: 1,
  revision: '07 dic 2026 · propuesta de lanzamiento',
  addons: [
    { id: 'white_label', name: 'Ocultar marca Velisse', price: 20 },
    { id: 'extra_guests', name: '100 invitados adicionales', price: 49 },
    { id: 'extra_photos', name: '1,000 fotografías adicionales', price: 79 },
    { id: 'dj', name: 'Cabina DJ', price: 49 },
    { id: 'premium_template', name: 'Plantilla premium', price: 49 },
    { id: 'extra_collaborators', name: '5 colaboradores adicionales', price: 29 },
    { id: 'extension', name: 'Extensión de vigencia de 6 meses', price: 49 }
  ],
  otherProducts: [
    { id: 'album_basic', name: 'Álbum independiente básico', price: 99, unit: 'Precio por producto' },
    { id: 'album_large', name: 'Álbum de 2,000 fotos', price: 199, unit: 'Precio por producto' },
    { id: 'external_dashboard', name: 'Dashboard externo', price: 199, unit: 'Precio por evento' },
    { id: 'assistance', name: 'Configuración asistida de 30 min', price: 199, unit: 'Servicio' },
    { id: 'custom_design', name: 'Diseño profesional desde cero', price: 999, unit: 'Desde' },
    { id: 'renewal', name: 'Renovación anual', price: 89, unit: 'Por evento / año' }
  ],
  planner: [
    {
      id: 'studio',
      name: 'Planner Studio',
      monthly: 399,
      annual: 3990,
      newEvents: 3,
      activeEvents: 10,
      collaborators: 3,
      features: 'Herramientas Signature · marca blanca'
    },
    {
      id: 'pro',
      name: 'Planner Pro',
      monthly: 799,
      annual: 7990,
      newEvents: 8,
      activeEvents: 25,
      collaborators: 10,
      features: 'Herramientas Experience · API REST e integraciones'
    }
  ],
  concierge: {
    price: 999,
    description: 'Personalización sobre plantilla, configuración del evento, importación de invitados y dos rondas de ajustes.'
  }
};

function buildLimits(overrides = {}) {
  const base = {
    // 1. Diseño y personalización
    standard_templates: true,
    premium_templates: true,
    community_templates: true,
    invitation_editor: true,
    vip_editor: false,
    access_editor: false,
    registration_editor: false,
    device_preview: true,
    design_history: 3,
    custom_slug: false,
    white_label: false,
    white_label_extra_available: false,
    ai_generations: 0,
    gallery_photos: 20,

    // 2. Secciones de la invitación
    story: true,
    maps: true,
    itinerary: true,
    dress_code: true,
    rsvp: true,
    gifts: true,
    digital_envelope: true,
    lodging: true,
    gallery: true,
    music: true,
    private_access: false,
    self_registration: false,
    collective_album: false,
    dedications: false,
    song_requests: false,

    // 3. Gestión de invitados y logística
    guests: 25,
    import_guests: true,
    export_guests: true,
    pin: false,
    vip_passes: false,
    bulk_passes: false,
    qr_checkin: false,
    tables: false,
    auto_seating: false,
    seating_chart: false,
    multi_floor: false,
    table_qr: false,
    export_chart: false,
    collaborators: 0,
    external_access: 1,
    audit_log: false,

    // 4. Álbum colectivo y experiencia
    album_photos: 20,
    album_storage: '100 MB',
    albumStorageBytes: 100 * 1024 * 1024,
    photo_moderation: true,
    swipe_moderation: false,
    themed_albums: false,
    carousel: true,
    grid: false,
    live_slideshow: false,
    memory_book: false,
    guest_photo_search: false,
    dj: false,
    youtube: false,

    // 5. Comunicación y automatizaciones
    manual_whatsapp: true,
    orchestrator: false,
    automation_capacity: 0,
    send_vip: false,
    campaigns: false,
    reminders: true,
    delivery_tracking: false,
    attachments: false,
    emails: 25,

    // 6. Integraciones y servicios profesionales
    external_portal: false,
    widgets: false,
    custom_html: false,
    rest_api: false,
    integration_tokens: false,
    maxIntegrationTokens: 0,
    integration_ai: false,
    tutorial: true,
    help_center: true,
    tech_support: true,
    priority_support: false,
    validity: '30 días',

    ...overrides
  };

  // CamelCase aliases for backward compatibility across controllers & frontend
  return {
    ...base,
    galleryImages: base.gallery_photos,
    premiumTemplates: Boolean(base.premium_templates),
    exportData: Boolean(base.export_guests),
    whatsappMessaging: Boolean(base.orchestrator),
    whatsappBulk: Boolean(base.orchestrator && base.campaigns),
    whatsappMedia: Boolean(base.attachments),
    checkIn: Boolean(base.qr_checkin),
    seating: Boolean(base.tables),
    guestAlbum: Boolean(base.collective_album),
    externalDashboard: Boolean(base.external_portal),
    customDomain: Boolean(base.custom_slug),
    whiteLabel: base.white_label === true
  };
}

const FREE_LIMITS = buildLimits({});

const ESSENTIAL_LIMITS = buildLimits({
  vip_editor: true,
  access_editor: true,
  registration_editor: true,
  design_history: 10,
  custom_slug: true,
  white_label: false,
  white_label_extra_available: true,
  ai_generations: 0,
  gallery_photos: 50,

  private_access: true,
  self_registration: true,
  collective_album: true,
  dedications: true,
  song_requests: false,

  guests: 100,
  pin: true,
  vip_passes: true,
  bulk_passes: true,
  qr_checkin: true,
  tables: true,
  auto_seating: true,
  seating_chart: true,
  multi_floor: false,
  table_qr: true,
  export_chart: true,
  collaborators: 1,
  external_access: 3,
  audit_log: false,

  album_photos: 100,
  album_storage: '250 MB',
  albumStorageBytes: 250 * 1024 * 1024,
  swipe_moderation: true,
  themed_albums: true,
  grid: true,
  live_slideshow: true,
  memory_book: true,
  guest_photo_search: true,
  dj: false,
  youtube: false,

  orchestrator: true,
  automation_capacity: 500,
  send_vip: true,
  campaigns: true,
  delivery_tracking: true,
  attachments: true,
  emails: 500,

  external_portal: true,
  widgets: true,
  custom_html: true,
  rest_api: true,
  integration_tokens: 'Limitado',
  maxIntegrationTokens: 2,
  integration_ai: true,
  priority_support: false,
  validity: '6 meses'
});

const SIGNATURE_LIMITS = buildLimits({
  ...ESSENTIAL_LIMITS,
  design_history: 30,
  white_label: true,
  white_label_extra_available: false,
  ai_generations: 2,
  gallery_photos: 200,

  song_requests: true,

  guests: 300,
  multi_floor: true,
  collaborators: 5,
  external_access: 10,
  audit_log: true,

  album_photos: 750,
  album_storage: '2 GB',
  albumStorageBytes: 2048 * 1024 * 1024,
  dj: true,
  youtube: true,

  automation_capacity: 2000,
  emails: 2000,

  integration_tokens: 'Limitado',
  maxIntegrationTokens: 5,
  priority_support: true,
  validity: '12 meses'
});

const EXPERIENCE_LIMITS = buildLimits({
  ...SIGNATURE_LIMITS,
  design_history: 100,
  ai_generations: 5,
  gallery_photos: 500,

  guests: 1000,
  collaborators: 15,
  external_access: 30,

  album_photos: 2500,
  album_storage: '5 GB',
  albumStorageBytes: 5120 * 1024 * 1024,

  automation_capacity: 5000,
  emails: 5000,

  integration_tokens: true,
  maxIntegrationTokens: 50,
  priority_support: true,
  validity: '12 meses'
});

const PLAN_DEFINITIONS = {
  free: {
    key: 'free',
    name: 'Free',
    description: 'Captación de clientes',
    amount: 0,
    billingType: 'free',
    scope: 'event',
    tierRank: 0,
    durationDays: 30,
    durationMonths: 0,
    stripePackage: null,
    stripePriceEnv: null,
    limits: FREE_LIMITS
  },
  essential: {
    key: 'essential',
    name: 'Essential',
    description: 'Celebraciones pequeñas',
    amount: 9900,
    billingType: 'one_time',
    scope: 'event',
    tierRank: 1,
    durationMonths: 6,
    stripePackage: 'essential',
    stripePriceEnv: 'STRIPE_PRICE_ESSENTIAL_6M',
    limits: ESSENTIAL_LIMITS
  },
  signature: {
    key: 'signature',
    name: 'Signature',
    description: 'Bodas, XV años y graduaciones',
    amount: 24900,
    billingType: 'one_time',
    scope: 'event',
    tierRank: 2,
    durationMonths: 12,
    stripePackage: 'signature',
    stripePriceEnv: 'STRIPE_PRICE_SIGNATURE_12M',
    limits: SIGNATURE_LIMITS
  },
  experience: {
    key: 'experience',
    name: 'Experience',
    description: 'Eventos de mayor magnitud',
    amount: 44900,
    billingType: 'one_time',
    scope: 'event',
    tierRank: 3,
    durationMonths: 12,
    stripePackage: 'experience',
    stripePriceEnv: 'STRIPE_PRICE_EXPERIENCE_12M',
    limits: EXPERIENCE_LIMITS
  },
  external_dashboard_12m: {
    key: 'external_dashboard_12m',
    name: 'Dashboard Externo',
    description: 'Portal externo, widgets y API para sitio propio',
    amount: 19900,
    billingType: 'one_time',
    scope: 'event',
    tierRank: 2,
    durationMonths: 12,
    stripePackage: 'external_dashboard_12m',
    stripePriceEnv: 'STRIPE_PRICE_EXTERNAL_DASHBOARD_12M',
    limits: SIGNATURE_LIMITS
  },
  planner_studio_monthly: {
    key: 'planner_studio_monthly',
    name: 'Planner Studio (Mensual)',
    description: 'Herramientas Signature · marca blanca · hasta 10 eventos activos',
    amount: 39900,
    billingType: 'subscription',
    scope: 'account',
    billingCycle: 'monthly',
    tierRank: 2.5,
    durationMonths: 1,
    stripePackage: 'planner_studio_monthly',
    stripePriceEnv: 'STRIPE_PRICE_PLANNER_STUDIO_MONTHLY',
    plannerLimits: { newEventsPerMonth: 3, activeEvents: 10, accountCollaborators: 3 },
    limits: buildLimits({
      ...SIGNATURE_LIMITS,
      white_label: true
    })
  },
  planner_studio_yearly: {
    key: 'planner_studio_yearly',
    name: 'Planner Studio (Anual)',
    description: 'Herramientas Signature · marca blanca · ahorro anual',
    amount: 399000,
    billingType: 'subscription',
    scope: 'account',
    billingCycle: 'yearly',
    tierRank: 2.5,
    durationMonths: 12,
    stripePackage: 'planner_studio_yearly',
    stripePriceEnv: 'STRIPE_PRICE_PLANNER_STUDIO_YEARLY',
    plannerLimits: { newEventsPerMonth: 3, activeEvents: 10, accountCollaborators: 3 },
    limits: buildLimits({
      ...SIGNATURE_LIMITS,
      white_label: true
    })
  },
  planner_pro_monthly: {
    key: 'planner_pro_monthly',
    name: 'Planner Pro (Mensual)',
    description: 'Herramientas Experience · API REST e integraciones · hasta 25 eventos activos',
    amount: 79900,
    billingType: 'subscription',
    scope: 'account',
    billingCycle: 'monthly',
    tierRank: 4,
    durationMonths: 1,
    stripePackage: 'planner_pro_monthly',
    stripePriceEnv: 'STRIPE_PRICE_PLANNER_PRO_MONTHLY',
    plannerLimits: { newEventsPerMonth: 8, activeEvents: 25, accountCollaborators: 10 },
    limits: EXPERIENCE_LIMITS
  },
  planner_pro_yearly: {
    key: 'planner_pro_yearly',
    name: 'Planner Pro (Anual)',
    description: 'Herramientas Experience · API REST e integraciones · ahorro anual',
    amount: 799000,
    billingType: 'subscription',
    scope: 'account',
    billingCycle: 'yearly',
    tierRank: 4,
    durationMonths: 12,
    stripePackage: 'planner_pro_yearly',
    stripePriceEnv: 'STRIPE_PRICE_PLANNER_PRO_YEARLY',
    plannerLimits: { newEventsPerMonth: 8, activeEvents: 25, accountCollaborators: 10 },
    limits: EXPERIENCE_LIMITS
  },
  // Legacy keys kept so older stored values resolve cleanly
  event: {
    key: 'signature',
    name: 'Signature',
    description: 'Bodas, XV años y graduaciones',
    amount: 24900,
    billingType: 'one_time',
    scope: 'event',
    tierRank: 2,
    durationMonths: 12,
    stripePackage: 'signature',
    stripePriceEnv: 'STRIPE_PRICE_SIGNATURE_12M',
    limits: SIGNATURE_LIMITS
  },
  event_12m: {
    key: 'event_12m',
    name: 'Signature (Evento Individual)',
    description: 'Bodas, XV años y graduaciones',
    amount: 24900,
    billingType: 'one_time',
    scope: 'event',
    tierRank: 2,
    durationMonths: 12,
    stripePackage: 'event_12m',
    stripePriceEnv: 'STRIPE_PRICE_EVENT_12M',
    limits: SIGNATURE_LIMITS
  },
  pro: {
    key: 'planner_pro_monthly',
    name: 'Planner Pro (Mensual)',
    description: 'Herramientas Experience · API REST e integraciones',
    amount: 79900,
    billingType: 'subscription',
    scope: 'account',
    billingCycle: 'monthly',
    tierRank: 4,
    durationMonths: 1,
    stripePackage: 'planner_pro_monthly',
    stripePriceEnv: 'STRIPE_PRICE_PLANNER_PRO_MONTHLY',
    plannerLimits: { newEventsPerMonth: 8, activeEvents: 25, accountCollaborators: 10 },
    limits: EXPERIENCE_LIMITS
  }
};

const LEGACY_PLAN_ALIASES = {
  basic: 'essential',
  premium: 'signature',
  event: 'event_12m',
  studio: 'planner_studio_monthly',
  planner_studio: 'planner_studio_monthly',
  organizer: 'planner_pro_monthly',
  pro: 'planner_pro_monthly'
};

const ACTIVE_EVENT_PLAN_KEYS = new Set([
  'essential',
  'signature',
  'experience',
  'event',
  'event_12m',
  'external_dashboard_12m'
]);

function normalizePlan(plan) {
  return LEGACY_PLAN_ALIASES[plan] || plan || 'free';
}

function getPlanDefinition(plan) {
  return PLAN_DEFINITIONS[normalizePlan(plan)] || PLAN_DEFINITIONS.free;
}

function getPlanLimits(user) {
  return getPlanDefinition(effectivePlanKey(user)).limits;
}

function isSubscriptionActive(user) {
  const status = user?.subscriptionStatus;
  if (!['active', 'trialing'].includes(status)) return false;
  const periodEnd = user?.subscriptionCurrentPeriodEnd;
  return Boolean(periodEnd && new Date(periodEnd) > new Date());
}

function isLegacyPro(user) {
  return !user?.subscriptionPlan && !user?.stripeSubscriptionId &&
    !user?.subscriptionStatus && ['pro', 'organizer', 'studio', 'planner_studio'].includes(user?.plan);
}

function eventValidityEnd(event) {
  if (event?.planExpiresAt) return new Date(event.planExpiresAt);
  if (!event?.createdAt && !event?.planActivatedAt) return null;
  return planExpiresAt(event.planActivatedAt || event.createdAt, event.plan || 'free');
}

function hasActiveAlbumProduct(event) {
  return event?.mode === 'standalone_album' &&
    (event.addons || []).some((addon) => ['product_album_basic', 'product_album_large'].includes(addon.packageKey)) &&
    eventValidityEnd(event) > new Date();
}

function isEventPlanActive(event) {
  if (!event?.plan || event.plan === 'free') return false;
  const normalized = normalizePlan(event.plan);
  if (!ACTIVE_EVENT_PLAN_KEYS.has(normalized) && !ACTIVE_EVENT_PLAN_KEYS.has(event.plan)) return false;
  return eventValidityEnd(event) > new Date();
}

function eventPublicAvailability(user, event) {
  if (!event || event.status === 'archived') return 'unavailable';
  if (event.plannerCovered && isSubscriptionActive(user) && event.mode === 'invitation') return 'active';
  if (event.mode === 'standalone_album') return hasActiveAlbumProduct(event) ? 'active' : 'expired';
  if (event.mode === 'external_dashboard') {
    return isEventPlanActive(event) && getPlanDefinition(event.plan).limits.external_portal ? 'active' : 'expired';
  }
  return eventValidityEnd(event) > new Date() ? 'active' : 'expired';
}

function effectivePlanKey(user, event) {
  const hasSub = isLegacyPro(user) || isSubscriptionActive(user);
  const subKey = hasSub && (!event || (event.plannerCovered === true && (!event.mode || event.mode === 'invitation')))
    ? normalizePlan(user?.subscriptionPlan || user?.plan || 'planner_pro_monthly')
    : null;
  const evtKey = isEventPlanActive(event) ? normalizePlan(event.plan) : null;

  if (subKey && evtKey) {
    const subDef = getPlanDefinition(subKey);
    const evtDef = getPlanDefinition(evtKey);
    return (evtDef.tierRank || 0) > (subDef.tierRank || 0) ? evtKey : subKey;
  }
  if (subKey) return subKey;
  if (evtKey) return evtKey;
  return 'free';
}

const EXTRA_PACKAGE_DEFINITIONS = {
  addon_white_label: {
    key: 'addon_white_label',
    name: 'Ocultar marca Velisse',
    category: 'addon',
    amount: 2000,
    billingType: 'one_time',
    scope: 'event',
    requiresEvent: true,
    minPlanKey: 'essential',
    stripePriceEnv: 'STRIPE_PRICE_ADDON_WHITE_LABEL'
  },
  addon_extra_guests: {
    key: 'addon_extra_guests',
    name: '100 invitados adicionales',
    category: 'addon',
    amount: 4900,
    billingType: 'one_time',
    scope: 'event',
    requiresEvent: true,
    stripePriceEnv: 'STRIPE_PRICE_ADDON_EXTRA_GUESTS'
  },
  addon_extra_photos: {
    key: 'addon_extra_photos',
    name: '1,000 fotografías adicionales',
    category: 'addon',
    amount: 7900,
    billingType: 'one_time',
    scope: 'event',
    requiresEvent: true,
    stripePriceEnv: 'STRIPE_PRICE_ADDON_EXTRA_PHOTOS'
  },
  addon_dj: {
    key: 'addon_dj',
    name: 'Cabina DJ',
    category: 'addon',
    amount: 4900,
    billingType: 'one_time',
    scope: 'event',
    requiresEvent: true,
    stripePriceEnv: 'STRIPE_PRICE_ADDON_DJ'
  },
  addon_premium_template: {
    key: 'addon_premium_template',
    name: 'Plantilla premium',
    category: 'addon',
    amount: 4900,
    billingType: 'one_time',
    scope: 'event',
    requiresEvent: false,
    stripePriceEnv: 'STRIPE_PRICE_ADDON_PREMIUM_TEMPLATE'
  },
  addon_extra_collaborators: {
    key: 'addon_extra_collaborators',
    name: '5 colaboradores adicionales',
    category: 'addon',
    amount: 2900,
    billingType: 'one_time',
    scope: 'event',
    requiresEvent: true,
    stripePriceEnv: 'STRIPE_PRICE_ADDON_EXTRA_COLLABORATORS'
  },
  addon_extension: {
    key: 'addon_extension',
    name: 'Extensión de vigencia de 6 meses',
    category: 'addon',
    amount: 4900,
    billingType: 'one_time',
    scope: 'event',
    requiresEvent: true,
    extensionMonths: 6,
    stripePriceEnv: 'STRIPE_PRICE_ADDON_EXTENSION'
  },
  product_album_basic: {
    key: 'product_album_basic',
    name: 'Álbum independiente básico',
    category: 'product',
    amount: 9900,
    billingType: 'one_time',
    scope: 'event',
    requiresEvent: false,
    stripePriceEnv: 'STRIPE_PRICE_PRODUCT_ALBUM_BASIC'
  },
  product_album_large: {
    key: 'product_album_large',
    name: 'Álbum de 2,000 fotos',
    category: 'product',
    amount: 19900,
    billingType: 'one_time',
    scope: 'event',
    requiresEvent: false,
    stripePriceEnv: 'STRIPE_PRICE_PRODUCT_ALBUM_LARGE'
  },
  product_renewal: {
    key: 'product_renewal',
    name: 'Renovación anual',
    category: 'product',
    amount: 8900,
    billingType: 'one_time',
    scope: 'event',
    requiresEvent: true,
    extensionMonths: 12,
    stripePriceEnv: 'STRIPE_PRICE_PRODUCT_RENEWAL'
  },
  service_assistance: {
    key: 'service_assistance',
    name: 'Configuración asistida de 30 min',
    category: 'service',
    amount: 19900,
    billingType: 'one_time',
    scope: 'account',
    requiresEvent: false,
    stripePriceEnv: 'STRIPE_PRICE_SERVICE_ASSISTANCE'
  },
  service_custom_design: {
    key: 'service_custom_design',
    name: 'Diseño profesional desde cero',
    category: 'service',
    amount: 99900,
    billingType: 'one_time',
    scope: 'account',
    requiresEvent: false,
    stripePriceEnv: 'STRIPE_PRICE_SERVICE_CUSTOM_DESIGN'
  },
  service_concierge: {
    key: 'service_concierge',
    name: 'Velisse Concierge',
    category: 'concierge',
    amount: 99900,
    billingType: 'one_time',
    scope: 'account',
    requiresEvent: false,
    stripePriceEnv: 'STRIPE_PRICE_SERVICE_CONCIERGE'
  }
};

function getExtraPackageDefinition(packageKey) {
  return EXTRA_PACKAGE_DEFINITIONS[packageKey] || null;
}

function getCheckoutItemDefinition(packageKey) {
  if (EXTRA_PACKAGE_DEFINITIONS[packageKey]) {
    return { ...EXTRA_PACKAGE_DEFINITIONS[packageKey], isExtra: true };
  }
  const normalized = normalizePlan(packageKey);
  if (PLAN_DEFINITIONS[normalized]) {
    return { ...PLAN_DEFINITIONS[normalized], isExtra: false };
  }
  return null;
}

function applyEventAddonsToDefinition(planDef, event) {
  const addons = Array.isArray(event?.addons) ? event.addons : [];
  if (!addons.length) return planDef;

  const limits = { ...planDef.limits };
  let extraMonths = 0;

  for (const addon of addons) {
    const qty = Math.max(1, Number(addon.quantity || 1));
    switch (addon.packageKey) {
      case 'addon_white_label':
        limits.white_label = true;
        limits.whiteLabel = true;
        break;
      case 'addon_extra_guests':
        limits.guests = (Number(limits.guests) || 25) + 100 * qty;
        break;
      case 'addon_extra_photos':
        limits.album_photos = (Number(limits.album_photos) || 20) + 1000 * qty;
        limits.albumStorageBytes = (Number(limits.albumStorageBytes) || 100 * 1024 * 1024) + 2048 * 1024 * 1024 * qty;
        limits.album_storage = `${Math.round((limits.albumStorageBytes / (1024 * 1024 * 1024)) * 10) / 10} GB`;
        break;
      case 'addon_dj':
        limits.dj = true;
        limits.song_requests = true;
        limits.youtube = true;
        break;
      case 'addon_extra_collaborators':
        limits.collaborators = (Number(limits.collaborators) || 0) + 5 * qty;
        break;
      case 'addon_extension':
        extraMonths += 6 * qty;
        break;
      case 'product_renewal':
        extraMonths += 12 * qty;
        break;
      case 'product_album_basic':
      case 'product_album_large': {
        const targetPhotos = addon.packageKey === 'product_album_large' ? 2000 * qty : 250 * qty;
        limits.collective_album = true;
        limits.guestAlbum = true;
        limits.swipe_moderation = true;
        limits.themed_albums = true;
        limits.grid = true;
        limits.live_slideshow = true;
        limits.memory_book = true;
        limits.guest_photo_search = true;
        limits.album_photos = Math.max(Number(limits.album_photos) || 20, targetPhotos);
        limits.external_access = Math.max(Number(limits.external_access) || 0, 3);
        limits.albumStorageBytes = Math.max(Number(limits.albumStorageBytes) || 0, 512 * 1024 * 1024);
        limits.album_storage = limits.albumStorageBytes >= 1024 * 1024 * 1024
          ? `${Math.round(limits.albumStorageBytes / (1024 * 1024 * 1024) * 10) / 10} GB`
          : `${Math.round(limits.albumStorageBytes / (1024 * 1024))} MB`;
        if (addon.packageKey === 'product_album_large') {
          limits.album_storage = '5 GB';
          limits.albumStorageBytes = Math.max(Number(limits.albumStorageBytes) || 0, 5120 * 1024 * 1024);
        }
        break;
      }
      default:
        break;
    }
  }

  if (extraMonths > 0 && limits.validity) {
    limits.validity = `${limits.validity} (+${extraMonths}m extra)`;
  }

  return {
    ...planDef,
    limits
  };
}

function getEffectivePlanDefinition(user, event) {
  const baseDef = getPlanDefinition(effectivePlanKey(user, event));
  return event && eventPublicAvailability(user, event) !== 'active'
    ? baseDef
    : applyEventAddonsToDefinition(baseDef, event);
}

function getEffectivePlanLimits(user, event) {
  return getEffectivePlanDefinition(user, event).limits;
}

function isFeatureAllowed(limits, feature) {
  const val = limits?.[feature];
  if (typeof val === 'number') return val > 0;
  return Boolean(val);
}

function getMinimumPlanNameForFeature(feature) {
  if (isFeatureAllowed(FREE_LIMITS, feature)) return 'Free';
  if (isFeatureAllowed(ESSENTIAL_LIMITS, feature)) return 'Essential';
  if (isFeatureAllowed(SIGNATURE_LIMITS, feature)) return 'Signature';
  return 'Experience';
}

function assertPlanFeature(user, feature, message) {
  const limits = getPlanLimits(user);
  if (isFeatureAllowed(limits, feature)) return;
  const minPlan = getMinimumPlanNameForFeature(feature);
  const error = new Error(message || `Tu plan actual no incluye esta función. Disponible desde el plan ${minPlan}.`);
  error.statusCode = 402;
  error.code = 'PLAN_UPGRADE_REQUIRED';
  error.feature = feature;
  error.requiredPlan = minPlan.toLowerCase();
  throw error;
}

function assertEffectivePlanFeature(user, event, feature, message) {
  const limits = getEffectivePlanLimits(user, event);
  if (isFeatureAllowed(limits, feature)) return;
  const minPlan = getMinimumPlanNameForFeature(feature);
  const error = new Error(message || `El plan actual de este evento no incluye esta función. Disponible desde el plan ${minPlan}.`);
  error.statusCode = 402;
  error.code = 'PLAN_UPGRADE_REQUIRED';
  error.feature = feature;
  error.requiredPlan = minPlan.toLowerCase();
  throw error;
}

function planExpiresAt(fromDate, planKey) {
  const definition = getPlanDefinition(planKey);
  if (definition.durationMonths) {
    const expiresAt = new Date(fromDate || Date.now());
    const day = expiresAt.getUTCDate();
    expiresAt.setUTCDate(1);
    expiresAt.setUTCMonth(expiresAt.getUTCMonth() + definition.durationMonths);
    const daysInMonth = new Date(Date.UTC(expiresAt.getUTCFullYear(), expiresAt.getUTCMonth() + 1, 0)).getUTCDate();
    expiresAt.setUTCDate(Math.min(day, daysInMonth));
    return expiresAt;
  }
  if (definition.durationDays) {
    const expiresAt = new Date(fromDate || Date.now());
    expiresAt.setUTCDate(expiresAt.getUTCDate() + definition.durationDays);
    return expiresAt;
  }
  return undefined;
}

module.exports = {
  COMMERCIAL_CATALOG,
  PLAN_DEFINITIONS,
  EXTRA_PACKAGE_DEFINITIONS,
  LEGACY_PLAN_ALIASES,
  normalizePlan,
  getPlanDefinition,
  getExtraPackageDefinition,
  getCheckoutItemDefinition,
  getPlanLimits,
  isSubscriptionActive,
  isEventPlanActive,
  eventValidityEnd,
  eventPublicAvailability,
  hasActiveAlbumProduct,
  effectivePlanKey,
  getEffectivePlanDefinition,
  getEffectivePlanLimits,
  isFeatureAllowed,
  getMinimumPlanNameForFeature,
  assertPlanFeature,
  assertEffectivePlanFeature,
  planExpiresAt
};
//coment
