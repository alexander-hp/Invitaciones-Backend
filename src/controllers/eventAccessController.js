const crypto = require('crypto');
const { DeleteObjectCommand, PutObjectCommand, S3Client } = require('@aws-sdk/client-s3');
const AlbumAsset = require('../models/AlbumAsset');
const Dedication = require('../models/Dedication');
const Event = require('../models/Event');
const Invitation = require('../models/Invitation');
const EventAccessToken = require('../models/EventAccessToken');
const EventTable = require('../models/EventTable');
const Guest = require('../models/Guest');
const Rsvp = require('../models/Rsvp');
const SongRequest = require('../models/SongRequest');
const env = require('../config/env');
const asyncHandler = require('../utils/asyncHandler');
const { initialModerationStatus, notifyReviewStatus } = require('../utils/moderation');
const { deriveSongPriority, decorateSongRequest, orderSongRequests } = require('../utils/songQueue');
const { logEventActivity } = require('../services/eventLogService');
const { evaluateAccessLinkState, buildAccessLinkError } = require('../utils/accessLinkValidity');
const { signGuestSession, verifyGuestSessionForEvent } = require('../utils/guestSession');
const { searchYouTubeVideo } = require('./songRequestController');

const s3 = new S3Client({ region: env.awsRegion });
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const MAX_IMAGE_SIZE = 8 * 1024 * 1024;

const ROLE_PERMISSIONS = {
  check_in: ['check_in'],
  album_review: ['album_review'],
  photographer: ['album_upload'],
  album_view: ['album_view'],
  client_view: ['client_view'],
  guest_ops: ['check_in', 'album_review', 'client_view', 'guest_ops', 'song_review'],
  dj: ['song_review'],
  integration_api: ['external_api'],
  guest_portal: ['guest_portal', 'album_view']
};

function hasPermission(access, permission) {
  return ROLE_PERMISSIONS[access.role]?.includes(permission);
}

function buildPublicUrl(key) {
  const baseUrl = env.mediaPublicBaseUrl;
  if (baseUrl) return `${baseUrl.replace(/\/$/, '')}/${key}`;
  return `https://${env.s3Bucket}.s3.${env.awsRegion}.amazonaws.com/${key}`;
}

async function uploadAlbumFile(file, ownerId, eventId) {
  if (!env.s3Bucket) {
    const error = new Error('AWS_S3_BUCKET no configurado');
    error.statusCode = 501;
    throw error;
  }
  if (!file) {
    const error = new Error('Archivo requerido');
    error.statusCode = 400;
    throw error;
  }
  if (!IMAGE_TYPES.has(file.mimetype)) {
    const error = new Error('Tipo de imagen no soportado');
    error.statusCode = 400;
    throw error;
  }
  if (file.size > MAX_IMAGE_SIZE) {
    const error = new Error('La imagen excede 8MB');
    error.statusCode = 400;
    throw error;
  }

  const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '-');
  const key = `album/${ownerId}/${eventId}/photographer-${Date.now()}-${safeName}`;
  await s3.send(new PutObjectCommand({ Bucket: env.s3Bucket, Key: key, ContentType: file.mimetype, Body: file.buffer }));
  return { key, url: buildPublicUrl(key) };
}

async function getActiveAccess(token) {
  const access = await EventAccessToken.findOne({ token });
  const evaluation = evaluateAccessLinkState(access);
  if (!evaluation.ok) {
    throw buildAccessLinkError(evaluation);
  }
  const event = await Event.findById(access.event)
    .select('owner status mode plan planExpiresAt planActivatedAt createdAt plannerCovered addons');
  if (!event) {
    throw Object.assign(new Error('El evento asociado a este enlace ya no está disponible.'), {
      statusCode: 404, code: 'EVENT_NOT_FOUND'
    });
  }
  await require('../utils/publicEventValidity').assertPublicEventAvailable(event);
  return access;
}

function publicGuest(guest) {
  return {
    id: guest._id,
    name: guest.name,
    group: guest.group,
    tableName: guest.tableName,
    seatLabel: guest.seatLabel,
    allowedCompanions: guest.allowedCompanions,
    companions: guest.companions || [],
    checkInCode: guest.checkInCode,
    checkedIn: guest.checkedIn,
    checkedInAt: guest.checkedInAt,
    status: guest.status,
    communicationStatus: guest.communicationStatus
  };
}

function getYouTubeId(url) {
  try {
    const parsed = new URL(url);
    if (parsed.hostname.includes('youtu.be')) return parsed.pathname.split('/').filter(Boolean)[0] || '';
    if (parsed.hostname.includes('youtube.com')) return parsed.searchParams.get('v') || parsed.pathname.split('/').filter(Boolean).pop() || '';
  } catch (_error) {
    return '';
  }
  return '';
}

function resolvePortalSections({ event, invitation, access } = {}) {
  const isPublished = invitation?.status === 'published' && invitation?.publishedContent && Object.keys(invitation.publishedContent).length > 0;
  const invSec = isPublished && invitation.publishedContent.sectionSettings
    ? { ...(invitation?.content?.sectionSettings || {}), ...(invitation.publishedContent.sectionSettings || {}) }
    : (invitation?.content?.sectionSettings || {});

  const invAlbum = typeof invSec.guestAlbum === 'boolean'
    ? invSec.guestAlbum
    : (typeof invitation?.content?.privateAlbumEnabled === 'boolean' ? invitation.content.privateAlbumEnabled : undefined);
  const invSongs = typeof invSec.songRequests === 'boolean'
    ? invSec.songRequests
    : (typeof invitation?.content?.songRequestSettings?.enabled === 'boolean' ? invitation.content.songRequestSettings.enabled : undefined);
  const invDedications = typeof invSec.dedications === 'boolean'
    ? invSec.dedications
    : (typeof invitation?.content?.dedicationSettings?.enabled === 'boolean' ? invitation.content.dedicationSettings.enabled : undefined);

  const gp = event?.guestPortalSettings || {};
  const baseAlbum = typeof gp.albumEnabled === 'boolean'
    ? gp.albumEnabled
    : (invAlbum !== undefined ? invAlbum : true);
  const baseSongs = typeof gp.songsEnabled === 'boolean'
    ? gp.songsEnabled
    : (invSongs !== undefined
      ? invSongs
      : (typeof event?.externalContent?.songRequestSettings?.enabled === 'boolean' ? event.externalContent.songRequestSettings.enabled : true));
  const baseDedications = typeof gp.dedicationsEnabled === 'boolean'
    ? gp.dedicationsEnabled
    : (invDedications !== undefined
      ? invDedications
      : (typeof event?.externalContent?.dedicationSettings?.enabled === 'boolean' ? event.externalContent.dedicationSettings.enabled : true));
  const basePass = typeof gp.passEnabled === 'boolean' ? gp.passEnabled : true;

  const ls = (access?.sections && typeof access.sections.toObject === 'function')
    ? access.sections.toObject()
    : (access?.sections || {});

  return {
    album: typeof ls.album === 'boolean' ? ls.album : baseAlbum,
    songs: typeof ls.songs === 'boolean' ? ls.songs : baseSongs,
    dedications: typeof ls.dedications === 'boolean' ? ls.dedications : baseDedications,
    pass: typeof ls.pass === 'boolean' ? ls.pass : basePass,
    checkIn: typeof ls.checkIn === 'boolean' ? ls.checkIn : true,
    dj: typeof ls.dj === 'boolean' ? ls.dj : baseSongs,
    clientView: typeof ls.clientView === 'boolean' ? ls.clientView : true,
    integrationApi: typeof ls.integrationApi === 'boolean' ? ls.integrationApi : true
  };
}

