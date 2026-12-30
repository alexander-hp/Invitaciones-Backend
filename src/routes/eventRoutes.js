const express = require('express');
const multer = require('multer');
const controller = require('../controllers/eventController');
const albumController = require('../controllers/albumController');
const checkInController = require('../controllers/checkInController');
const tableController = require('../controllers/tableController');
const songRequestController = require('../controllers/songRequestController');
const dedicationController = require('../controllers/dedicationController');
const eventLogController = require('../controllers/eventLogController');
const { protect } = require('../middleware/auth');
const { validate, z } = require('../utils/validate');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });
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
const messageTypeBody = z.object({
  confirm: z.boolean().optional(),
  messageType: z.enum(['invitation', 'reminder', 'event_reminder', 'location_change', 'thanks', 'external_link']).optional(),
  messageBody: z.string().trim().min(1).max(2000).optional(),
  externalUrl: z.string().trim().url('Ingresa una URL externa válida (http:// o https://)').max(2000).optional(),
  externalLinkLabel: z.string().trim().max(120).optional(),
  customSubject: z.string().trim().max(200).optional(),
  guestIds: z.array(z.string().min(12)).max(200).optional(),
  attachPass: z.boolean().optional()
}).strict().refine(
  (body) => body.messageType !== 'external_link' || Boolean(body.externalUrl),
  { message: 'Ingresa una URL externa válida para enviar un enlace externo', path: ['externalUrl'] }
);
const eventBody = z.object({
  mode: z.enum(['invitation', 'external_dashboard', 'standalone_album']).optional(),
  usePlannerSlot: z.boolean().optional(),
  externalSiteUrl: z.string().url().optional().or(z.literal('')),
  externalSiteLabel: z.string().max(120).optional().or(z.literal('')),
  externalPortalSlug: z.string().min(3).max(80).regex(/^[a-z0-9-]+$/).optional().or(z.literal('')),
  externalPortalEnabled: z.boolean().optional(),
  externalPortalSettings: z.object({
    rsvpEnabled: z.boolean().optional(),
    albumEnabled: z.boolean().optional(),
    passEnabled: z.boolean().optional(),
    calendarEnabled: z.boolean().optional(),
    showLocation: z.boolean().optional(),
    brandLabel: z.string().max(120).optional().or(z.literal('')),
    welcomeMessage: z.string().max(600).optional().or(z.literal(''))
  }).strict().optional(),
  guestPortalSettings: z.object({
    albumEnabled: z.boolean().optional(),
    songsEnabled: z.boolean().optional(),
    dedicationsEnabled: z.boolean().optional(),
    passEnabled: z.boolean().optional()
  }).strict().optional(),
  externalContent: z.object({
    coverImageUrl: z.string().url().optional().or(z.literal('')),
    heroImageUrl: z.string().url().optional().or(z.literal('')),
    gallery: z.array(z.string().url()).max(100).optional(),
    carousel: z.array(z.string().url()).max(30).optional(),
    spectacularImages: z.array(z.string().url()).max(30).optional(),
    musicUrl: z.string().url().optional().or(z.literal('')),
    musicSettings: musicSettingsBody.optional(),
    audioSections: z.array(z.object({
      _id: z.string().optional(),
      title: z.string().optional(),
      url: z.string().url(),
      description: z.string().optional()
    }).strict()).max(20).optional(),
    sectionMusic: z.record(z.string(), z.string()).optional(),
    sectionMusicCues: z.record(z.string(), musicCueBody).optional(),
    locations: z.array(z.object({
      _id: z.string().optional(),
      type: z.string().optional(),
      name: z.string().optional(),
      address: z.string().optional(),
      mapUrl: z.string().url().optional().or(z.literal('')),
      wazeUrl: z.string().url().optional().or(z.literal('')),
      notes: z.string().optional(),
      time: z.string().optional(),
      lat: z.number().min(-90).max(90).optional(),
      lon: z.number().min(-180).max(180).optional(),
      phone: z.string().max(40).optional(),
      websiteUrl: z.string().url().optional().or(z.literal('')),
      schedule: z.array(z.string().max(160)).max(14).optional(),
      parking: z.string().max(500).optional(),
      transport: z.string().max(500).optional(),
      accessibility: z.string().max(500).optional(),
      priority: z.number().int().min(0).max(1000).optional()
    }).strict()).max(20).optional(),
    sections: z.array(z.object({
      _id: z.string().optional(),
      key: z.string().optional(),
      type: z.enum(['text', 'image', 'video', 'cta', 'iframe', 'timeline', 'story', 'dress_code', 'gift_registry', 'dedications', 'lodging', 'faq', 'people']).optional(),
      title: z.string().optional(),
      body: z.string().optional(),
      url: z.string().url().optional().or(z.literal('')),
      imageUrl: z.string().url().optional().or(z.literal('')),
      roles: z.array(z.string()).optional(),
      order: z.number().int().optional()
    }).strict()).max(50).optional(),
    rsvpSettings: z.object({
      deadline: z.string().optional().or(z.date()),
      allowMaybe: z.boolean().optional(),
      allowChangesUntilDeadline: z.boolean().optional(),
      declineRequiresConfirmation: z.boolean().optional(),
      reminderDaysBeforeDeadline: z.number().int().min(0).max(60).optional(),
      customQuestions: z.array(z.object({
        key: z.string().min(1).optional(),
        label: z.string().min(1),
        type: z.enum(['text', 'textarea', 'select', 'boolean']).optional(),
        required: z.boolean().optional(),
        options: z.array(z.string()).optional()
      }).strict()).max(20).optional()
    }).strict().optional(),
    songRequestSettings: z.object({
      enabled: z.boolean().optional(),
      maxRequestsPerGuest: z.number().int().min(1).max(20).optional(),
      allowDedications: z.boolean().optional(),
      requireApproval: z.boolean().optional()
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
    giftRegistry: z.array(z.object({
      _id: z.string().optional(),
      store: z.string().optional(),
      title: z.string().optional(),
      label: z.string().optional(),
      url: z.string().url().optional().or(z.literal('')),
      imageUrl: z.string().url().optional().or(z.literal('')),
      note: z.string().optional(),
      priority: z.number().int().optional()
    }).strict()).max(20).optional(),
    digitalEnvelope: z.object({
      bank: z.string().optional(),
      account: z.string().regex(/^\d{1,20}$/, 'La cuenta debe contener solo números y un máximo de 20 dígitos').or(z.literal('')).optional(),
      clabe: z.string().regex(/^\d{18}$/, 'La CLABE debe contener exactamente 18 dígitos').or(z.literal('')).optional(),
      holder: z.string().optional(),
      note: z.string().optional(),
      qrImageUrl: z.string().url().optional().or(z.literal(''))
    }).strict().optional(),
    giftSettings: z.object({
      enabled: z.boolean().optional(),
      introText: z.string().max(600).optional(),
      showRegistry: z.boolean().optional(),
      showEnvelope: z.boolean().optional()
    }).strict().optional(),
    dedicationSettings: z.object({
      enabled: z.boolean().optional(),
      requireApproval: z.boolean().optional(),
      introText: z.string().max(600).optional()
    }).strict().optional()
  }).strict().optional(),
  type: z.enum(['boda', 'xv', 'graduacion', 'cumpleanos', 'bautizo', 'otro']),
  title: z.string().min(2),
  hosts: z.array(z.string()).optional(),
  date: z.string().or(z.date()),
  time: z.string().max(30).optional().or(z.literal('')), 
  venue: z.object({ name: z.string().optional(), address: z.string().optional(), mapUrl: z.string().optional() }).optional(),
  agenda: z.array(z.object({ _id: z.string().optional(), time: z.string(), title: z.string(), description: z.string().optional() })).optional(),
  status: z.enum(['draft', 'published', 'archived']).optional()
}).strict();
const eventUpdateBody = eventBody.partial().refine((body) => Object.keys(body).length > 0, 'Se requiere al menos un campo para actualizar');
const checkInLinkBody = z.object({
  label: z.string().optional(),
  days: z.number().int().min(1).max(30).optional()
}).strict();
const tableBody = z.object({
  name: z.string().min(1),
  capacity: z.number().int().min(0).max(100),
  notes: z.string().optional(),
  order: z.number().int().optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  floor: z.number().int().optional(),
  floorName: z.string().optional(),
  shape: z.string().optional(),
  layoutGroup: z.string().max(64).regex(/^[a-zA-Z0-9_-]*$/).optional(),
  width: z.number().int().min(10).max(1200).optional(),
  height: z.number().int().min(10).max(1200).optional()
}).passthrough();
const tableUpdateBody = tableBody.partial().refine((body) => Object.keys(body).length > 0, 'Se requiere al menos un campo para actualizar');
const tableAutoAssignBody = z.object({
  strategy: z.enum(['fill_order', 'by_group']).optional(),
  includeStatuses: z.array(z.enum(['pending', 'confirmed', 'declined'])).min(1).max(3).optional(),
  overwrite: z.boolean().optional()
}).strict();
const tableBatchBody = z.object({
  tables: z.array(tableBody).min(1).max(100)
}).passthrough();
const albumUpdateBody = z.object({ status: z.enum(['pending', 'approved', 'rejected']).optional(), tags: z.array(z.string().trim().min(1).max(50)).optional() }).strict().refine((body) => Object.keys(body).length > 0, 'Se requiere al menos un campo');
const songRequestStatusBody = z.object({ status: z.enum(['pending', 'approved', 'rejected', 'played']).optional(), sortOrder: z.number().int().optional(), priority: z.enum(['high', 'normal']).optional() }).strict().refine((body) => body.status || body.sortOrder !== undefined || body.priority, 'Se requiere status, prioridad u orden');
const songPromotionBody = z.object({
  invitationId: z.string().min(12),
  target: z.enum(['global', 'hero', 'story', 'locations', 'itinerary', 'dressCode', 'rsvp', 'giftRegistry', 'digitalEnvelope', 'lodging', 'gallery', 'guestAlbum', 'dedications', 'songRequests']),
  startSeconds: z.number().min(0).max(86400).optional(),
  endSeconds: z.number().min(0).max(86400).optional(),
  volume: z.number().min(0).max(1).optional(),
  loop: z.boolean().optional()
}).strict().refine((body) => body.endSeconds === undefined || body.endSeconds > (body.startSeconds || 0), {
  message: 'El final debe ser mayor que el inicio',
  path: ['endSeconds']
});
const songRequestBody = z.object({
  guest: z.string().min(12).optional(),
  requesterName: z.string().min(2).optional(),
  requesterEmail: z.string().email().optional(),
  title: z.string().min(1).max(180).optional(),
  artist: z.string().max(180).optional(),
  dedication: z.string().max(500).optional(),
  query: z.string().max(300).optional(),
  url: z.string().url().optional(),
  sourceUrl: z.string().url().optional(),
  status: z.enum(['pending', 'approved', 'played', 'rejected']).optional()
}).strict().refine((body) => body.title || body.query || body.url || body.sourceUrl, 'Se requiere cancion, busqueda o link');
const dedicationStatusBody = z.object({ status: z.enum(['pending', 'approved', 'rejected', 'hidden']) }).strict();
const { guestIdentityLimiter } = require('../utils/externalGuestIdentity');
const publicEmailBody = z.object({ email: z.string().email(), pin: z.string().regex(/^\d{4}$/).optional() }).strict();
const accessLinkSectionsBody = z.object({
  album: z.boolean().optional(),
  songs: z.boolean().optional(),
  dedications: z.boolean().optional(),
  pass: z.boolean().optional(),
  checkIn: z.boolean().optional(),
  dj: z.boolean().optional(),
  clientView: z.boolean().optional(),
  integrationApi: z.boolean().optional()
}).strict();
const accessLinkBody = z.object({
  role: z.enum(['check_in', 'album_review', 'photographer', 'album_view', 'client_view', 'guest_ops', 'dj', 'integration_api', 'guest_portal']),
  label: z.string().max(120).optional(),
  days: z.number().int().min(1).max(365).optional(),
  expiresAt: z.string().datetime().optional(),
  sections: accessLinkSectionsBody.optional()
}).strict();
const accessLinkUpdateBody = z.object({
  label: z.string().max(120).optional(),
  sections: accessLinkSectionsBody.nullable().optional()
}).strict().refine((body) => Object.keys(body).length > 0, 'Se requiere al menos un campo');
const memberPermission = z.enum([
  'view_event',
  'edit_event',
  'view_metrics',
  'manage_guests',
  'manage_tables',
  'check_in',
  'review_album',
  'review_dedications',
  'manage_songs',
  'view_payments'
]);
const memberRole = z.enum(['organizer', 'client', 'venue_owner', 'vendor', 'staff', 'dj', 'photographer']);
const memberBody = z.object({
  email: z.string().email(),
  emailConsent: z.boolean().optional(),
  name: z.string().min(1).max(120).optional().or(z.literal('')),
  role: memberRole,
  permissions: z.array(memberPermission).min(1).max(10).optional()
}).strict();
const memberUpdateBody = z.object({
  name: z.string().min(1).max(120).optional().or(z.literal('')),
  role: memberRole.optional(),
  permissions: z.array(memberPermission).min(1).max(10).optional(),
  status: z.enum(['invited', 'active', 'disabled']).optional()
}).strict().refine((body) => Object.keys(body).length > 0, 'Se requiere al menos un campo');

router.use('/public/:portalSlug', require('../utils/publicEventValidity').requireExternalEventValidity);
router.get('/public/:portalSlug', controller.publicByPortalSlug);
router.get('/public/:portalSlug/album', albumController.publicEventApproved);
router.post('/public/:portalSlug/guest-access', guestIdentityLimiter, validate(z.object({ body: publicEmailBody })), controller.publicGuestAccess);
router.get('/public/:portalSlug/guest-token/:token', controller.publicGuestByToken);
router.post('/public/:portalSlug/album', upload.single('file'), albumController.uploadPublicEvent);
router.get('/member-invites/:token', controller.getMemberInvite);
router.use(protect);
router.get('/', controller.list);
router.post('/', validate(z.object({ body: eventBody })), controller.create);
router.post('/member-invites/:token/accept', controller.acceptMemberInvite);
router.get('/:eventId/logs', eventLogController.list);
router.get('/:id', controller.get);
// Never send or replace unrelated externalContent when saving the invitation editor.
const schedule = z.object({
  revision: z.string().datetime().optional(),
  date: eventBody.shape.date.optional(),
  time: eventBody.shape.time.optional(),
  songRequestSettings: eventBody.shape.externalContent.unwrap().shape.songRequestSettings
}).strict().refine(body => Object.keys(body).some(field => field !== 'revision'));
router.patch('/:id/invitation-schedule', validate(z.object({ body: schedule })), controller.updateInvitationSchedule);
router.patch('/:id', validate(z.object({ body: eventUpdateBody })), controller.update);
router.post('/:eventId/send-email', validate(z.object({ params: z.object({ eventId: z.string().min(12) }), body: messageTypeBody })), controller.sendEmailBulk);
router.post('/:eventId/check-in-link', validate(z.object({ body: checkInLinkBody })), checkInController.createLink);
router.get('/:eventId/tables', tableController.list);
router.patch('/:eventId/tables/layout', validate(z.object({
  body: z.object({ width: z.number().min(4).max(100), height: z.number().min(4).max(100) }).strict()
})), tableController.resize);
router.post('/:eventId/tables/batch', validate(z.object({ body: tableBatchBody })), tableController.createBatch);
router.post('/:eventId/tables', validate(z.object({ body: tableBody })), tableController.create);
router.post('/:eventId/tables/auto-assign', validate(z.object({ body: tableAutoAssignBody })), tableController.autoAssign);
router.patch('/:eventId/tables/:tableId', validate(z.object({ body: tableUpdateBody })), tableController.update);
router.delete('/:eventId/tables/:tableId', tableController.remove);
router.get('/:eventId/album', albumController.list);
router.patch('/:eventId/album/:assetId', validate(z.object({ body: albumUpdateBody })), albumController.update);
router.delete('/:eventId/album/:assetId', albumController.remove);
router.get('/:eventId/song-requests', songRequestController.list);
router.get('/:eventId/song-requests/promotion-options', songRequestController.promotionOptions);
router.post('/:eventId/song-requests', validate(z.object({ body: songRequestBody })), songRequestController.create);
router.post('/:eventId/song-requests/lookup-youtube', songRequestController.lookupYouTube);
router.post('/:eventId/song-requests/:songRequestId/promote', validate(z.object({ body: songPromotionBody })), songRequestController.promoteToInvitation);
router.patch('/:eventId/song-requests/:songRequestId', validate(z.object({ body: songRequestStatusBody })), songRequestController.update);
router.get('/:eventId/dedications', dedicationController.listAdmin);
router.patch('/:eventId/dedications/:dedicationId', validate(z.object({ body: dedicationStatusBody })), dedicationController.updateAdmin);
router.get('/:eventId/access-links', controller.listAccessLinks);
router.post('/:eventId/access-links', validate(z.object({ body: accessLinkBody })), controller.createAccessLink);
router.patch('/:eventId/access-links/:linkId', validate(z.object({ body: accessLinkUpdateBody })), controller.updateAccessLink);
router.delete('/:eventId/access-links/:linkId', controller.revokeAccessLink);
router.get('/:eventId/members', controller.listMembers);
router.post('/:eventId/members', validate(z.object({ body: memberBody })), controller.createMember);
router.patch('/:eventId/members/:memberId', validate(z.object({ body: memberUpdateBody })), controller.updateMember);
router.delete('/:eventId/members/:memberId', controller.removeMember);

module.exports = router;
