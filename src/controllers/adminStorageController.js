const { DeleteObjectsCommand, ListObjectsV2Command, S3Client } = require('@aws-sdk/client-s3');
const env = require('../config/env');
const { getEffectivePlanDefinition, isSubscriptionActive, normalizePlan, eventValidityEnd, eventPublicAvailability } = require('../config/plans');
const AlbumAsset = require('../models/AlbumAsset');
const Dedication = require('../models/Dedication');
const Event = require('../models/Event');
const EventAccessToken = require('../models/EventAccessToken');
const EventLog = require('../models/EventLog');
const EventMember = require('../models/EventMember');
const EventTable = require('../models/EventTable');
const Guest = require('../models/Guest');
const Invitation = require('../models/Invitation');
const Rsvp = require('../models/Rsvp');
const RsvpActivity = require('../models/RsvpActivity');
const SongRequest = require('../models/SongRequest');
const StaffAccessToken = require('../models/StaffAccessToken');
const VisualDesignRevision = require('../models/VisualDesignRevision');
const WhatsAppMediaAsset = require('../models/WhatsAppMediaAsset');
const WhatsAppMessageLog = require('../models/WhatsAppMessageLog');
const asyncHandler = require('../utils/asyncHandler');

const s3 = env.s3Bucket ? new S3Client({ region: env.awsRegion }) : null;
const ESTIMATED_IMAGE_BYTES = 350 * 1024; // 350 KB fallback when S3 listing is unavailable
const MS_PER_DAY = 24 * 60 * 60 * 1000;

function parseStorageLimitToBytes(label) {
  const str = String(label || '').trim().toUpperCase();
  const match = str.match(/^(\d+(?:\.\d+)?)\s*(B|KB|MB|GB|TB)$/);
  if (!match) return 100 * 1024 * 1024;
  const val = Number(match[1]);
  const unit = match[2];
  const mult = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 }[unit] || 1024 ** 2;
  return Math.round(val * mult);
}

function extractS3KeyFromUrl(url) {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (!/^https?:\/\//i.test(trimmed)) {
    return trimmed.replace(/^\/+/, '') || null;
  }
  try {
    if (env.privateMediaEnabled) return require('../services/privateMedia').parseReference(trimmed)?.key || null;
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const bucket = String(env.s3Bucket || '').toLowerCase();
    const mediaHost = env.mediaPublicBaseUrl
      ? new URL(env.mediaPublicBaseUrl).hostname.toLowerCase()
      : '';
    const isBucketHost =
      (bucket && (host === `${bucket}.s3.amazonaws.com` || host === `${bucket}.s3.${String(env.awsRegion || '').toLowerCase()}.amazonaws.com`)) ||
      (mediaHost && host === mediaHost);
    if (!isBucketHost) return null;
    const key = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
    return key || null;
  } catch {
    return null;
  }
}

async function listAllS3Objects() {
  const objectMap = new Map();
  if (!s3 || !env.s3Bucket) {
    return { connected: false, totalBytes: 0, totalObjects: 0, objectMap };
  }
  try {
    let continuationToken;
    let totalBytes = 0;
    let totalObjects = 0;
    let pages = 0;
    do {
      const resp = await s3.send(new ListObjectsV2Command({
        Bucket: env.s3Bucket,
        ContinuationToken: continuationToken,
        MaxKeys: 1000
      }));
      for (const item of resp.Contents || []) {
        if (!item.Key) continue;
        const size = Number(item.Size || 0);
        objectMap.set(item.Key, { size, lastModified: item.LastModified });
        totalBytes += size;
        totalObjects += 1;
      }
      continuationToken = resp.IsTruncated ? resp.NextContinuationToken : undefined;
      pages += 1;
    } while (continuationToken && pages < 50);

    return { connected: true, totalBytes, totalObjects, objectMap };
  } catch (error) {
    console.warn('Admin storage S3 listing unavailable:', error.message);
    return { connected: false, totalBytes: 0, totalObjects: 0, objectMap };
  }
}