exports.session = asyncHandler(async (req, res) => {
  const access = await getActiveAccess(req.params.token);
  const isGuestPortal = access.role === 'guest_portal';
  const isGuestOps = access.role === 'guest_ops';
  const portalSecurity = isGuestPortal ? await resolveGuestPortalSecurity(access.event) : null;
  const restrictUnauthPortalData = Boolean(isGuestPortal && portalSecurity?.isRestricted);

  const [event, invitation] = await Promise.all([
    Event.findById(access.event).select(
      (isGuestPortal || isGuestOps)
        ? 'title type date time hosts venue mode externalSiteUrl externalSiteLabel externalPortalSlug guestPortalSettings externalPortalSettings externalContent.coverImageUrl externalContent.heroImageUrl externalContent.songRequestSettings externalContent.dedicationSettings'
        : 'title type date venue mode externalSiteUrl externalSiteLabel externalPortalSlug guestPortalSettings'
    ),
    Invitation.findOne({ event: access.event }).sort('-publishedAt -createdAt').select(
      (isGuestPortal || isGuestOps)
        ? 'slug status accessMode content.coverImageUrl content.privateAlbum content.privateAlbumEnabled content.sectionSettings content.songRequestSettings content.dedicationSettings publishedContent.sectionSettings'
        : 'slug status content.sectionSettings'
    )
  ]);

  if (!event) {
    const error = new Error('El evento asociado a este enlace ya no está disponible.');
    error.statusCode = 404;
    error.code = 'EVENT_NOT_FOUND';
    throw error;
  }

  const portalSections = resolvePortalSections({ event, invitation, access });

  const [guests, rsvps, tables, albumAssets, songRequests, publicDedications] = await Promise.all([
    !isGuestPortal && (hasPermission(access, 'check_in') || hasPermission(access, 'client_view')) && (!isGuestOps || portalSections.checkIn || portalSections.clientView)
      ? Guest.find({ event: access.event }).sort('name')
      : [],
    !isGuestPortal && hasPermission(access, 'client_view') && (!isGuestOps || portalSections.clientView)
      ? Rsvp.find({ event: access.event }).sort('-createdAt').limit(200)
      : [],
    !isGuestPortal && hasPermission(access, 'client_view') && (!isGuestOps || portalSections.clientView)
      ? EventTable.find({ event: access.event }).sort('order name')
      : [],
    isGuestPortal
      ? ((restrictUnauthPortalData || !portalSections.album) ? [] : AlbumAsset.find({ event: access.event, status: 'approved' }).sort('-createdAt').limit(200))
      : ((hasPermission(access, 'album_review') || hasPermission(access, 'album_view') || hasPermission(access, 'album_upload')) && (!isGuestOps || portalSections.album)
        ? AlbumAsset.find({ event: access.event }).sort('-createdAt').limit(200)
        : []),
    isGuestPortal
      ? ((restrictUnauthPortalData || !portalSections.songs)
        ? []
        : SongRequest.find({ event: access.event, status: { $in: ['approved', 'played'] } })
          .select('title artist dedication status sourceProvider sourceUrl thumbnailUrl previewUrl playedAt createdAt sortOrder')
          .sort({ sortOrder: 1, createdAt: -1 })
          .limit(100))
      : (hasPermission(access, 'song_review') && (!isGuestOps || portalSections.dj)
        ? SongRequest.find({ event: access.event }).populate('guest', 'name group roles relationshipLabel visibilityGroup tableName').sort({ sortOrder: 1, createdAt: -1 }).limit(200)
        : []),
    isGuestPortal && !restrictUnauthPortalData && portalSections.dedications
      ? Dedication.find({ event: access.event, status: 'approved', visibility: 'public' })
        .select('publicName message type status visibility createdAt reviewedAt')
        .sort('-createdAt')
        .limit(100)
      : []
  ]);
  access.lastUsedAt = new Date();
  await access.save();
  res.json({
    invitationSlug: invitation?.slug || event?.externalPortalSlug || '',
    invitation: invitation ? { slug: invitation.slug, status: invitation.status } : null,
    role: access.role,
    permissions: ROLE_PERMISSIONS[access.role] || [],
    portalSections,
    ...(portalSecurity ? { portalSecurity: portalSecurity.publicConfig } : {}),
    event,
    guests: guests.map(publicGuest),
    rsvps,
    tables,
    albumAssets,
    publicDedications,
    songRequests: orderSongRequests(songRequests),
    expiresAt: access.expiresAt
  });
});

exports.checkIn = asyncHandler(async (req, res) => {
  const access = await getActiveAccess(req.params.token);
  if (!hasPermission(access, 'check_in')) {
    const error = new Error('Este link no permite check-in');
    error.statusCode = 403;
    throw error;
  }
  const code = String(req.validated.body.code || '').trim().toUpperCase();
  const guest = await Guest.findOne({ event: access.event, checkInCode: code });
  if (!guest) {
    const error = new Error('Codigo de check-in no encontrado para este evento');
    error.statusCode = 404;
    throw error;
  }
  guest.checkedIn = true;
  guest.checkedInAt = guest.checkedInAt || new Date();
  await guest.save();
  access.lastUsedAt = new Date();
  await access.save();
  res.json({ guest: publicGuest(guest) });
});

