const express = require('express');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const albumController = require('../controllers/albumController');
const controller = require('../controllers/invitationController');
const dedicationController = require('../controllers/dedicationController');
const songRequestController = require('../controllers/songRequestController');
const rsvpController = require('../controllers/rsvpController');
const visualDesignRevisionController = require('../controllers/visualDesignRevisionController');
const { protect } = require('../middleware/auth');
const { validate, z } = require('../utils/validate');

const env = require('../config/env');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });
const publicInvitationLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 600, standardHeaders: true, legacyHeaders: false, skip: () => env.nodeEnv !== 'production' });
const guestAccessLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 2000, standardHeaders: true, legacyHeaders: false, skip: () => env.nodeEnv !== 'production' });
const albumUploadLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 500, standardHeaders: true, legacyHeaders: false, skip: () => env.nodeEnv !== 'production' });
const optionalHttpUrl = z.string().url().refine((url) => /^https?:\/\//i.test(url), 'URL debe iniciar con http o https').or(z.literal('')).optional();
const musicCueBody = z.object({
  startSeconds: z.number().min(0).max(86400).optional(),
  endSeconds: z.number().min(0).max(86400).optional(),
  volume: z.number().min(0).max(1).optional(),
  loop: z.boolean().optional()
}).strict().refine((cue) => cue.endSeconds === undefined || cue.startSeconds === undefined || cue.endSeconds > cue.startSeconds, 'El final debe ser mayor al inicio');
const musicSettingsBody = z.object({
  playbackMode: z.enum(['manual', 'first_interaction', 'after_access']).optional(),
  sectionChangeMode: z.enum(['automatic', 'manual']).optional(),
  loop: z.boolean().optional(),
  volume: z.number().min(0).max(1).optional(),
  startSeconds: z.number().min(0).max(86400).optional(),
  endSeconds: z.number().min(0).max(86400).optional()
}).strict().refine((settings) => settings.endSeconds === undefined || settings.startSeconds === undefined || settings.endSeconds > settings.startSeconds, 'El final debe ser mayor al inicio');
const visualLayoutBody = z.object({
  x: z.number().min(-100).max(200),
  y: z.number().min(-10000).max(10000),
  width: z.number().min(1).max(100),
  height: z.number().min(1).max(100),
  rotation: z.number().min(-360).max(360).optional()
}).strict();
const visualLayerBody = z.object({
  id: z.string().min(1).max(100),
  groupId: z.string().min(1).max(100).optional(),
  type: z.enum(['text', 'image', 'video', 'audio', 'button', 'shape', 'field']),
  name: z.string().max(120).optional(),
  text: z.string().max(5000).optional(),
  placeholder: z.string().max(240).optional(),
  url: z.string().max(2000).optional(),
  binding: z.string().max(100).optional(),
  x: z.number().min(-100).max(200),
  y: z.number().min(-10000).max(10000),
  width: z.number().min(1).max(100),
  height: z.number().min(1).max(100),
  rotation: z.number().min(-360).max(360).optional(),
  zIndex: z.number().int().min(0).max(1000).optional(),
  locked: z.boolean().optional(),
  hidden: z.boolean().optional(),
  animation: z.object({
    type: z.enum(['none', 'fade', 'slide-up', 'slide-left', 'slide-right', 'zoom', 'float', 'pulse', 'bounce']),
    duration: z.number().min(0.2).max(10).optional(),
    delay: z.number().min(0).max(10).optional(),
    repeat: z.boolean().optional()
  }).strict().optional(),
  layouts: z.object({
    mobile: visualLayoutBody.optional(),
    tablet: visualLayoutBody.optional(),
    desktop: visualLayoutBody.optional()
  }).strict().optional(),
  style: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional()
}).strict();
const visualModuleStyleBody = z.object({
  layout: z.enum(['list', 'grid']).optional(),
  columns: z.number().int().min(1).max(3).optional(),
  alignment: z.enum(['left', 'center']).optional(),
  surface: z.enum(['transparent', 'solid', 'soft']).optional(),
  cardStyle: z.enum(['none', 'bordered', 'elevated']).optional(),
  gap: z.number().int().min(4).max(32).optional(),
  showTitle: z.boolean().optional()
}).strict();
const visualPluginSettingsBody = z.record(
  z.string().max(80),
  z.union([z.string().max(1000), z.number(), z.boolean()])
);
const visualPluginPartDesignBody = z.object({
  label: z.string().max(160).optional(),
  placeholder: z.string().max(240).optional(),
  x: z.number().min(0).max(100).optional(),
  y: z.number().min(0).max(100).optional(),
  width: z.number().min(1).max(100).optional(),
  height: z.number().min(1).max(100).optional(),
  fontFamily: z.string().max(120).optional(),
  fontSize: z.number().min(8).max(120).optional(),
  fontWeight: z.number().int().min(100).max(900).optional(),
  color: z.string().max(80).optional(),
  backgroundColor: z.string().max(80).optional(),
  backgroundImageUrl: z.string().max(2000).optional(),
  borderColor: z.string().max(80).optional(),
  borderWidth: z.number().min(0).max(20).optional(),
  borderRadius: z.number().min(0).max(200).optional(),
  padding: z.number().min(0).max(80).optional(),
  textAlign: z.enum(['left', 'center', 'right']).optional(),
  boxShadow: z.string().max(240).optional(),
  shape: z.enum(['rectangle', 'pill', 'cloud', 'notebook']).optional(),
  variant: z.enum(['default', 'cards']).optional(),
  hidden: z.boolean().optional()
}).strict();
const visualPluginDesignBody = z.object({
  layout: z.enum(['flow', 'free']).optional(),
  minHeight: z.number().int().min(240).max(1600).optional(),
  parts: z.record(z.string().max(80), visualPluginPartDesignBody).optional()
}).strict();
const visualAccessScreenBody = z.object({
  enabled: z.boolean().optional(),
  title: z.string().max(160).optional(),
  subtitle: z.string().max(300).optional(),
  inputLabel: z.string().max(120).optional(),
  inputPlaceholder: z.string().max(120).optional(),
  buttonText: z.string().max(80).optional(),
  badgeText: z.string().max(80).optional(),
  showBadge: z.boolean().optional(),
  showIcon: z.boolean().optional(),
  iconName: z.string().max(80).optional(),
  logoUrl: z.string().max(2000).optional(),
  cardStyle: z.enum(['glass', 'solid', 'minimal', 'bordered']).optional(),
  cardBgColor: z.string().max(40).optional(),
  cardOpacity: z.number().min(0).max(100).optional(),
  cardRadius: z.number().min(0).max(60).optional(),
  cardShadow: z.enum(['none', 'soft', 'elevated', 'glow']).optional(),
  backgroundType: z.enum(['color', 'gradient', 'image']).optional(),
  backgroundColor: z.string().max(40).optional(),
  backgroundGradient: z.string().max(300).optional(),
  backgroundImageUrl: z.string().max(2000).optional(),
  backgroundOverlayOpacity: z.number().min(0).max(100).optional(),
  backgroundBlur: z.number().min(0).max(40).optional(),
  primaryColor: z.string().max(40).optional(),
  textColor: z.string().max(40).optional(),
  accentColor: z.string().max(40).optional(),
  buttonBgColor: z.string().max(40).optional(),
  buttonTextColor: z.string().max(40).optional(),
  buttonRadius: z.number().min(0).max(60).optional(),
  headingFont: z.string().max(120).optional(),
  bodyFont: z.string().max(120).optional()
}).passthrough();

const visualDesignBody = z.object({
  version: z.number().int().min(1).max(10),
  active: z.boolean(),
  mode: z.enum(['easy', 'advanced']),
  documentType: z.enum(['web', 'pass']).optional(),
  canvasSize: z.object({
    preset: z.string().max(60).optional(),
    name: z.string().max(80).optional(),
    width: z.number().int().min(50).max(4000),
    height: z.number().int().min(50).max(4000),
    unit: z.enum(['px', 'mm', 'cm']).optional(),
    widthMm: z.number().optional(),
    heightMm: z.number().optional(),
    orientation: z.enum(['portrait', 'landscape']).optional()
  }).strict().optional(),
  presentationMode: z.enum(['continuous', 'chapters']).optional(),
  responsiveMode: z.enum(['shared', 'independent']).optional(),
  theme: z.object({
    backgroundColor: z.string().max(40),
    textColor: z.string().max(40),
    accentColor: z.string().max(40),
    headingFont: z.string().max(120),
    bodyFont: z.string().max(120),
    buttonBackgroundColor: z.string().max(40),
    buttonTextColor: z.string().max(40),
    buttonStyle: z.enum(['solid', 'outline', 'soft']),
    buttonRadius: z.number().min(0).max(100)
  }).strict().optional(),
  assets: z.array(z.object({
    id: z.string().min(1).max(100),
    url: z.string().url().max(2000),
    type: z.enum(['image', 'video', 'audio']),
    name: z.string().min(1).max(200),
    attribution: z.string().max(200).optional(),
    attributionUrl: z.string().url().max(2000).optional(),
    sourceUrl: z.string().url().max(2000).optional(),
    createdAt: z.string().datetime().optional()
  }).strict()).max(200).optional(),
  sections: z.array(z.object({
    id: z.string().min(1).max(100),
    type: z.string().min(1).max(80),
    title: z.string().max(160).optional(),
    enabled: z.boolean(),
    layout: z.enum(['flow', 'canvas']),
    height: z.number().int().min(240).max(1600),
    background: z.object({
      color: z.string().max(40).optional(),
      imageUrl: z.string().max(2000).optional(),
      overlay: z.number().min(0).max(1).optional()
    }).strict().optional(),
    moduleStyle: visualModuleStyleBody.optional(),
    pluginSettings: visualPluginSettingsBody.optional(),
    pluginDesign: visualPluginDesignBody.optional(),
    layers: z.array(visualLayerBody).max(100)
  }).strict()).max(50),
  accessScreen: visualAccessScreenBody.optional()
}).strict();
const invitationContentBody = z.object({
  template: z.string().optional(),
  headline: z.string().optional(),
  subheadline: z.string().optional(),
  message: z.string().optional(),
  storyTitle: z.string().optional(),
  storyBody: z.string().optional(),
  palette: z.object({
    primary: z.string().optional(),
    secondary: z.string().optional(),
    accent: z.string().optional()
  }).optional(),
  musicUrl: z.string().optional(),
  musicSettings: musicSettingsBody.optional(),
  sectionMusic: z.record(z.string(), z.string()).optional(),
  sectionMusicCues: z.record(z.string(), musicCueBody).optional(),
  coverImageUrl: z.string().optional(),
  gallery: z.array(z.string()).optional(),
  galleryItems: z.array(z.object({
    _id: z.string().optional(),
    id: z.string().max(100).optional(),
    url: z.string().url().or(z.literal('')),
    featured: z.boolean().optional(),
    title: z.string().max(160).optional(),
    description: z.string().max(1000).optional(),
    dedication: z.string().max(1000).optional(),
    alt: z.string().max(240).optional(),
    fit: z.enum(['cover', 'contain']).optional(),
    focalX: z.number().min(0).max(100).optional(),
    focalY: z.number().min(0).max(100).optional()
  }).strict()).max(100).optional(),
  gallerySettings: z.object({
    displayMode: z.enum(['grid', 'list', 'carousel']).optional(),
    showCaptions: z.boolean().optional(),
    autoplay: z.boolean().optional(),
    intervalSeconds: z.number().int().min(2).max(30).optional()
  }).strict().optional(),
  itinerary: z.array(z.object({
    _id: z.string().optional(),
    time: z.string().optional(),
    title: z.string().optional(),
    description: z.string().optional(),
    icon: z.string().max(80).optional(),
    locationLabel: z.string().max(160).optional(),
    locationUrl: optionalHttpUrl
  }).strict()).optional(),
  locations: z.array(z.object({
    _id: z.string().optional(),
    type: z.string().optional(),
    name: z.string().optional(),
    address: z.string().optional(),
    mapUrl: optionalHttpUrl,
    wazeUrl: optionalHttpUrl,
    notes: z.string().max(1000).optional(),
    lat: z.number().min(-90).max(90).optional(),
    lon: z.number().min(-180).max(180).optional(),
    phone: z.string().max(40).optional(),
    websiteUrl: optionalHttpUrl,
    schedule: z.array(z.string().max(160)).max(14).optional(),
    parking: z.string().max(500).optional(),
    transport: z.string().max(500).optional(),
    accessibility: z.string().max(500).optional(),
    priority: z.number().int().min(0).max(1000).optional()
  }).strict()).max(12).optional(),
  dressCode: z.string().optional(),
  dressCodeDescription: z.string().optional(),
  dressCodeImageUrl: z.string().optional(),
  dressCodeOptions: z.array(z.object({
    title: z.string().optional(),
    description: z.string().optional(),
    color: z.string().regex(/^#[0-9a-f]{6}$/i).or(z.literal('')).optional()
  })).optional(),
  dressCodeWomen: z.string().optional(),
  dressCodeMen: z.string().optional(),
  dressCodeOption1: z.string().optional(),
  dressCodeOption2: z.string().optional(),
  giftRegistry: z.array(z.object({
    _id: z.string().optional(),
    store: z.string().optional(),
    title: z.string().optional(),
    label: z.string().optional(),
    url: z.string().url().or(z.literal('')).optional(),
    imageUrl: z.string().url().or(z.literal('')).optional(),
    note: z.string().optional(),
    priority: z.number().int().optional()
  }).strict()).optional(),
  digitalEnvelope: z.object({
    bank: z.string().optional(),
    account: z.string().regex(/^\d{1,20}$/, 'La cuenta debe contener solo números y un máximo de 20 dígitos').or(z.literal('')).optional(),
    clabe: z.string().regex(/^\d{18}$/, 'La CLABE debe contener exactamente 18 dígitos').or(z.literal('')).optional(),
    holder: z.string().optional(),
    note: z.string().optional(),
    qrImageUrl: z.string().url().or(z.literal('')).optional()
  }).strict().optional(),
  giftSettings: z.object({
    enabled: z.boolean().optional(),
    introText: z.string().max(600).optional(),
    showRegistry: z.boolean().optional(),
    showEnvelope: z.boolean().optional()
  }).strict().optional(),
  songRequestSettings: z.object({
    enabled: z.boolean().optional(),
    maxRequestsPerGuest: z.number().int().min(1).max(20).optional(),
    allowDedications: z.boolean().optional(),
    requireApproval: z.boolean().optional()
  }).strict().optional(),
  dedicationSettings: z.object({
    enabled: z.boolean().optional(),
    requireApproval: z.boolean().optional(),
    introText: z.string().max(600).optional()
  }).strict().optional(),
  moderationSettings: z.object({
    notifyOnReview: z.boolean().optional(),
    autoApproveRoles: z.array(z.string()).max(50).optional(),
    autoApproveGroups: z.array(z.string()).max(100).optional(),
    autoApproveEmails: z.array(z.string().email()).max(1000).optional(),
    autoApprovePhones: z.array(z.string().min(6).max(30)).max(1000).optional(),
    autoApproveAlbum: z.boolean().optional(),
    autoApproveSongs: z.boolean().optional(),
    autoApproveDedications: z.boolean().optional()
  }).strict().optional(),
  brandLogoUrl: z.string().url().or(z.literal('')).optional(),
  brandMonogramUrl: z.string().url().or(z.literal('')).optional(),
  passLogoUrl: z.string().url().or(z.literal('')).optional(),
  hideBranding: z.boolean().optional(),
  sectionSettings: z.object({
    story: z.boolean().optional(),
    locations: z.boolean().optional(),
    itinerary: z.boolean().optional(),
    dressCode: z.boolean().optional(),
    rsvp: z.boolean().optional(),
    giftRegistry: z.boolean().optional(),
    digitalEnvelope: z.boolean().optional(),
    lodging: z.boolean().optional(),
    gallery: z.boolean().optional(),
    guestAlbum: z.boolean().optional(),
    dedications: z.boolean().optional(),
    backgroundMusic: z.boolean().optional(),
    songRequests: z.boolean().optional()
  }).strict().optional(),
  lodging: z.array(z.object({
    _id: z.string().optional(),
    name: z.string().max(160).optional(),
    description: z.string().max(1200).optional(),
    url: z.string().url().or(z.literal('')).optional(),
    imageUrl: z.string().url().or(z.literal('')).optional(),
    address: z.string().max(500).optional(),
    phone: z.string().max(40).optional(),
    mapUrl: z.string().url().or(z.literal('')).optional(),
    wazeUrl: z.string().url().or(z.literal('')).optional(),
    websiteUrl: z.string().url().or(z.literal('')).optional(),
    schedule: z.array(z.string().max(200)).max(30).optional(),
    lat: z.number().min(-90).max(90).optional(),
    lon: z.number().min(-180).max(180).optional(),
    agreementLabel: z.string().max(200).optional(),
    discountCode: z.string().max(100).optional(),
    discountDescription: z.string().max(500).optional(),
    priceLabel: z.string().max(200).optional(),
    services: z.array(z.string().max(120)).max(30).optional(),
    notes: z.string().max(1000).optional(),
    priority: z.number().int().min(0).max(1000).optional()
  }).strict()).max(30).optional(),
  privateAlbum: z.array(z.string()).optional(),
  privateAlbumEnabled: z.boolean().optional(),
  visualDesign: visualDesignBody.optional(),
  visualDesignDraft: visualDesignBody.optional(),
  passDesign: visualDesignBody.optional(),
  passDesignDraft: visualDesignBody.optional(),
  passType: z.enum(['generic', 'custom']).optional(),
  useCustomPass: z.boolean().optional(),
  template: z.string().optional(),
  customHtml: z.string().optional(),
  customCss: z.string().optional(),
  customPageApproved: z.boolean().optional(),
  accessScreen: visualAccessScreenBody.optional()
}).strict();
const rsvpSettingsBody = z.object({
  deadline: z.string().datetime().or(z.string().min(1)).or(z.date()).optional(),
  allowMaybe: z.boolean().optional(),
  allowChangesUntilDeadline: z.boolean().optional(),
  declineRequiresConfirmation: z.boolean().optional(),
  reminderDaysBeforeDeadline: z.number().int().min(0).max(60).optional(),
  identityMethods: z.array(z.enum(['email', 'phone'])).max(2).optional(),
  allowCompanionsDefault: z.boolean().optional(),
  defaultAllowedCompanions: z.number().int().min(0).max(50).optional(),
  maxAttendees: z.number().int().min(1).max(10000).optional(),
  allowedGuestIds: z.array(z.string().min(12)).max(1000).optional(),
  allowedRoles: z.array(z.string().min(1)).max(50).optional(),
  allowedGroups: z.array(z.string().min(1)).max(100).optional(),
  allowedEmails: z.array(z.string().email()).max(1000).optional(),
  allowedPhones: z.array(z.string().min(10).max(30)).max(1000).optional(),
  customQuestions: z.array(z.object({
    key: z.string().min(1).optional(),
    label: z.string().min(1),
    type: z.enum(['text', 'textarea', 'select', 'boolean']).optional(),
    required: z.boolean().optional(),
    options: z.array(z.string()).optional()
  }).strict()).max(20).optional()
}).strict();
const invitationCreateBody = z.object({
  event: z.string().min(12),
  template: z.string().nullable().optional(),
  slug: z.string().min(1).optional(),
  accessMode: z.enum(['open', 'public', 'guest_list', 'specific_users']).optional(),
  rsvpSettings: rsvpSettingsBody.optional(),
  content: invitationContentBody.optional()
}).strict();
const invitationUpdateBody = z.object({
  template: z.string().min(12).nullable().optional(),
  slug: z.string().min(1).optional(),
  accessMode: z.enum(['open', 'public', 'guest_list', 'specific_users']).optional(),
  rsvpSettings: rsvpSettingsBody.optional(),
  content: invitationContentBody.optional()
}).strict().refine((body) => Object.keys(body).length > 0, 'Se requiere al menos un campo para actualizar');
const publicSongRequestBody = z.object({
  guest: z.string().min(12).optional(),
  requesterName: z.string().min(1).max(120).optional(),
  requesterEmail: z.string().email().optional(),
  title: z.string().min(1).max(180).optional(),
  artist: z.string().max(180).optional(),
  dedication: z.string().max(500).optional(),
  query: z.string().max(300).optional(),
  url: z.string().url().optional(),
  sourceUrl: z.string().url().optional(),
  status: z.enum(['pending', 'approved', 'played', 'rejected']).optional()
}).strict().refine((body) => body.title || body.query || body.url || body.sourceUrl, 'Se requiere canción, búsqueda o link');

const dedicationBody = z.object({
  guest: z.string().min(12).optional(),
  publicName: z.string().trim().min(2).max(120).optional().or(z.literal('')),
  email: z.string().trim().email().optional().or(z.literal('')),
  message: z.string().trim().min(2).max(1000),
  type: z.enum(['dedication', 'wish', 'memory', 'toast']).optional(),
  visibility: z.enum(['public', 'hosts_only']).optional()
}).strict();

const selfRegisterGuestBody = z.object({
  name: z.string().trim().min(2, 'El nombre debe tener al menos 2 caracteres').max(120),
  phone: z.string().trim().max(30).optional().or(z.literal('')),
  email: z.string().trim().email('Correo no válido').optional().or(z.literal('')),
  companions: z.number().int().min(0).max(20).optional(),
  companionNames: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
  notes: z.string().trim().max(500).optional().or(z.literal('')),
  group: z.string().trim().max(60).optional().or(z.literal('')),
  status: z.enum(['confirmed', 'pending', 'declined']).optional()
}).strict();

router.get('/public/:slug', publicInvitationLimiter, controller.publicBySlug);
router.use('/public/:slug', require('../utils/publicEventValidity').requirePublicInvitationValidity);
router.post('/public/:slug/self-register-guest', publicInvitationLimiter, validate(z.object({ body: selfRegisterGuestBody })), controller.selfRegisterGuest);
router.get('/public/:slug/album', publicInvitationLimiter, controller.requirePublicAccess, albumController.publicApproved);
router.get('/public/:slug/dedications', publicInvitationLimiter, controller.requirePublicAccess, dedicationController.listInvitationPublic);
router.get('/public/:slug/guest-token/:token', guestAccessLimiter, controller.guestByToken);
router.post('/public/:slug/guest-access', rateLimit({ windowMs: 15 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false }), validate(z.object({ body: z.object({
  email: z.string().email().optional(),
  phone: z.string().min(6).max(30).optional(),
  pin: z.string().trim().max(30).optional()
}).strict().refine((body) => body.email || body.phone, 'Email o telefono requerido') })), controller.guestAccess);
router.get('/public/:slug/my-status', guestAccessLimiter, controller.guestActivity);
router.patch('/public/:slug/my-status/rsvp', guestAccessLimiter, validate(z.object({ body: z.object({
  response: z.enum(['confirmed', 'declined', 'maybe']),
  companions: z.number().int().min(0).max(50).optional(),
  companionNames: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
  message: z.string().max(1000).optional(),
  declineConfirmed: z.boolean().optional()
}).strict() })), rsvpController.updateOwnInvitation);
router.delete('/public/:slug/my-status/album/:assetId', guestAccessLimiter, albumController.removeOwnPendingInvitationAsset);
router.delete('/public/:slug/my-status/song/:songRequestId', guestAccessLimiter, songRequestController.removeOwnPendingInvitation);
router.patch('/public/:slug/my-status/dedication/:dedicationId', guestAccessLimiter, validate(z.object({ body: z.object({
  publicName: z.string().trim().min(2).max(120).optional(),
  message: z.string().trim().min(2).max(1000),
  visibility: z.enum(['public', 'hosts_only']).optional()
}).strict() })), dedicationController.updateOwnPendingInvitation);
router.delete('/public/:slug/my-status/dedication/:dedicationId', guestAccessLimiter, dedicationController.removeOwnPendingInvitation);
router.post('/public/:slug/album-upload', albumUploadLimiter, controller.requirePublicAccess, upload.single('file'), albumController.uploadPublic);
router.post('/public/:slug/dedications', publicInvitationLimiter, controller.requirePublicAccess, validate(z.object({ body: dedicationBody })), dedicationController.createInvitationPublic);
router.get('/public/:slug/song-requests', publicInvitationLimiter, controller.requirePublicAccess, songRequestController.listPublicByInvitation);
router.post('/public/:slug/song-requests', publicInvitationLimiter, controller.requirePublicAccess, validate(z.object({ body: publicSongRequestBody })), songRequestController.createPublicByInvitation);
router.post('/public/:slug/song-lookup', publicInvitationLimiter, controller.requirePublicAccess, songRequestController.lookupYouTubePublic);

router.use(protect);
router.get('/:id/access-requests', controller.listAccessRequests);
router.post('/:id/access-requests/:requestId', validate(z.object({
  body: z.object({approve: z.boolean()}).strict()
})), controller.reviewAccessRequest);
router.get('/', controller.list);
router.get('/preview/:slug', controller.preview);
router.get('/:id/preview', controller.preview);
router.post('/', validate(z.object({ body: invitationCreateBody })), controller.create);
router.get('/:id/visual-revisions', visualDesignRevisionController.list);
router.post('/:id/visual-revisions', validate(z.object({ body: z.object({
  label: z.string().trim().min(1).max(120),
  design: visualDesignBody
}).strict() })), visualDesignRevisionController.create);
router.post('/:id/visual-revisions/:revisionId/restore', visualDesignRevisionController.restore);
router.delete('/:id/visual-revisions/:revisionId', visualDesignRevisionController.remove);
require('../services/textDrafts').routes(router, require('../models/Invitation'));
require('../services/invitationSave').routes(router, {
  Invitation: require('../models/Invitation'), update: controller.update, schema: invitationUpdateBody
});
router.patch('/:id', validate(z.object({ body: invitationUpdateBody })), controller.update);
router.delete('/:id', controller.remove);
router.post('/:id/publish', validate(z.object({ body: z.object({
  source: z.enum(['standard', 'visual']).optional()
}).strict() })), controller.publish);
router.post('/:id/unpublish', controller.unpublish);

module.exports = router;