async function deleteS3KeysBatch(keys) {
  const uniqueKeys = Array.from(new Set((keys || []).filter(Boolean)));
  if (!uniqueKeys.length || !s3 || !env.s3Bucket) {
    return { deletedCount: 0, failedCount: 0 };
  }
  let deletedCount = 0;
  let failedCount = 0;
  for (let i = 0; i < uniqueKeys.length; i += 1000) {
    const chunk = uniqueKeys.slice(i, i + 1000);
    try {
      const resp = await s3.send(new DeleteObjectsCommand({
        Bucket: env.s3Bucket,
        Delete: {
          Objects: chunk.map((Key) => ({ Key })),
          Quiet: true
        }
      }));
      const errors = resp.Errors || [];
      failedCount += errors.length;
      deletedCount += Math.max(0, chunk.length - errors.length);
    } catch (error) {
      console.warn('S3 batch delete error:', error.message);
      failedCount += chunk.length;
    }
  }
  return { deletedCount, failedCount };
}

function collectInvitationMediaKeys(invitations, { includeDesignAssets = false } = {}) {
  const galleryKeys = new Set();
  const extraKeys = new Set();

  for (const inv of invitations || []) {
    const content = inv?.content || {};
    const gallery = Array.isArray(content.gallery) ? content.gallery : [];
    for (const item of gallery) {
      const url = typeof item === 'string' ? item : item?.url;
      const key = extractS3KeyFromUrl(url);
      if (key) galleryKeys.add(key);
    }

    if (includeDesignAssets) {
      const coverKey = extractS3KeyFromUrl(content.coverImageUrl);
      if (coverKey) extraKeys.add(coverKey);
      const musicKey = extractS3KeyFromUrl(content.musicUrl);
      if (musicKey) extraKeys.add(musicKey);

      for (const designObj of [content.visualDesign, content.visualDesignDraft, content.passDesign, content.passDesignDraft]) {
        for (const asset of designObj?.assets || []) {
          const k = extractS3KeyFromUrl(asset?.url);
          if (k) extraKeys.add(k);
        }
      }
    }
  }

  return { galleryKeys, extraKeys };
}

function collectEventExternalMediaKeys(event, { includeAll = false } = {}) {
  const galleryKeys = new Set();
  const extraKeys = new Set();
  const ext = event?.externalContent || {};

  for (const arr of [ext.gallery, ext.carousel, ext.spectacularImages]) {
    if (!Array.isArray(arr)) continue;
    for (const url of arr) {
      const key = extractS3KeyFromUrl(url);
      if (key) galleryKeys.add(key);
    }
  }

  if (includeAll) {
    for (const url of [ext.coverImageUrl, ext.heroImageUrl, ext.musicUrl]) {
      const key = extractS3KeyFromUrl(url);
      if (key) extraKeys.add(key);
    }
  }

  return { galleryKeys, extraKeys };
}

function computeEventValidity(event, owner, effectivePlan) {
  const now = Date.now();
  const subActive = isSubscriptionActive(owner);
  let expiresAt = null;
  let billingSource = 'free_trial';

  if (subActive && event.plannerCovered && event.mode === 'invitation' &&
      new Date(owner.subscriptionCurrentPeriodEnd) > eventValidityEnd(event)) {
    expiresAt = new Date(owner.subscriptionCurrentPeriodEnd);
    billingSource = 'planner_subscription';
  } else if (eventValidityEnd(event)) {
    expiresAt = eventValidityEnd(event);
    billingSource = event.plan && event.plan !== 'free' ? 'event_plan' : 'free_trial';
  } else {
    // Plan Free o evento sin fecha explícita: vigencia comercial según duración del plan (Free = 30 días)
    const baseDate = new Date(event.planActivatedAt || event.createdAt || now);
    const days = effectivePlan?.durationMonths
      ? effectivePlan.durationMonths * 30
      : (effectivePlan?.durationDays || 30);
    expiresAt = new Date(baseDate.getTime() + days * MS_PER_DAY);
    billingSource = effectivePlan?.key === 'free' ? 'free_trial' : 'event_plan';
  }

  const diffMs = expiresAt.getTime() - now;
  const daysRemaining = Math.ceil(diffMs / MS_PER_DAY);
  let validityStatus = 'active';
  if (daysRemaining <= 0 || eventPublicAvailability(owner, event) !== 'active') {
    validityStatus = 'expired';
  } else if (daysRemaining <= 15) {
    validityStatus = 'expiring_soon';
  }

  return {
    expiresAt,
    daysRemaining,
    validityStatus,
    billingSource
  };
}