exports.updateAlbum = asyncHandler(async (req, res) => {
  const access = await getActiveAccess(req.params.token);
  if (!hasPermission(access, 'album_review')) {
    const error = new Error('Este link no permite revisar album');
    error.statusCode = 403;
    throw error;
  }
  const asset = await AlbumAsset.findOneAndUpdate(
    { _id: req.params.assetId, event: access.event },
    { status: req.validated.body.status, reviewedAt: new Date() },
    { new: true }
  );
  if (!asset) {
    const error = new Error('Foto no encontrada');
    error.statusCode = 404;
    throw error;
  }
  const event = await Event.findById(access.event).select('title externalContent');
  await asset.populate('guest', 'name email');
  await notifyReviewStatus({
    guest: asset.guest,
    email: asset.uploaderEmail,
    name: asset.uploaderName,
    event,
    itemType: 'album',
    status: asset.status,
    itemTitle: asset.url,
    settings: event?.externalContent?.moderationSettings || {}
  });
  access.lastUsedAt = new Date();
  await access.save();

  logEventActivity({
    eventId: access.event,
    actor: { name: access.label || 'Staff', role: access.role },
    actorType: 'staff',
    category: 'album',
    action: asset.status === 'approved' ? 'album_approved' : asset.status === 'rejected' ? 'album_rejected' : 'album_updated',
    description: asset.status === 'approved' ? 'Foto aprobada por staff' : asset.status === 'rejected' ? 'Foto denegada por staff' : 'Foto de álbum actualizada por staff',
    metadata: { assetId: asset._id, status: asset.status, uploaderName: asset.uploaderName }
  });

  res.json({ asset });
});

exports.uploadAlbum = asyncHandler(async (req, res) => {
  const access = await getActiveAccess(req.params.token);
  if (!hasPermission(access, 'album_upload')) {
    const error = new Error('Este link no permite subir fotos');
    error.statusCode = 403;
    throw error;
  }
  const event = await Event.findById(access.event).select('_id owner title externalContent');
  if (!event) {
    const error = new Error('Evento no encontrado');
    error.statusCode = 404;
    throw error;
  }

  const upload = await uploadAlbumFile(req.file, event.owner, event._id);
  const requestedStatus = req.validated.body.status;
  const status = requestedStatus === 'approved' && hasPermission(access, 'album_review') ? 'approved' : 'pending';
  const asset = await AlbumAsset.create({
    owner: event.owner,
    event: event._id,
    uploaderName: req.validated.body.uploaderName || access.label || 'Fotografo',
    uploaderEmail: req.validated.body.uploaderEmail,
    key: upload.key,
    url: upload.url,
    size: req.file?.size,
    status,
    reviewedAt: status === 'approved' ? new Date() : undefined
  });

  access.lastUsedAt = new Date();
  await access.save();

  logEventActivity({
    eventId: event._id,
    actor: { name: access.label || 'Fotógrafo', role: access.role },
    actorType: 'staff',
    category: 'album',
    action: 'album_upload',
    description: `Foto subida por fotógrafo/staff: ${asset.uploaderName}`,
    metadata: { assetId: asset._id, status: asset.status }
  });

  res.status(201).json({ asset });
});

exports.updateSong = asyncHandler(async (req, res) => {
  const access = await getActiveAccess(req.params.token);
  if (!hasPermission(access, 'song_review')) {
    const error = new Error('Este link no permite operar DJ');
    error.statusCode = 403;
    throw error;
  }
  const update = {};
  if (req.validated.body.status) {
    update.status = req.validated.body.status;
    update.reviewedAt = new Date();
    if (req.validated.body.status === 'played') update.playedAt = new Date();
  }
  if (req.validated.body.sortOrder !== undefined) update.sortOrder = req.validated.body.sortOrder;
  if (req.validated.body.priority) {
    update.priority = req.validated.body.priority;
    update.prioritySource = 'manual';
    update.priorityReason = 'Definida manualmente';
  }
  const songRequest = await SongRequest.findOneAndUpdate(
    { _id: req.params.songRequestId, event: access.event },
    update,
    { new: true }
  ).populate('guest', 'name email group roles relationshipLabel visibilityGroup tableName');
  if (!songRequest) {
    const error = new Error('Solicitud no encontrada');
    error.statusCode = 404;
    throw error;
  }
  const event = await Event.findById(access.event).select('title externalContent');
  if (req.validated.body.status) {
    await notifyReviewStatus({
      guest: songRequest.guest,
      email: songRequest.requesterEmail,
      name: songRequest.requesterName,
      event,
      itemType: 'song',
      status: songRequest.status,
      itemTitle: [songRequest.title, songRequest.artist].filter(Boolean).join(' - '),
      settings: event?.externalContent?.moderationSettings || {}
    });
  }
  access.lastUsedAt = new Date();
  await access.save();

  logEventActivity({
    eventId: access.event,
    actor: { name: access.label || 'DJ / Staff', role: access.role },
    actorType: 'staff',
    category: 'music',
    action: songRequest.status === 'approved' ? 'song_approved' : songRequest.status === 'rejected' ? 'song_rejected' : songRequest.status === 'played' ? 'song_played' : 'song_updated',
    description: songRequest.status === 'approved' ? `Canción aprobada por DJ: ${songRequest.title}` : songRequest.status === 'rejected' ? `Canción denegada por DJ: ${songRequest.title}` : songRequest.status === 'played' ? `Canción reproducida: ${songRequest.title}` : `Canción actualizada por DJ`,
    metadata: { songRequestId: songRequest._id, title: songRequest.title, status: songRequest.status }
  });

  res.json({ songRequest: decorateSongRequest(songRequest) });
});

