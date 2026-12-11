const { DeleteObjectCommand, PutObjectCommand, S3Client } = require('@aws-sdk/client-s3');
const AlbumAsset = require('../models/AlbumAsset');
const Event = require('../models/Event');
const Guest = require('../models/Guest');
const Invitation = require('../models/Invitation');
const User = require('../models/User');
const env = require('../config/env');
const { assertEffectivePlanFeature, getEffectivePlanLimits } = require('../config/plans');
const asyncHandler = require('../utils/asyncHandler');
const { verifyGuestSession, verifyGuestSessionForEvent } = require('../utils/guestSession');
const { initialModerationStatus, notifyReviewStatus } = require('../utils/moderation');
const { requireEventAccess } = require('../utils/eventAccess');
const { logEventActivity } = require('../services/eventLogService');

const s3 = new S3Client({ region: env.awsRegion });
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const MAX_IMAGE_SIZE = 8 * 1024 * 1024;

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
  const key = `album/${ownerId}/${eventId}/${Date.now()}-${safeName}`;
  await s3.send(new PutObjectCommand({ Bucket: env.s3Bucket, Key: key, ContentType: file.mimetype, Body: file.buffer }));
  return { key, url: buildPublicUrl(key) };
}

exports.uploadPublic = asyncHandler(async (req, res) => {
  const invitation = await Invitation.findOne({ slug: req.params.slug, status: 'published' }).select('owner event slug content');
  if (!invitation || !invitation.content?.privateAlbumEnabled) {
    const error = new Error('Album no disponible');
    error.statusCode = 404;
    throw error;
  }
  const owner = await User.findById(invitation.owner).select('plan subscriptionPlan subscriptionStatus subscriptionCurrentPeriodEnd');
  const event = await Event.findById(invitation.event).select('_id plan planExpiresAt');
  assertEffectivePlanFeature(owner, event, 'collective_album', 'El álbum colectivo está disponible desde el plan Essential');
  const limits = getEffectivePlanLimits(owner, event);
  const currentPhotos = await AlbumAsset.countDocuments({ event: invitation.event, status: { $ne: 'rejected' } });
  if (limits.album_photos && currentPhotos >= limits.album_photos) {
    const error = new Error(`Este evento alcanzó el límite de ${limits.album_photos} fotografías del plan actual`);
    error.statusCode = 402;
    throw error;
  }

  const guest = req.publicGuest || null;
  const email = req.body.email ? String(req.body.email).toLowerCase().trim() : '';

  const upload = await uploadAlbumFile(req.file, invitation.owner, invitation.event);
  const status = initialModerationStatus({
    guest,
    settings: invitation.content?.moderationSettings || {},
    kind: 'album',
    requireApproval: true
  });
  const asset = await AlbumAsset.create({
    owner: invitation.owner,
    event: invitation.event,
    invitation: invitation._id,
    guest: guest?._id,
    uploaderName: req.body.name || guest?.name,
    uploaderEmail: guest?.email || email,
    key: upload.key,
    url: upload.url,
    size: req.file?.size,
    status,
    reviewedAt: status === 'approved' ? new Date() : undefined
  });

  logEventActivity({
    eventId: invitation.event,
    actor: guest ? { _id: guest._id, name: guest.name, email: guest.email } : undefined,
    actorType: guest ? 'guest' : 'system',
    category: 'album',
    action: 'album_upload_submitted',
    description: `Foto subida al álbum por ${asset.uploaderName || 'un invitado'}`,
    metadata: { assetId: asset._id, url: asset.url, status: asset.status }
  });

  res.status(201).json({ asset: { id: asset._id, status: asset.status } });
});