exports.getStorageOverview = asyncHandler(async (req, res) => {
  const statusFilter = String(req.query.status || 'all').toLowerCase();
  const search = String(req.query.search || '').trim().toLowerCase();

  const [
    events,
    albumAssets,
    whatsappAssets,
    invitations,
    guestCounts,
    s3Info
  ] = await Promise.all([
    Event.find({})
      .populate('owner', 'name email plan subscriptionPlan subscriptionStatus subscriptionCurrentPeriodEnd')
      .select('owner title type date status mode plan planActivatedAt planExpiresAt createdAt updatedAt externalContent.gallery externalContent.carousel externalContent.spectacularImages externalContent.coverImageUrl externalContent.heroImageUrl externalContent.musicUrl')
      .lean(),
    AlbumAsset.find({}).select('event key url size createdAt').lean(),
    WhatsAppMediaAsset.find({}).select('event key url size active').lean(),
    Invitation.find({}).select('event slug status content.gallery content.coverImageUrl content.musicUrl content.visualDesign.assets content.passDesign.assets').lean(),
    Guest.aggregate([{ $group: { _id: '$event', count: { $sum: 1 } } }]),
    listAllS3Objects()
  ]);

  const albumByEvent = new Map();
  for (const a of albumAssets) {
    const id = String(a.event);
    if (!albumByEvent.has(id)) albumByEvent.set(id, []);
    albumByEvent.get(id).push(a);
  }

  const waByEvent = new Map();
  for (const w of whatsappAssets) {
    const id = String(w.event);
    if (!waByEvent.has(id)) waByEvent.set(id, []);
    waByEvent.get(id).push(w);
  }

  const invByEvent = new Map();
  for (const inv of invitations) {
    const id = String(inv.event);
    if (!invByEvent.has(id)) invByEvent.set(id, []);
    invByEvent.get(id).push(inv);
  }

  const guestsByEvent = new Map();
  for (const g of guestCounts) {
    guestsByEvent.set(String(g._id), g.count || 0);
  }

  const summary = {
    totalEvents: events.length,
    expiredEvents: 0,
    expiringSoonEvents: 0,
    activeEvents: 0,
    totalAlbumPhotos: 0,
    totalGalleryPhotos: 0,
    totalWhatsappMedia: 0,
    totalStorageBytes: 0,
    expiredStorageBytes: 0,
    s3BucketBytes: s3Info.totalBytes,
    s3TotalObjects: s3Info.totalObjects,
    s3Connected: s3Info.connected,
    s3BucketName: env.s3Bucket || ''
  };

  const rows = [];

  for (const ev of events) {
    const evId = String(ev._id);
    const owner = ev.owner && typeof ev.owner === 'object' ? ev.owner : null;
    const effectivePlan = getEffectivePlanDefinition(owner, ev);
    const validity = computeEventValidity(ev, owner, effectivePlan);

    const evAlbums = albumByEvent.get(evId) || [];
    const evWa = waByEvent.get(evId) || [];
    const evInvs = invByEvent.get(evId) || [];
    const guestsCount = guestsByEvent.get(evId) || 0;

    let albumBytes = 0;
    let galleryBytes = 0;
    let whatsappBytes = 0;
    let isEstimated = false;

    const countedKeys = new Set();

    for (const a of evAlbums) {
      const s3Obj = a.key ? s3Info.objectMap.get(a.key) : null;
      if (s3Obj) {
        albumBytes += s3Obj.size;
        countedKeys.add(a.key);
      } else if (typeof a.size === 'number' && a.size > 0) {
        albumBytes += a.size;
      } else {
        albumBytes += ESTIMATED_IMAGE_BYTES;
        isEstimated = true;
      }
    }

    for (const w of evWa) {
      const s3Obj = w.key ? s3Info.objectMap.get(w.key) : null;
      if (s3Obj) {
        whatsappBytes += s3Obj.size;
        countedKeys.add(w.key);
      } else if (typeof w.size === 'number' && w.size > 0) {
        whatsappBytes += w.size;
      }
    }

    const { galleryKeys: invGalleryKeys, extraKeys: invExtraKeys } = collectInvitationMediaKeys(evInvs, { includeDesignAssets: true });
    const { galleryKeys: extGalleryKeys, extraKeys: extExtraKeys } = collectEventExternalMediaKeys(ev, { includeAll: true });

    let galleryCount = 0;
    for (const inv of evInvs) {
      if (Array.isArray(inv?.content?.gallery)) galleryCount += inv.content.gallery.length;
    }
    if (Array.isArray(ev?.externalContent?.gallery)) galleryCount += ev.externalContent.gallery.length;

    const allGalleryAndExtraKeys = new Set([...invGalleryKeys, ...invExtraKeys, ...extGalleryKeys, ...extExtraKeys]);
    for (const k of allGalleryAndExtraKeys) {
      if (countedKeys.has(k)) continue;
      const s3Obj = s3Info.objectMap.get(k);
      if (s3Obj) {
        galleryBytes += s3Obj.size;
        countedKeys.add(k);
      } else if (!s3Info.connected) {
        galleryBytes += ESTIMATED_IMAGE_BYTES;
        isEstimated = true;
      }
    }

    const totalBytes = albumBytes + galleryBytes + whatsappBytes;
    const albumStorageLimitLabel = String(effectivePlan?.limits?.album_storage || '100 MB');
    const albumStorageLimitBytes = parseStorageLimitToBytes(albumStorageLimitLabel);

    summary.totalAlbumPhotos += evAlbums.length;
    summary.totalGalleryPhotos += galleryCount;
    summary.totalWhatsappMedia += evWa.length;
    summary.totalStorageBytes += totalBytes;

    if (validity.validityStatus === 'expired') {
      summary.expiredEvents += 1;
      summary.expiredStorageBytes += totalBytes;
    } else if (validity.validityStatus === 'expiring_soon') {
      summary.expiringSoonEvents += 1;
    } else {
      summary.activeEvents += 1;
    }

    const row = {
      _id: evId,
      title: ev.title,
      type: ev.type,
      date: ev.date,
      createdAt: ev.createdAt,
      status: ev.status,
      mode: ev.mode,
      owner: owner
        ? { _id: String(owner._id), name: owner.name, email: owner.email }
        : { _id: '', name: 'Sin propietario', email: '' },
      eventPlanKey: normalizePlan(ev.plan),
      effectivePlanKey: effectivePlan.key,
      effectivePlanName: effectivePlan.name,
      expiresAt: validity.expiresAt,
      daysRemaining: validity.daysRemaining,
      validityStatus: validity.validityStatus,
      billingSource: validity.billingSource,
      albumCount: evAlbums.length,
      galleryCount,
      whatsappMediaCount: evWa.length,
      invitationsCount: evInvs.length,
      guestsCount,
      albumBytes,
      galleryBytes,
      whatsappBytes,
      totalBytes,
      albumStorageLimitLabel,
      albumStorageLimitBytes,
      isEstimated
    };

    if (statusFilter !== 'all' && row.validityStatus !== statusFilter) {
      continue;
    }
    if (search) {
      const hay = `${row.title} ${row.owner.name} ${row.owner.email} ${row.effectivePlanName}`.toLowerCase();
      if (!hay.includes(search)) continue;
    }

    rows.push(row);
  }

  // Orden por defecto: vencidos primero (más antiguos primero), luego por vencer, luego mayor peso
  const statusWeight = { expired: 0, expiring_soon: 1, active: 2 };
  rows.sort((a, b) => {
    const sw = statusWeight[a.validityStatus] - statusWeight[b.validityStatus];
    if (sw !== 0) return sw;
    if (a.daysRemaining !== b.daysRemaining) return a.daysRemaining - b.daysRemaining;
    return b.totalBytes - a.totalBytes;
  });

  res.json({ summary, events: rows });
});