exports.addSong = asyncHandler(async (req, res) => {
  const access = await getActiveAccess(req.params.token);
  if (!hasPermission(access, 'song_review')) {
    const error = new Error('Este link no permite operar DJ');
    error.statusCode = 403;
    throw error;
  }
  const event = await Event.findById(access.event);
  if (!event) {
    const error = new Error('Evento no encontrado');
    error.statusCode = 404;
    throw error;
  }
  const rawUrl = req.validated.body.sourceUrl || req.validated.body.url || req.validated.body.query || '';
  const cleanTitle = (req.validated.body.title || '').trim();
  const cleanArtist = (req.validated.body.artist || '').trim();
  const ytId = getYouTubeId(rawUrl);

  let sourceProvider = /^https?:\/\//i.test(rawUrl) ? 'url' : 'manual';
  let sourceUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : '';
  let externalId = '';
  let thumbnailUrl = '';

  if (ytId) {
    sourceProvider = 'youtube';
    sourceUrl = `https://www.youtube.com/watch?v=${ytId}`;
    externalId = ytId;
    thumbnailUrl = `https://img.youtube.com/vi/${ytId}/hqdefault.jpg`;
  }

  const maxOrderDoc = await SongRequest.findOne({ event: event._id }).sort({ sortOrder: -1 }).select('sortOrder');
  const sortOrder = (maxOrderDoc?.sortOrder || 0) + 1;

  const songRequest = await SongRequest.create({
    owner: event.owner,
    event: event._id,
    requesterName: req.validated.body.requesterName || 'DJ (Cabina)',
    title: cleanTitle || (ytId ? 'Canción de YouTube' : (rawUrl || 'Canción agregada')),
    artist: cleanArtist || (ytId ? 'YouTube' : ''),
    dedication: req.validated.body.dedication || '',
    sourceProvider,
    sourceUrl,
    externalId,
    thumbnailUrl,
    sortOrder,
    ...deriveSongPriority({ requesterName: req.validated.body.requesterName || 'DJ (Cabina)' }),
    status: 'approved',
    reviewedAt: new Date()
  });

  access.lastUsedAt = new Date();
  await access.save();

  logEventActivity({
    eventId: event._id,
    actor: { name: access.label || 'DJ / Staff', role: access.role },
    actorType: 'staff',
    category: 'music',
    action: 'song_requested',
    description: `Canción agregada por DJ: ${songRequest.title}${songRequest.artist ? ' - ' + songRequest.artist : ''}`,
    metadata: { songRequestId: songRequest._id, title: songRequest.title, artist: songRequest.artist }
  });

  res.status(201).json({ songRequest });
});

// ── PORTAL DE INVITADO EN EVENTO (guest_portal) ──

const GUEST_PORTAL_SCOPE = 'event_access';

function assertGuestPortalPermission(access) {
  if (!hasPermission(access, 'guest_portal')) {
    const error = new Error('Este enlace no corresponde al portal de invitados');
    error.statusCode = 403;
    throw error;
  }
}

function normalizePhoneDigits(value) {
  return value ? String(value).replace(/\D/g, '') : '';
}

function normalizeDeviceToken(raw) {
  const clean = String(raw || '').trim().replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 120);
  return clean.length >= 8 ? clean : '';
}

function extractDeviceToken(req) {
  return normalizeDeviceToken(req.get('x-guest-device') || req.query?.deviceToken || req.body?.deviceToken);
}

function serializePortalGuest(guest) {
  if (!guest) return null;
  return {
    id: guest._id,
    name: guest.name,
    email: guest.email,
    phone: guest.phone,
    group: guest.group,
    roles: guest.roles || [],
    tags: guest.tags || [],
    relationshipLabel: guest.relationshipLabel,
    visibilityGroup: guest.visibilityGroup,
    allowedCompanions: guest.allowedCompanions,
    companions: guest.companions || [],
    status: guest.status,
    checkInCode: guest.checkInCode,
    qrCode: guest.qrCode || guest.checkInCode,
    tableName: guest.tableName,
    seatLabel: guest.seatLabel,
    checkedIn: guest.checkedIn,
    checkedInAt: guest.checkedInAt
  };
}

async function resolveOptionalPortalGuest(req, eventId) {
  const authHeader = req.get('authorization') || '';
  if (!authHeader.trim()) return null;
  const { guest } = await verifyGuestSessionForEvent(req, { _id: eventId }, GUEST_PORTAL_SCOPE);
  return guest;
}

function guestMatchesSpecificRules(guest, rsvpSettings = {}) {
  if (!guest) return false;
  const allowedGuestIds = (rsvpSettings.allowedGuestIds || []).map(String);
  if (allowedGuestIds.includes(String(guest._id))) return true;
  const allowedRoles = (rsvpSettings.allowedRoles || []).map((v) => String(v || '').toLowerCase().trim()).filter(Boolean);
  const allowedGroups = (rsvpSettings.allowedGroups || []).map((v) => String(v || '').trim()).filter(Boolean);
  const allowedEmails = (rsvpSettings.allowedEmails || []).map((v) => String(v || '').toLowerCase().trim()).filter(Boolean);
  const allowedPhones = (rsvpSettings.allowedPhones || []).map(normalizePhoneDigits).filter(Boolean);
  const email = guest.email ? String(guest.email).toLowerCase().trim() : '';
  const phone = normalizePhoneDigits(guest.phone);
  const roles = (guest.roles || []).map((v) => String(v || '').toLowerCase().trim());
  const groups = [guest.group, guest.visibilityGroup].map((v) => String(v || '').trim()).filter(Boolean);
  return (
    (email && allowedEmails.includes(email)) ||
    (phone.length >= 10 && allowedPhones.some((allowed) => allowed.length >= 10 && phone.slice(-10) === allowed.slice(-10))) ||
    roles.some((role) => allowedRoles.includes(role)) ||
    groups.some((group) => allowedGroups.includes(group))
  );
}

async function resolveGuestPortalSecurity(eventId) {
  const invitation = await Invitation.findOne({ event: eventId })
    .sort('-publishedAt -createdAt')
    .select('slug status accessMode rsvpSettings content.accessScreen content.visualDesign.accessScreen content.visualDesignDraft.accessScreen publishedContent.accessScreen publishedContent.visualDesign.accessScreen')
    .lean();

  const accessMode = invitation?.accessMode || 'open';
  const isRestricted = accessMode === 'guest_list' || accessMode === 'specific_users';
  const isPublished = invitation?.status === 'published' && invitation?.publishedContent && Object.keys(invitation.publishedContent).length > 0;
  const pub = invitation?.publishedContent || {};
  const base = invitation?.content || {};
  const rawAccessScreen = isPublished && (pub.accessScreen || pub.visualDesign?.accessScreen)
    ? {
      ...(base.visualDesign?.accessScreen || {}),
      ...(base.accessScreen || {}),
      ...(pub.visualDesign?.accessScreen || {}),
      ...(pub.accessScreen || {})
    }
    : {
      ...(pub.visualDesign?.accessScreen || {}),
      ...(pub.accessScreen || {}),
      ...(base.visualDesign?.accessScreen || {}),
      ...(base.visualDesignDraft?.accessScreen || {}),
      ...(base.accessScreen || {})
    };

  const requirePin = Boolean(rawAccessScreen.requirePin);
  const pinMode = rawAccessScreen.pinMode === 'individual' ? 'individual' : 'event';
  const eventPin = String(rawAccessScreen.eventPin || '').trim();
  const pinInputLabel = rawAccessScreen.pinInputLabel || 'NIP de acceso';
  const pinInputPlaceholder = rawAccessScreen.pinInputPlaceholder || 'Ingresa tu NIP';

  return {
    invitation,
    accessMode,
    isRestricted,
    requirePin,
    pinMode,
    eventPin,
    publicConfig: {
      accessMode,
      isRestricted,
      requirePin,
      pinMode,
      pinInputLabel,
      pinInputPlaceholder
    }
  };
}