exports.removeOwnPendingInvitationAsset = asyncHandler(async (req, res) => {
  const invitation = await Invitation.findOne({ slug: req.params.slug, status: 'published' }).select('_id event slug');
  if (!invitation) {
    const error = new Error('Invitacion no disponible'); error.statusCode = 404; throw error;
  }
  const event = await Event.findById(invitation.event).select('_id');
  const { guest } = await verifyGuestSessionForEvent(req, event, invitation.slug);
  const asset = await AlbumAsset.findOne({ _id: req.params.assetId, invitation: invitation._id, guest: guest._id });
  if (!asset) {
    const error = new Error('Foto no encontrada'); error.statusCode = 404; throw error;
  }
  if (asset.status !== 'pending') {
    const error = new Error('Solo puedes retirar fotografias pendientes'); error.statusCode = 409; throw error;
  }
  if (env.s3Bucket && asset.key) {
    try { await s3.send(new DeleteObjectCommand({ Bucket: env.s3Bucket, Key: asset.key })); } catch (error) { console.warn('Pending album asset cleanup failed:', error.message); }
  }
  await AlbumAsset.deleteOne({ _id: asset._id });
  res.json({ message: 'Fotografia retirada' });
});

exports.uploadPublicEvent = asyncHandler(async (req, res) => {
  const event = await Event.findOne({
    externalPortalSlug: req.params.portalSlug,
    mode: 'external_dashboard',
    externalPortalEnabled: { $ne: false },
    'externalPortalSettings.albumEnabled': { $ne: false }
  }).select('_id owner plan planExpiresAt externalPortalSettings');
  if (!event) {
    const error = new Error('Album no disponible');
    error.statusCode = 404;
    throw error;
  }
  const owner = await User.findById(event.owner).select('plan subscriptionPlan subscriptionStatus subscriptionCurrentPeriodEnd');
  assertEffectivePlanFeature(owner, event, 'collective_album', 'El álbum colectivo está disponible desde el plan Essential');
  const limits = getEffectivePlanLimits(owner, event);
  const currentPhotos = await AlbumAsset.countDocuments({ event: event._id, status: { $ne: 'rejected' } });
  if (limits.album_photos && currentPhotos >= limits.album_photos) {
    const error = new Error(`Este evento alcanzó el límite de ${limits.album_photos} fotografías del plan actual`);
    error.statusCode = 402;
    throw error;
  }

  let guest = null;
  const email = req.body.email ? String(req.body.email).toLowerCase().trim() : '';
  if (req.get('authorization')) {
    const session = await verifyGuestSession(req, req.params.portalSlug);
    guest = session.guest;
  } else if (req.body.guest) {
    guest = await Guest.findOne({ _id: req.body.guest, event: event._id }).select('_id name email phone group roles visibilityGroup');
  } else if (email) {
    guest = await Guest.findOne({ email, event: event._id }).select('_id name email phone group roles visibilityGroup');
  }

  const upload = await uploadAlbumFile(req.file, event.owner, event._id);
  const status = initialModerationStatus({
    guest,
    settings: event.externalContent?.moderationSettings || {},
    kind: 'album',
    requireApproval: true
  });
  const asset = await AlbumAsset.create({
    owner: event.owner,
    event: event._id,
    guest: guest?._id,
    uploaderName: req.body.name || guest?.name,
    uploaderEmail: email || guest?.email,
    key: upload.key,
    url: upload.url,
    size: req.file?.size,
    status,
    reviewedAt: status === 'approved' ? new Date() : undefined
  });

  logEventActivity({
    eventId: event._id,
    actor: guest ? { _id: guest._id, name: guest.name, email: guest.email } : undefined,
    actorType: guest ? 'guest' : 'system',
    category: 'album',
    action: 'album_upload_submitted',
    description: `Foto subida al álbum por ${asset.uploaderName || 'un invitado'}`,
    metadata: { assetId: asset._id, url: asset.url, status: asset.status }
  });

  res.status(201).json({
    asset: {
      id: asset._id,
      url: asset.url,
      uploaderName: asset.uploaderName,
      status: asset.status,
      createdAt: asset.createdAt
    }
  });
});