exports.purgeEventMedia = asyncHandler(async (req, res) => {
  const { eventId } = req.params;
  const event = await Event.findById(eventId);
  if (!event) {
    const error = new Error('Evento no encontrado');
    error.statusCode = 404;
    throw error;
  }

  const [albumAssets, whatsappAssets, invitations, s3Info] = await Promise.all([
    AlbumAsset.find({ event: event._id }).select('_id key size').lean(),
    WhatsAppMediaAsset.find({ event: event._id }).select('_id key size').lean(),
    Invitation.find({ event: event._id }),
    listAllS3Objects()
  ]);

  const { galleryKeys: invGalleryKeys } = collectInvitationMediaKeys(invitations, { includeDesignAssets: false });
  const { galleryKeys: extGalleryKeys } = collectEventExternalMediaKeys(event, { includeAll: false });

  const keysToDelete = [
    ...albumAssets.map((a) => a.key).filter(Boolean),
    ...whatsappAssets.map((w) => w.key).filter(Boolean),
    ...Array.from(invGalleryKeys),
    ...Array.from(extGalleryKeys)
  ];

  let freedBytes = 0;
  for (const k of new Set(keysToDelete)) {
    const s3Obj = s3Info.objectMap.get(k);
    if (s3Obj) freedBytes += s3Obj.size;
  }
  if (!s3Info.connected) {
    freedBytes =
      albumAssets.reduce((acc, a) => acc + (a.size || ESTIMATED_IMAGE_BYTES), 0) +
      whatsappAssets.reduce((acc, w) => acc + (w.size || 0), 0);
  }

  const s3Result = await deleteS3KeysBatch(keysToDelete);

  let clearedGalleryItems = 0;
  for (const inv of invitations) {
    if (Array.isArray(inv.content?.gallery) && inv.content.gallery.length > 0) {
      clearedGalleryItems += inv.content.gallery.length;
      inv.content.gallery = [];
      inv.markModified('content');
      await inv.save();
    }
  }

  if (event.externalContent) {
    let touched = false;
    for (const field of ['gallery', 'carousel', 'spectacularImages']) {
      if (Array.isArray(event.externalContent[field]) && event.externalContent[field].length > 0) {
        clearedGalleryItems += event.externalContent[field].length;
        event.externalContent[field] = [];
        touched = true;
      }
    }
    if (touched) {
      event.markModified('externalContent');
      await event.save();
    }
  }

  const [delAlbum, delWa] = await Promise.all([
    AlbumAsset.deleteMany({ event: event._id }),
    WhatsAppMediaAsset.deleteMany({ event: event._id })
  ]);

  res.json({
    eventId: String(event._id),
    eventTitle: event.title,
    deletedAlbumAssets: delAlbum.deletedCount || 0,
    deletedWhatsappAssets: delWa.deletedCount || 0,
    clearedGalleryItems,
    deletedS3Objects: s3Result.deletedCount,
    failedS3Objects: s3Result.failedCount,
    freedBytes,
    message: `Galería y álbum de "${event.title}" eliminados correctamente.`
  });
});