function assertGuestAllowedForPortal(security, guest) {
  if (!security?.isRestricted) return;
  if (!guest) {
    const error = new Error('Este evento es de acceso privado. Identifícate con tu pase de invitado para continuar.');
    error.statusCode = 401;
    throw error;
  }
  if (security.accessMode === 'specific_users' && !guestMatchesSpecificRules(guest, security.invitation?.rsvpSettings)) {
    const error = new Error('Tu perfil de invitado no tiene permiso para acceder a este portal.');
    error.statusCode = 403;
    throw error;
  }
}

function buildGuestOrDeviceQuery(eventId, guest, deviceToken) {
  const clauses = [];
  if (guest?._id) clauses.push({ guest: guest._id });
  if (deviceToken) clauses.push({ deviceToken });
  if (!clauses.length) return null;
  return clauses.length === 1 ? { event: eventId, ...clauses[0] } : { event: eventId, $or: clauses };
}

exports.identifyGuest = asyncHandler(async (req, res) => {
  const access = await getActiveAccess(req.params.token);
  assertGuestPortalPermission(access);

  const security = await resolveGuestPortalSecurity(access.event);
  const rawGuestToken = String(req.validated.body.guestToken || '').trim();
  const rawIdentifier = String(req.validated.body.identifier || '').trim();
  const providedPin = String(req.validated.body.pin || '').trim();
  const deviceToken = extractDeviceToken(req);

  let guest = null;
  let matchedBySecretCode = false;

  // 0. Auto-login con token personal de invitación (?t=...) enviado desde Comunicación
  if (rawGuestToken) {
    guest = await Guest.findOne({ event: access.event, invitationToken: rawGuestToken });
    if (!guest) {
      const error = new Error('El enlace personalizado no es válido para este evento.');
      error.statusCode = 404;
      throw error;
    }
    matchedBySecretCode = true;
  } else {
    if (!rawIdentifier) {
      const error = new Error('Ingresa tu correo, teléfono o código QR del pase');
      error.statusCode = 400;
      throw error;
    }

    // 1. Búsqueda por código de pase / QR / token de invitación
    const escaped = rawIdentifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const exactRegex = new RegExp(`^${escaped}$`, 'i');
    guest = await Guest.findOne({
      event: access.event,
      $or: [
        { checkInCode: exactRegex },
        { qrCode: exactRegex },
        { invitationToken: rawIdentifier }
      ]
    });
    if (guest) {
      matchedBySecretCode = true;
    }

    // 2. Búsqueda por correo
    if (!guest && rawIdentifier.includes('@')) {
      guest = await Guest.findOne({ event: access.event, email: rawIdentifier.toLowerCase() });
    }

    // 3. Búsqueda por teléfono (últimos 10 dígitos o coincidencia exacta >= 7 dígitos)
    if (!guest) {
      const digits = normalizePhoneDigits(rawIdentifier);
      if (digits.length >= 7) {
        const candidates = await Guest.find({ event: access.event, phone: { $exists: true, $ne: '' } });
        guest = candidates.find((candidate) => {
          const stored = normalizePhoneDigits(candidate.phone);
          if (!stored) return false;
          if (digits.length >= 10 && stored.length >= 10) {
            return stored.slice(-10) === digits.slice(-10);
          }
          return stored === digits;
        }) || null;
      }
    }
  }

  if (!guest) {
    const error = new Error('No encontramos un pase con ese dato en la lista del evento. Verifica tu correo, teléfono o código QR.');
    error.statusCode = 404;
    throw error;
  }

  if (security.accessMode === 'specific_users' && !guestMatchesSpecificRules(guest, security.invitation?.rsvpSettings)) {
    const error = new Error('Este portal está reservado para un grupo específico de invitados.');
    error.statusCode = 403;
    throw error;
  }

  // Si la invitación exige NIP y no se entró por enlace personal (?t=) ni por código QR del pase
  if (security.requirePin && !matchedBySecretCode) {
    if (!providedPin) {
      const error = new Error('Ingresa tu NIP de acceso para verificar tu identidad.');
      error.statusCode = 401;
      throw error;
    }
    if (security.pinMode === 'individual') {
      const expectedPin = String(guest.accessPin || '').trim();
      if (!expectedPin || providedPin.toLowerCase() !== expectedPin.toLowerCase()) {
        const error = new Error('El NIP ingresado no coincide con tu pase personal.');
        error.statusCode = 401;
        throw error;
      }
    } else if (security.eventPin && providedPin.toLowerCase() !== security.eventPin.toLowerCase()) {
      const error = new Error('El NIP de acceso del evento es incorrecto.');
      error.statusCode = 401;
      throw error;
    }
  }

  const updates = {};
  if (!guest.checkInCode) {
    guest.checkInCode = crypto.randomBytes(5).toString('hex').toUpperCase();
    updates.checkInCode = guest.checkInCode;
  }
  if (!guest.qrCode) {
    guest.qrCode = guest.checkInCode;
    updates.qrCode = guest.qrCode;
  }
  if (Object.keys(updates).length > 0) {
    await Guest.updateOne({ _id: guest._id }, { $set: updates });
  }

  // Vincular envíos previos hechos desde este mismo dispositivo durante el evento
  if (deviceToken) {
    const unlinkedFilter = { event: access.event, deviceToken, $or: [{ guest: { $exists: false } }, { guest: null }] };
    await Promise.all([
      AlbumAsset.updateMany(unlinkedFilter, { $set: { guest: guest._id } }),
      SongRequest.updateMany(unlinkedFilter, { $set: { guest: guest._id } }),
      Dedication.updateMany(unlinkedFilter, { $set: { guest: guest._id } })
    ]);
  }

  const guestSessionToken = signGuestSession({ _id: access.event }, guest, GUEST_PORTAL_SCOPE);
  access.lastUsedAt = new Date();
  await access.save();

  res.json({
    message: `¡Hola ${guest.name}! Tu pase y actividad quedaron vinculados.`,
    guest: serializePortalGuest(guest),
    guestSessionToken
  });
});

