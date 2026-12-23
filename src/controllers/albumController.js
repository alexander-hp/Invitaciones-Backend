const { createAlbumAsset, deleteAlbumAsset, getAlbumUsage } = require('../services/albumStorage');
const AlbumAsset = require('../models/AlbumAsset');
const Event = require('../models/Event');
const Invitation = require('../models/Invitation');
const User = require('../models/User');
const { assertEffectivePlanFeature } = require('../config/plans');
const asyncHandler = require('../utils/asyncHandler');
const { verifyGuestSession, verifyGuestSessionForEvent } = require('../utils/guestSession');
const { initialModerationStatus, notifyReviewStatus } = require('../utils/moderation');
const { requireEventAccess } = require('../utils/eventAccess');
const { logEventActivity } = require('../services/eventLogService');
const privateMedia = require('../services/privateMedia');



exports.uploadPublic = asyncHandler(async (req, res) => {
  const invitation = await Invitation.findOne({ slug: req.params.slug, status: 'published' }).select('owner event slug content publishedContent');
  const content = invitation?.publishedContent || invitation?.content;
  if (!invitation || !content?.privateAlbumEnabled) {
    const error = new Error('Album no disponible');
    error.statusCode = 404;
    throw error;
  }

  const guest = req.publicGuest || null;
  const email = req.body.email ? String(req.body.email).toLowerCase().trim() : '';

  const status = initialModerationStatus({
    guest,
    settings: content?.moderationSettings || {},
    kind: 'album',
    requireApproval: true
  });
  const asset = await createAlbumAsset(req.file, invitation.event, {
    owner: invitation.owner,
    event: invitation.event,
    invitation: invitation._id,
    guest: guest?._id,
    uploaderName: req.body.name || guest?.name,
    uploaderEmail: guest?.email || email,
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
  await deleteAlbumAsset(asset);
  res.json({ message: 'Fotografia retirada' });
});

exports.uploadPublicEvent = asyncHandler(async (req, res) => {
  const event = await Event.findOne({
    externalPortalSlug: req.params.portalSlug,
    mode: { $in: ['external_dashboard', 'standalone_album'] },
    externalPortalEnabled: { $ne: false },
    'externalPortalSettings.albumEnabled': { $ne: false }
  });
  if (!event) {
    const error = new Error('Album no disponible');
    error.statusCode = 404;
    throw error;
  }

  let guest = null;
  const email = req.body.email ? String(req.body.email).toLowerCase().trim() : '';
  if (req.get('authorization') || req.body.guest) {
    const session = await verifyGuestSession(req, req.params.portalSlug);
    guest = session.guest;
    if (req.body.guest && req.body.guest !== String(guest._id)) {
      const error = new Error('Sesion no pertenece a este invitado');
      error.statusCode = 403;
      throw error;
    }
  }

  const status = initialModerationStatus({
    guest,
    settings: event.externalContent?.moderationSettings || {},
    kind: 'album',
    requireApproval: true
  });
  const asset = await createAlbumAsset(req.file, event._id, {
    owner: event.owner,
    event: event._id,
    guest: guest?._id,
    uploaderName: req.body.name || guest?.name,
    uploaderEmail: email || guest?.email,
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
      url: privateMedia.albumView(asset.url, [asset]),
      uploaderName: asset.uploaderName,
      status: asset.status,
      createdAt: asset.createdAt
    }
  });
});

exports.list = asyncHandler(async (req, res) => {
  const { event } = await requireEventAccess({ eventId: req.params.eventId, user: req.user, permission: 'review_album', select: '_id plan planExpiresAt title externalContent' });
  const assets = await AlbumAsset.find({ owner: event.owner, event: event._id }).sort('-createdAt');
  res.json({ assets: privateMedia.albumView(assets, assets, privateMedia.PRIVATE_SECONDS), usage: await getAlbumUsage(event._id) });
});

exports.publicApproved = asyncHandler(async (req, res) => {
  const invitation = await Invitation.findOne({ slug: req.params.slug, status: 'published' }).select('_id owner event content publishedContent');
  const content = invitation?.publishedContent || invitation?.content;
  if (!invitation || !content?.privateAlbumEnabled) {
    const error = new Error('Album no disponible');
    error.statusCode = 404;
    throw error;
  }
  const owner = await User.findById(invitation.owner).select('plan subscriptionPlan subscriptionStatus subscriptionCurrentPeriodEnd');
  const event = await Event.findById(invitation.event);
  assertEffectivePlanFeature(owner, event, 'collective_album', 'El álbum colectivo está disponible desde el plan Essential');
  const assets = await AlbumAsset.find({ invitation: invitation._id, status: 'approved' })
    .select('url uploaderName createdAt tags')
    .sort('-createdAt')
    .limit(100);
  res.json({ assets: privateMedia.albumView(assets, assets) });
});

exports.publicEventApproved = asyncHandler(async (req, res) => {
  const event = await Event.findOne({
    externalPortalSlug: req.params.portalSlug,
    mode: { $in: ['external_dashboard', 'standalone_album'] },
    externalPortalEnabled: { $ne: false },
    'externalPortalSettings.albumEnabled': { $ne: false }
  });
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
  res.json({ assets: privateMedia.albumView(assets, assets) });
});

exports.update = asyncHandler(async (req, res) => {
  const { event } = await requireEventAccess({ eventId: req.params.eventId, user: req.user, permission: 'review_album', select: '_id plan planExpiresAt externalContent' });
  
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

  res.json({ asset: privateMedia.albumView(asset, [asset], privateMedia.PRIVATE_SECONDS) });
});

exports.remove = asyncHandler(async (req, res) => {
  const { event } = await requireEventAccess({ eventId: req.params.eventId, user: req.user, permission: 'review_album' });
  const asset = await AlbumAsset.findOne({ _id: req.params.assetId, event: event._id, owner: event.owner });
  if (!asset) return res.status(404).json({ message: 'Foto no encontrada' });
  await deleteAlbumAsset(asset);
  res.json({ message: 'Fotografia eliminada', usage: await getAlbumUsage(event._id) });
});