exports.list = asyncHandler(async (req, res) => {
  const { event, ownerPlanUser } = await requireEventAccess({ eventId: req.params.eventId, user: req.user, permission: 'review_album', select: '_id plan planExpiresAt title externalContent' });
  assertEffectivePlanFeature(ownerPlanUser, event, 'collective_album', 'El álbum colectivo está disponible desde el plan Essential');
  const assets = await AlbumAsset.find({ owner: event.owner, event: event._id }).sort('-createdAt');
  res.json({ assets });
});

exports.publicApproved = asyncHandler(async (req, res) => {
  const invitation = await Invitation.findOne({ slug: req.params.slug, status: 'published' }).select('_id owner event content');
  if (!invitation || !invitation.content?.privateAlbumEnabled) {
    const error = new Error('Album no disponible');
    error.statusCode = 404;
    throw error;
  }
  const owner = await User.findById(invitation.owner).select('plan subscriptionPlan subscriptionStatus subscriptionCurrentPeriodEnd');
  const event = await Event.findById(invitation.event).select('_id plan planExpiresAt');
  assertEffectivePlanFeature(owner, event, 'collective_album', 'El álbum colectivo está disponible desde el plan Essential');
  const assets = await AlbumAsset.find({ invitation: invitation._id, status: 'approved' })
    .select('url uploaderName createdAt tags')
    .sort('-createdAt')
    .limit(100);
  res.json({ assets });
});

exports.publicEventApproved = asyncHandler(async (req, res) => {
  const event = await Event.findOne({
    externalPortalSlug: req.params.portalSlug,
    mode: 'external_dashboard',
    externalPortalEnabled: { $ne: false },
    'externalPortalSettings.albumEnabled': { $ne: false }
  }).select('_id owner plan planExpiresAt');
  if (!event) {
    const error = new Error('Album no disponible');
    error.statusCode = 404;
    throw error;
  }
  const owner = await User.findById(event.owner).select('plan subscriptionPlan subscriptionStatus subscriptionCurrentPeriodEnd');
  assertEffectivePlanFeature(owner, event, 'collective_album', 'El álbum colectivo está disponible desde el plan Essential');
  const assets = await AlbumAsset.find({ event: event._id, status: 'approved' })
    .select('url uploaderName createdAt tags')
    .sort('-createdAt')
    .limit(100);
  res.json({ assets });
});

exports.update = asyncHandler(async (req, res) => {
  const { event, ownerPlanUser } = await requireEventAccess({ eventId: req.params.eventId, user: req.user, permission: 'review_album', select: '_id plan planExpiresAt externalContent' });
  assertEffectivePlanFeature(ownerPlanUser, event, 'collective_album', 'El álbum colectivo está disponible desde el plan Essential');
  
  const updateData = {};
  if (req.validated.body.status) {
    updateData.status = req.validated.body.status;
    updateData.reviewedAt = new Date();
  }
  if (req.validated.body.tags !== undefined) {
    updateData.tags = req.validated.body.tags;
  }

  const asset = await AlbumAsset.findOneAndUpdate(
    { _id: req.params.assetId, owner: event.owner, event: event._id },
    updateData,
    { new: true }
  );
  if (!asset) {
    const error = new Error('Foto no encontrada');
    error.statusCode = 404;
    throw error;
  }
  if (req.validated.body.status) {
    await asset.populate('guest', 'name email');
    await notifyReviewStatus({
      guest: asset.guest,
      email: asset.uploaderEmail,
      name: asset.uploaderName,
      event,
      itemType: 'album',
      status: asset.status,
      itemTitle: asset.url,
      settings: event.externalContent?.moderationSettings || {}
    });
  }

  logEventActivity({
    eventId: event._id,
    actor: req.user,
    actorType: 'user',
    category: 'album',
    action: asset.status === 'approved' ? 'album_approved' : asset.status === 'rejected' ? 'album_rejected' : 'album_updated',
    description: asset.status === 'approved' ? 'Foto aprobada para el álbum' : asset.status === 'rejected' ? 'Foto denegada del álbum' : 'Foto del álbum actualizada',
    metadata: { assetId: asset._id, status: asset.status, uploaderName: asset.uploaderName }
  });

  res.json({ asset });
});