exports.guestMe = asyncHandler(async (req, res) => {
  const access = await getActiveAccess(req.params.token);
  assertGuestPortalPermission(access);

  const [event, invitation, security, guest] = await Promise.all([
    Event.findById(access.event).select('guestPortalSettings externalPortalSettings externalContent.songRequestSettings externalContent.dedicationSettings'),
    Invitation.findOne({ event: access.event }).sort('-publishedAt -createdAt').select('status content.sectionSettings content.privateAlbumEnabled content.songRequestSettings content.dedicationSettings publishedContent.sectionSettings'),
    resolveGuestPortalSecurity(access.event),
    resolveOptionalPortalGuest(req, access.event)
  ]);
  assertGuestAllowedForPortal(security, guest);

  const portalSections = resolvePortalSections({ event, invitation, access });
  const deviceToken = extractDeviceToken(req);
  const ownerQuery = buildGuestOrDeviceQuery(access.event, guest, security.isRestricted ? '' : deviceToken);

  const [rsvp, albumUploads, songRequests, dedications, approvedAlbumAssets, publicDedications, publicSongs] = await Promise.all([
    guest ? Rsvp.findOne({ event: access.event, guest: guest._id }).sort('-updatedAt') : null,
    (ownerQuery && portalSections.album) ? AlbumAsset.find(ownerQuery).sort('-createdAt').limit(100) : [],
    (ownerQuery && portalSections.songs) ? SongRequest.find(ownerQuery).sort('-createdAt').limit(100) : [],
    (ownerQuery && portalSections.dedications) ? Dedication.find(ownerQuery).sort('-createdAt').limit(100) : [],
    portalSections.album ? AlbumAsset.find({ event: access.event, status: 'approved' }).sort('-createdAt').limit(200) : [],
    portalSections.dedications
      ? Dedication.find({ event: access.event, status: 'approved', visibility: 'public' })
        .select('publicName message type status visibility createdAt reviewedAt')
        .sort('-createdAt')
        .limit(100)
      : [],
    portalSections.songs
      ? SongRequest.find({ event: access.event, status: { $in: ['approved', 'played'] } })
        .select('title artist dedication status sourceProvider sourceUrl thumbnailUrl previewUrl playedAt createdAt sortOrder')
        .sort({ sortOrder: 1, createdAt: -1 })
        .limit(100)
      : []
  ]);

  res.json({
    guest: serializePortalGuest(guest),
    portalSections,
    rsvp,
    albumUploads,
    songRequests,
    dedications,
    approvedAlbumAssets,
    publicDedications,
    publicSongs: orderSongRequests(publicSongs)
  });
});

exports.guestUploadAlbum = asyncHandler(async (req, res) => {
  const access = await getActiveAccess(req.params.token);
  assertGuestPortalPermission(access);

  const [event, invitation, guest, security] = await Promise.all([
    Event.findById(access.event).select('_id owner title guestPortalSettings externalContent'),
    Invitation.findOne({ event: access.event }).sort('-publishedAt -createdAt').select('_id status content.sectionSettings content.privateAlbumEnabled content.moderationSettings publishedContent.sectionSettings'),
    resolveOptionalPortalGuest(req, access.event),
    resolveGuestPortalSecurity(access.event)
  ]);
  assertGuestAllowedForPortal(security, guest);
  if (!event) {
    const error = new Error('Evento no encontrado');
    error.statusCode = 404;
    throw error;
  }

  const portalSections = resolvePortalSections({ event, invitation, access });
  if (!portalSections.album) {
    const error = new Error('La sección de fotografías y álbum está desactivada en este portal');
    error.statusCode = 403;
    throw error;
  }

  const deviceToken = extractDeviceToken(req);
  const uploaderName = String(req.validated.body.uploaderName || guest?.name || 'Invitado').trim().slice(0, 120);
  const uploaderEmail = String(req.validated.body.uploaderEmail || guest?.email || '').toLowerCase().trim();

  const upload = await uploadAlbumFile(req.file, event.owner, event._id);
  const modSettings = invitation?.content?.moderationSettings || event.externalContent?.moderationSettings || {};
  const status = initialModerationStatus({
    guest,
    settings: modSettings,
    kind: 'album',
    requireApproval: true
  });

  const asset = await AlbumAsset.create({
    owner: event.owner,
    event: event._id,
    invitation: invitation?._id,
    guest: guest?._id,
    deviceToken: deviceToken || undefined,
    uploaderName: uploaderName || 'Invitado',
    uploaderEmail: uploaderEmail || undefined,
    key: upload.key,
    url: upload.url,
    size: req.file?.size,
    status,
    reviewedAt: status === 'approved' ? new Date() : undefined
  });

  access.lastUsedAt = new Date();
  await access.save();

  logEventActivity({
    eventId: event._id,
    actor: guest ? { _id: guest._id, name: guest.name, email: guest.email } : { name: asset.uploaderName, role: 'guest_portal' },
    actorType: 'guest',
    category: 'album',
    action: 'album_upload_submitted',
    description: `Foto subida al álbum desde portal por ${asset.uploaderName}`,
    metadata: { assetId: asset._id, url: asset.url, status: asset.status }
  });

  res.status(201).json({ asset });
});