exports.deleteEventCompletely = asyncHandler(async (req, res) => {
  const { eventId } = req.params;
  const event = await Event.findById(eventId);
  if (!event) {
    const error = new Error('Evento no encontrado');
    error.statusCode = 404;
    throw error;
  }

  const [albumAssets, whatsappAssets, invitations, s3Info] = await Promise.all([
    AlbumAsset.find({ event: event._id }).select('_id key size').lean(),
    WhatsAppMediaAsset.find({ event: event._id }).select('_id key size').lean(),
    Invitation.find({ event: event._id }).lean(),
    listAllS3Objects()
  ]);

  const { galleryKeys: invGalleryKeys, extraKeys: invExtraKeys } = collectInvitationMediaKeys(invitations, { includeDesignAssets: true });
  const { galleryKeys: extGalleryKeys, extraKeys: extExtraKeys } = collectEventExternalMediaKeys(event, { includeAll: true });

  const keysToDelete = [
    ...albumAssets.map((a) => a.key).filter(Boolean),
    ...whatsappAssets.map((w) => w.key).filter(Boolean),
    ...Array.from(invGalleryKeys),
    ...Array.from(invExtraKeys),
    ...Array.from(extGalleryKeys),
    ...Array.from(extExtraKeys)
  ];

  let freedBytes = 0;
  for (const k of new Set(keysToDelete)) {
    const s3Obj = s3Info.objectMap.get(k);
    if (s3Obj) freedBytes += s3Obj.size;
  }

  const s3Result = await deleteS3KeysBatch(keysToDelete);
  const invitationIds = invitations.map((i) => i._id);

  await Promise.all([
    AlbumAsset.deleteMany({ event: event._id }),
    WhatsAppMediaAsset.deleteMany({ event: event._id }),
    WhatsAppMessageLog.deleteMany({ event: event._id }),
    Guest.deleteMany({ event: event._id }),
    Rsvp.deleteMany({ event: event._id }),
    RsvpActivity.deleteMany({ event: event._id }),
    EventTable.deleteMany({ event: event._id }),
    Dedication.deleteMany({ event: event._id }),
    SongRequest.deleteMany({ event: event._id }),
    EventLog.deleteMany({ event: event._id }),
    EventMember.deleteMany({ event: event._id }),
    EventAccessToken.deleteMany({ event: event._id }),
    StaffAccessToken.deleteMany({ event: event._id }),
    invitationIds.length ? VisualDesignRevision.deleteMany({ invitation: { $in: invitationIds } }) : Promise.resolve(),
    Invitation.deleteMany({ event: event._id }),
    Event.deleteOne({ _id: event._id })
  ]);

  res.json({
    deletedEventId: String(event._id),
    deletedEventTitle: event.title,
    deletedS3Objects: s3Result.deletedCount,
    failedS3Objects: s3Result.failedCount,
    freedBytes,
    message: `Evento "${event.title}" y todos sus archivos fueron eliminados permanentemente.`
  });
});

exports.extendEventValidity = asyncHandler(async (req, res) => {
  const { eventId } = req.params;
  const days = Number(req.validated.body.days);
  const event = await Event.findById(eventId);
  if (!event) {
    const error = new Error('Evento no encontrado');
    error.statusCode = 404;
    throw error;
  }

  const now = new Date();
  const base = event.planExpiresAt && new Date(event.planExpiresAt) > now
    ? new Date(event.planExpiresAt)
    : now;
  const nextExpiry = new Date(base.getTime() + days * MS_PER_DAY);
  event.planExpiresAt = nextExpiry;
  await event.save();

  res.json({
    eventId: String(event._id),
    planExpiresAt: nextExpiry,
    message: `Vigencia de "${event.title}" extendida +${days} días.`
  });
});