exports.guestRemoveAlbum = asyncHandler(async (req, res) => {
  const access = await getActiveAccess(req.params.token);
  assertGuestPortalPermission(access);

  const [security, guest] = await Promise.all([
    resolveGuestPortalSecurity(access.event),
    resolveOptionalPortalGuest(req, access.event)
  ]);
  assertGuestAllowedForPortal(security, guest);
  const deviceToken = extractDeviceToken(req);
  const ownerQuery = buildGuestOrDeviceQuery(access.event, guest, security.isRestricted ? '' : deviceToken);
  if (!ownerQuery) {
    const error = new Error('No se pudo verificar la propiedad de la fotografía');
    error.statusCode = 403;
    throw error;
  }

  const asset = await AlbumAsset.findOne({ ...ownerQuery, _id: req.params.assetId });
  if (!asset) {
    const error = new Error('Fotografía no encontrada');
    error.statusCode = 404;
    throw error;
  }
  if (asset.status !== 'pending') {
    const error = new Error('Solo puedes retirar fotografías pendientes de revisión');
    error.statusCode = 409;
    throw error;
  }

  if (env.s3Bucket && asset.key) {
    try {
      await s3.send(new DeleteObjectCommand({ Bucket: env.s3Bucket, Key: asset.key }));
    } catch (err) {
      console.warn('Cleanup de foto pendiente falló:', err.message);
    }
  }
  await AlbumAsset.deleteOne({ _id: asset._id });
  res.json({ message: 'Fotografía retirada' });
});

exports.guestLookupSong = asyncHandler(async (req, res) => {
  const access = await getActiveAccess(req.params.token);
  assertGuestPortalPermission(access);

  const [event, invitation, security, guest] = await Promise.all([
    Event.findById(access.event).select('guestPortalSettings externalContent.songRequestSettings'),
    Invitation.findOne({ event: access.event }).sort('-publishedAt -createdAt').select('status content.sectionSettings content.songRequestSettings publishedContent.sectionSettings'),
    resolveGuestPortalSecurity(access.event),
    resolveOptionalPortalGuest(req, access.event)
  ]);
  assertGuestAllowedForPortal(security, guest);

  const portalSections = resolvePortalSections({ event, invitation, access });
  if (!portalSections.songs) {
    const error = new Error('Las peticiones de canciones están desactivadas en este portal');
    error.statusCode = 403;
    throw error;
  }

  const query = String(req.validated.body.query || '').trim();
  const video = query ? await searchYouTubeVideo(query) : null;
  res.json({ video, query });
});

exports.guestCreateSong = asyncHandler(async (req, res) => {
  const access = await getActiveAccess(req.params.token);
  assertGuestPortalPermission(access);

  const [event, invitation, guest, security] = await Promise.all([
    Event.findById(access.event),
    Invitation.findOne({ event: access.event }).sort('-publishedAt -createdAt').select('_id status content.sectionSettings content.songRequestSettings content.moderationSettings publishedContent.sectionSettings'),
    resolveOptionalPortalGuest(req, access.event),
    resolveGuestPortalSecurity(access.event)
  ]);
  assertGuestAllowedForPortal(security, guest);
  if (!event) {
    const error = new Error('Evento no encontrado');
    error.statusCode = 404;
    throw error;
  }

  const portalSections = resolvePortalSections({ event, invitation, access });
  const songSettings = invitation?.content?.songRequestSettings || event.externalContent?.songRequestSettings || {};
  if (!portalSections.songs || songSettings.enabled === false) {
    const error = new Error('Las peticiones de canciones están deshabilitadas para este evento');
    error.statusCode = 403;
    throw error;
  }

  const deviceToken = extractDeviceToken(req);
  const body = req.validated.body;
  const maxRequests = Number(songSettings.maxRequestsPerGuest) > 0 ? Number(songSettings.maxRequestsPerGuest) : 5;
  const ownerQuery = buildGuestOrDeviceQuery(event._id, guest, deviceToken);
  if (ownerQuery) {
    const count = await SongRequest.countDocuments({ ...ownerQuery, status: { $ne: 'rejected' } });
    if (count >= maxRequests) {
      const error = new Error(`Has alcanzado el límite de ${maxRequests} canciones solicitadas.`);
      error.statusCode = 400;
      throw error;
    }
  }

  const rawUrl = String(body.sourceUrl || body.url || '').trim();
  const cleanTitle = String(body.title || body.query || '').trim();
  const cleanArtist = String(body.artist || '').trim();
  const ytId = getYouTubeId(rawUrl);

  let sourceProvider = /^https?:\/\//i.test(rawUrl) ? 'url' : 'manual';
  let sourceUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : '';
  let externalId = '';
  let thumbnailUrl = String(body.thumbnailUrl || '').trim();

  if (ytId) {
    sourceProvider = 'youtube';
    sourceUrl = `https://www.youtube.com/watch?v=${ytId}`;
    externalId = ytId;
    if (!thumbnailUrl) thumbnailUrl = `https://img.youtube.com/vi/${ytId}/hqdefault.jpg`;
  } else if (/spotify\.com/i.test(rawUrl)) {
    sourceProvider = 'spotify';
  }

  const requesterName = String(guest?.name || body.requesterName || 'Invitado').trim().slice(0, 120);
  const requesterEmail = String(guest?.email || body.requesterEmail || '').toLowerCase().trim();
  const modSettings = invitation?.content?.moderationSettings || event.externalContent?.moderationSettings || {};
  const status = initialModerationStatus({
    guest,
    settings: modSettings,
    kind: 'song',
    requireApproval: songSettings.requireApproval !== false
  });

  const maxOrderDoc = await SongRequest.findOne({ event: event._id }).sort({ sortOrder: -1 }).select('sortOrder');
  const sortOrder = (maxOrderDoc?.sortOrder || 0) + 1;

  const songRequest = await SongRequest.create({
    owner: event.owner,
    event: event._id,
    invitation: invitation?._id,
    guest: guest?._id,
    deviceToken: deviceToken || undefined,
    requesterName: requesterName || 'Invitado',
    requesterEmail: requesterEmail || undefined,
    title: cleanTitle || (ytId ? 'Canción de YouTube' : 'Canción solicitada'),
    artist: cleanArtist,
    dedication: String(body.dedication || '').trim(),
    sourceProvider,
    sourceUrl: sourceUrl || undefined,
    externalId: externalId || undefined,
    thumbnailUrl: thumbnailUrl || undefined,
    sortOrder,
    ...deriveSongPriority({ guest, requesterName }),
    status,
    reviewedAt: status === 'approved' ? new Date() : undefined
  });

  access.lastUsedAt = new Date();
  await access.save();

  logEventActivity({
    eventId: event._id,
    actor: guest ? { _id: guest._id, name: guest.name, email: guest.email } : { name: songRequest.requesterName, role: 'guest_portal' },
    actorType: 'guest',
    category: 'music',
    action: 'song_requested',
    description: `Canción solicitada desde portal por ${songRequest.requesterName}: ${songRequest.title}${songRequest.artist ? ' - ' + songRequest.artist : ''}`,
    metadata: { songRequestId: songRequest._id, title: songRequest.title, artist: songRequest.artist, status: songRequest.status }
  });

  res.status(201).json({ songRequest });
});

exports.guestRemoveSong = asyncHandler(async (req, res) => {
  const access = await getActiveAccess(req.params.token);
  assertGuestPortalPermission(access);

  const [security, guest] = await Promise.all([
    resolveGuestPortalSecurity(access.event),
    resolveOptionalPortalGuest(req, access.event)
  ]);
  assertGuestAllowedForPortal(security, guest);
  const deviceToken = extractDeviceToken(req);
  const ownerQuery = buildGuestOrDeviceQuery(access.event, guest, security.isRestricted ? '' : deviceToken);
  if (!ownerQuery) {
    const error = new Error('No se pudo verificar la propiedad de la solicitud');
    error.statusCode = 403;
    throw error;
  }

  const removed = await SongRequest.findOneAndDelete({ ...ownerQuery, _id: req.params.songRequestId, status: 'pending' });
  if (!removed) {
    const error = new Error('Solo puedes cancelar canciones pendientes');
    error.statusCode = 409;
    throw error;
  }
  res.json({ message: 'Solicitud de canción cancelada' });
});

exports.guestCreateDedication = asyncHandler(async (req, res) => {
  const access = await getActiveAccess(req.params.token);
  assertGuestPortalPermission(access);

  const [event, invitation, guest, security] = await Promise.all([
    Event.findById(access.event).select('_id owner title guestPortalSettings externalContent'),
    Invitation.findOne({ event: access.event }).sort('-publishedAt -createdAt').select('_id status content.sectionSettings content.dedicationSettings content.moderationSettings publishedContent.sectionSettings'),
    resolveOptionalPortalGuest(req, access.event),
    resolveGuestPortalSecurity(access.event)
  ]);
  assertGuestAllowedForPortal(security, guest);
  if (!event) {
    const error = new Error('Evento no encontrado');
    error.statusCode = 404;
    throw error;
  }

  const portalSections = resolvePortalSections({ event, invitation, access });
  const dedSettings = invitation?.content?.dedicationSettings || event.externalContent?.dedicationSettings || {};
  if (!portalSections.dedications || dedSettings.enabled === false) {
    const error = new Error('Las dedicatorias están deshabilitadas para este evento');
    error.statusCode = 403;
    throw error;
  }

  const deviceToken = extractDeviceToken(req);
  const body = req.validated.body;
  const modSettings = invitation?.content?.moderationSettings || event.externalContent?.moderationSettings || {};
  const status = initialModerationStatus({
    guest,
    settings: modSettings,
    kind: 'dedication',
    requireApproval: dedSettings.requireApproval !== false
  });

  const dedication = await Dedication.create({
    owner: event.owner,
    event: event._id,
    invitation: invitation?._id,
    guest: guest?._id,
    deviceToken: deviceToken || undefined,
    publicName: String(body.publicName || guest?.name || 'Invitado').trim().slice(0, 120),
    email: String(guest?.email || body.email || '').toLowerCase().trim() || undefined,
    message: String(body.message || '').trim(),
    type: body.type || 'dedication',
    visibility: body.visibility || 'public',
    status,
    reviewedAt: status === 'approved' ? new Date() : undefined
  });

  access.lastUsedAt = new Date();
  await access.save();

  logEventActivity({
    eventId: event._id,
    actor: guest ? { _id: guest._id, name: guest.name, email: guest.email } : { name: dedication.publicName, role: 'guest_portal' },
    actorType: 'guest',
    category: 'dedication',
    action: 'dedication_submitted',
    description: `Dedicatoria enviada desde portal por ${dedication.publicName}`,
    metadata: { dedicationId: dedication._id, status: dedication.status, type: dedication.type }
  });

  res.status(201).json({ dedication });
});

exports.guestUpdateDedication = asyncHandler(async (req, res) => {
  const access = await getActiveAccess(req.params.token);
  assertGuestPortalPermission(access);

  const [security, guest] = await Promise.all([
    resolveGuestPortalSecurity(access.event),
    resolveOptionalPortalGuest(req, access.event)
  ]);
  assertGuestAllowedForPortal(security, guest);
  const deviceToken = extractDeviceToken(req);
  const ownerQuery = buildGuestOrDeviceQuery(access.event, guest, security.isRestricted ? '' : deviceToken);
  if (!ownerQuery) {
    const error = new Error('No se pudo verificar la propiedad de la dedicatoria');
    error.statusCode = 403;
    throw error;
  }

  const dedication = await Dedication.findOne({ ...ownerQuery, _id: req.params.dedicationId });
  if (!dedication) {
    const error = new Error('Dedicatoria no encontrada');
    error.statusCode = 404;
    throw error;
  }
  if (dedication.status !== 'pending') {
    const error = new Error('Solo puedes editar dedicatorias pendientes');
    error.statusCode = 409;
    throw error;
  }

  dedication.message = String(req.validated.body.message || '').trim();
  if (req.validated.body.publicName !== undefined) {
    dedication.publicName = String(req.validated.body.publicName || '').trim().slice(0, 120);
  }
  if (req.validated.body.visibility !== undefined) {
    dedication.visibility = req.validated.body.visibility;
  }
  await dedication.save();

  res.json({ dedication });
});

exports.guestRemoveDedication = asyncHandler(async (req, res) => {
  const access = await getActiveAccess(req.params.token);
  assertGuestPortalPermission(access);

  const [security, guest] = await Promise.all([
    resolveGuestPortalSecurity(access.event),
    resolveOptionalPortalGuest(req, access.event)
  ]);
  assertGuestAllowedForPortal(security, guest);
  const deviceToken = extractDeviceToken(req);
  const ownerQuery = buildGuestOrDeviceQuery(access.event, guest, security.isRestricted ? '' : deviceToken);
  if (!ownerQuery) {
    const error = new Error('No se pudo verificar la propiedad de la dedicatoria');
    error.statusCode = 403;
    throw error;
  }

  const removed = await Dedication.findOneAndDelete({ ...ownerQuery, _id: req.params.dedicationId, status: 'pending' });
  if (!removed) {
    const error = new Error('Solo puedes retirar dedicatorias pendientes');
    error.statusCode = 409;
    throw error;
  }
  res.json({ message: 'Dedicatoria retirada' });
});
