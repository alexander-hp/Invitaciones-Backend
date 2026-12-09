const User = require('../models/User');
const Event = require('../models/Event');
const Guest = require('../models/Guest');
const Invitation = require('../models/Invitation');
const SongRequest = require('../models/SongRequest');
const asyncHandler = require('../utils/asyncHandler');
const { requireEventAccess } = require('../utils/eventAccess');
const { assertEffectivePlanFeature } = require('../config/plans');
const { initialModerationStatus, notifyReviewStatus } = require('../utils/moderation');
const { deriveSongPriority, decorateSongRequest, orderSongRequests } = require('../utils/songQueue');
const { logEventActivity } = require('../services/eventLogService');
const { verifyGuestSessionForEvent } = require('../utils/guestSession');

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

function getSpotifyTrackId(url) {
  try {
    const parsed = new URL(url);
    if (!parsed.hostname.includes('spotify.com')) return '';
    const parts = parsed.pathname.split('/').filter(Boolean);
    const trackIndex = parts.indexOf('track');
    return trackIndex >= 0 ? parts[trackIndex + 1] || '' : '';
  } catch (_error) {
    return '';
  }
}

function normalizeSongLookup({ query, url, sourceUrl, title, artist }) {
  const raw = String(sourceUrl || url || query || '').trim();
  const cleanTitle = String(title || '').trim();
  const cleanArtist = String(artist || '').trim();
  if (!raw && (cleanTitle || cleanArtist)) {
    return { title: cleanTitle || 'Canción solicitada', artist: cleanArtist };
  }

  const youtubeId = /^https?:\/\//i.test(raw) ? getYouTubeId(raw) : '';
  if (youtubeId) {
    return {
      title: cleanTitle || 'Canción de YouTube',
      artist: cleanArtist,
      sourceProvider: 'youtube',
      sourceUrl: raw,
      externalId: youtubeId,
      thumbnailUrl: `https://img.youtube.com/vi/${youtubeId}/hqdefault.jpg`
    };
  }

  const spotifyId = /^https?:\/\//i.test(raw) ? getSpotifyTrackId(raw) : '';
  if (spotifyId) {
    return {
      title: cleanTitle || 'Canción de Spotify',
      artist: cleanArtist,
      sourceProvider: 'spotify',
      sourceUrl: raw,
      externalId: spotifyId
    };
  }

  const parts = raw.split(/\s+-\s+|\s+by\s+/i).map((part) => part.trim()).filter(Boolean);
  return {
    title: cleanTitle || parts[0] || raw || 'Canción solicitada',
    artist: cleanArtist || parts[1] || '',
    sourceProvider: /^https?:\/\//i.test(raw) ? 'url' : 'manual',
    sourceUrl: /^https?:\/\//i.test(raw) ? raw : undefined
  };
}

async function findEventWithSongAccess(eventId, user, requireFeature = false) {
  const { event, ownerPlanUser } = await requireEventAccess({
    eventId,
    user,
    permission: 'manage_songs',
    select: '_id owner title plan planExpiresAt externalContent'
  });
  if (requireFeature) {
    assertEffectivePlanFeature(ownerPlanUser, event, 'dj', 'La Cabina DJ y peticiones musicales están disponibles desde el plan Signature');
  }
  return event;
}

exports.list = asyncHandler(async (req, res) => {
  console.log(`[SongRequestController:list] Obteniendo canciones para eventId=${req.params.eventId}`);
  await findEventWithSongAccess(req.params.eventId, req.user);
  const songRequests = await SongRequest.find({ event: req.params.eventId })
    .populate('guest', 'name group roles relationshipLabel visibilityGroup tableName')
    .sort({ sortOrder: 1, createdAt: -1 });
  console.log(`[SongRequestController:list] Encontradas ${songRequests.length} peticiones de canciones`);
  res.json({ songRequests: orderSongRequests(songRequests) });
});

exports.promotionOptions = asyncHandler(async (req, res) => {
  const { event } = await requireEventAccess({
    eventId: req.params.eventId,
    user: req.user,
    permission: 'edit_event',
    select: '_id'
  });
  const invitations = await Invitation.find({ event: event._id })
    .select('_id slug status content.headline')
    .sort({ createdAt: 1 });
  res.json({ invitations });
});

exports.create = asyncHandler(async (req, res) => {
  console.log(`[SongRequestController:create] Recibiendo petición de canción para eventId=${req.params.eventId}`, req.body);
  const event = await findEventWithSongAccess(req.params.eventId, req.user, true);

  const songData = normalizeSongLookup(req.validated?.body || req.body);
  const status = req.body.status || 'approved';
  const requesterName = req.body.requesterName || req.user.name || 'Organizador';
  const requesterEmail = req.body.requesterEmail || req.user.email || '';
  const dedication = req.body.dedication || '';
  const priority = deriveSongPriority({ requesterName });

  const maxOrderDoc = await SongRequest.findOne({ event: event._id }).sort({ sortOrder: -1 }).select('sortOrder');
  const sortOrder = (maxOrderDoc?.sortOrder || 0) + 1;

  const songRequest = new SongRequest({
    owner: event.owner,
    event: event._id,
    requesterName,
    requesterEmail,
    title: songData.title,
    artist: songData.artist,
    dedication,
    sourceProvider: songData.sourceProvider || 'manual',
    sourceUrl: songData.sourceUrl,
    externalId: songData.externalId,
    thumbnailUrl: songData.thumbnailUrl,
    sortOrder,
    ...priority,
    status,
    reviewedAt: new Date()
  });

  const saved = await songRequest.save();
  console.log(`[SongRequestController:create] ¡Canción guardada con éxito! ID=${saved._id}, Titulo="${saved.title}", Estado=${saved.status}`);

  logEventActivity({
    eventId: event._id,
    actor: req.user,
    actorType: 'user',
    category: 'music',
    action: 'song_requested',
    description: `Canción solicitada: ${saved.title}${saved.artist ? ' - ' + saved.artist : ''}`,
    metadata: { songRequestId: saved._id, title: saved.title, artist: saved.artist, status: saved.status }
  });

  res.status(201).json({ songRequest: saved });
});

exports.update = asyncHandler(async (req, res) => {
  console.log(`[SongRequestController:update] Actualizando canción requestId=${req.params.songRequestId} en eventId=${req.params.eventId}`, req.body);
  const event = await findEventWithSongAccess(req.params.eventId, req.user, true);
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
    { _id: req.params.songRequestId, event: req.params.eventId },
    update,
    { new: true }
  ).populate('guest', 'name group roles relationshipLabel visibilityGroup tableName');
  if (!songRequest) {
    console.warn(`[SongRequestController:update] Solicitud no encontrada: requestId=${req.params.songRequestId}`);
    const error = new Error('Solicitud no encontrada');
    error.statusCode = 404;
    throw error;
  }
  console.log(`[SongRequestController:update] Canción actualizada ID=${songRequest._id}, Nuevo Estado=${songRequest.status}`);
  if (req.validated.body.status) {
    await notifyReviewStatus({
      guest: songRequest.guest,
      email: songRequest.requesterEmail,
      name: songRequest.requesterName,
      event,
      itemType: 'song',
      status: songRequest.status,
      itemTitle: [songRequest.title, songRequest.artist].filter(Boolean).join(' - '),
      settings: event.externalContent?.moderationSettings || {}
    });
  }

  logEventActivity({
    eventId: event._id,
    actor: req.user,
    actorType: 'user',
    category: 'music',
    action: songRequest.status === 'approved' ? 'song_approved' : songRequest.status === 'rejected' ? 'song_rejected' : songRequest.status === 'played' ? 'song_played' : 'song_updated',
    description: songRequest.status === 'approved' ? `Canción aprobada: ${songRequest.title}` : songRequest.status === 'rejected' ? `Canción denegada: ${songRequest.title}` : songRequest.status === 'played' ? `Canción reproducida: ${songRequest.title}` : `Petición de canción actualizada`,
    metadata: { songRequestId: songRequest._id, title: songRequest.title, artist: songRequest.artist, status: songRequest.status }
  });

  res.json({ songRequest: decorateSongRequest(songRequest) });
});

function mapValueToObject(value) {
  if (value instanceof Map) return Object.fromEntries(value);
  if (value?.toObject) return value.toObject({ flattenMaps: true });
  return { ...(value || {}) };
}

function playableInvitationSource(songRequest) {
  const sourceUrl = String(songRequest.sourceUrl || '').trim();
  if (!sourceUrl) {
    const error = new Error('La canción necesita un enlace de YouTube o un archivo de audio antes de usarla en la invitación');
    error.statusCode = 400;
    throw error;
  }
  if (songRequest.sourceProvider === 'spotify' || /spotify\.com/i.test(sourceUrl)) {
    const error = new Error('Spotify sirve como referencia para el DJ, pero no permite reproducir esta canción como fondo. Usa YouTube o sube un archivo de audio.');
    error.statusCode = 400;
    throw error;
  }
  if (/youtube\.com\/results/i.test(sourceUrl) || /[?&]search_query=/i.test(sourceUrl)) {
    const error = new Error('Selecciona un video concreto de YouTube antes de usar la canción en la invitación');
    error.statusCode = 400;
    throw error;
  }
  if (/youtu(?:\.be|be\.com)/i.test(sourceUrl) && !getYouTubeId(sourceUrl)) {
    const error = new Error('El enlace de YouTube no identifica un video reproducible');
    error.statusCode = 400;
    throw error;
  }
  return sourceUrl;
}

exports.promoteToInvitation = asyncHandler(async (req, res) => {
  const { event } = await requireEventAccess({
    eventId: req.params.eventId,
    user: req.user,
    permission: 'edit_event',
    select: '_id title'
  });
  const body = req.validated.body;
  const [songRequest, invitation] = await Promise.all([
    SongRequest.findOne({ _id: req.params.songRequestId, event: event._id }),
    Invitation.findOne({ _id: body.invitationId, event: event._id })
  ]);
  if (!songRequest) {
    const error = new Error('Solicitud de canción no encontrada');
    error.statusCode = 404;
    throw error;
  }
  if (!invitation) {
    const error = new Error('La invitación seleccionada no pertenece a este evento');
    error.statusCode = 404;
    throw error;
  }

  const sourceUrl = playableInvitationSource(songRequest);
  const cue = {
    startSeconds: body.startSeconds || 0,
    ...(body.endSeconds !== undefined ? { endSeconds: body.endSeconds } : {}),
    ...(body.volume !== undefined ? { volume: body.volume } : {}),
    ...(body.loop !== undefined ? { loop: body.loop } : {})
  };
  invitation.content = invitation.content || {};
  if (body.target === 'global') {
    invitation.content.musicUrl = sourceUrl;
    invitation.content.musicSettings = {
      ...(invitation.content.musicSettings?.toObject?.() || invitation.content.musicSettings || {}),
      ...cue
    };
  } else {
    invitation.content.sectionMusic = {
      ...mapValueToObject(invitation.content.sectionMusic),
      [body.target]: sourceUrl
    };
    invitation.content.sectionMusicCues = {
      ...mapValueToObject(invitation.content.sectionMusicCues),
      [body.target]: cue
    };
  }
  invitation.markModified('content');

  songRequest.status = 'approved';
  songRequest.reviewedAt = new Date();
  songRequest.promotedAt = new Date();
  songRequest.promotedBy = req.user._id;
  songRequest.promotedInvitation = invitation._id;
  songRequest.promotedTarget = body.target;

  await Promise.all([invitation.save(), songRequest.save()]);
  logEventActivity({
    eventId: event._id,
    actor: req.user,
    actorType: 'user',
    category: 'music',
    action: 'song_promoted_to_invitation',
    description: `Canción usada en la invitación: ${songRequest.title}`,
    metadata: {
      songRequestId: songRequest._id,
      invitationId: invitation._id,
      target: body.target,
      sourceProvider: songRequest.sourceProvider,
      cue
    }
  });

  res.json({
    songRequest,
    invitation: {
      id: invitation._id,
      slug: invitation.slug,
      status: invitation.status,
      musicUrl: invitation.content.musicUrl,
      sectionMusic: mapValueToObject(invitation.content.sectionMusic),
      sectionMusicCues: mapValueToObject(invitation.content.sectionMusicCues)
    }
  });
});

async function searchYouTubeVideo(query) {
  if (!query) return null;
  try {
    const res = await fetch(`https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36' }
    });
    const html = await res.text();
    const match = html.match(/var ytInitialData = ({.*?});<\/script>/s) || html.match(/ytInitialData"\s*:\s*({.*?})\s*;/s);
    if (match) {
      const data = JSON.parse(match[1]);
      const contents = data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents?.[0]?.itemSectionRenderer?.contents || [];
      for (const item of contents) {
        if (item.videoRenderer?.videoId) {
          const vId = item.videoRenderer.videoId;
          const videoTitle = item.videoRenderer.title?.runs?.[0]?.text || query;
          const channelName = item.videoRenderer.ownerText?.runs?.[0]?.text || '';
          return {
            videoId: vId,
            sourceUrl: `https://www.youtube.com/watch?v=${vId}`,
            thumbnailUrl: `https://img.youtube.com/vi/${vId}/hqdefault.jpg`,
            title: videoTitle,
            artist: channelName
          };
        }
      }
    }
  } catch (err) {
    console.error('[YouTubeSearch] Error buscando vídeo:', err);
  }
  return null;
}

exports.lookupYouTube = asyncHandler(async (req, res) => {
  await findEventWithSongAccess(req.params.eventId, req.user, true);
  const query = (req.body?.query || req.query?.query || [req.body?.artist, req.body?.title].filter(Boolean).join(' ')).trim();
  const video = await searchYouTubeVideo(query);
  res.json({ video, query });
});


exports.createPublicByInvitation = asyncHandler(async (req, res) => {
  const slug = String(req.params.slug || '').toLowerCase().trim();
  const invitation = await Invitation.findOne({ slug, status: 'published' }).select('_id event owner content');
  if (!invitation) {
    const error = new Error('Invitación no disponible');
    error.statusCode = 404;
    throw error;
  }

  const event = await Event.findById(invitation.event);
  if (!event) {
    const error = new Error('Evento no encontrado');
    error.statusCode = 404;
    throw error;
  }
  const owner = await User.findById(invitation.owner || event.owner).select('plan subscriptionPlan subscriptionStatus subscriptionCurrentPeriodEnd');
  assertEffectivePlanFeature(owner, event, 'song_requests', 'Las peticiones musicales están disponibles desde el plan Signature');

  const songSettings = invitation.content?.songRequestSettings || event.externalContent?.songRequestSettings || {};
  if (songSettings.enabled === false) {
    const error = new Error('Solicitudes de canciones deshabilitadas');
    error.statusCode = 403;
    throw error;
  }

  const guest = req.publicGuest || null;
  const body = req.validated?.body || req.body || {};

  const maxRequests = Number(songSettings.maxRequestsPerGuest) > 0 ? Number(songSettings.maxRequestsPerGuest) : 3;
  if (guest) {
    const count = await SongRequest.countDocuments({ event: event._id, invitation: invitation._id, guest: guest._id });
    if (count >= maxRequests) {
      const error = new Error(`Has alcanzado el límite máximo de ${maxRequests} canciones permitidas.`);
      error.statusCode = 400;
      throw error;
    }
  } else if (body.requesterEmail) {
    const count = await SongRequest.countDocuments({ event: event._id, requesterEmail: String(body.requesterEmail).toLowerCase().trim() });
    if (count >= maxRequests) {
      const error = new Error(`Has alcanzado el límite máximo de ${maxRequests} canciones permitidas.`);
      error.statusCode = 400;
      throw error;
    }
  }

  const songData = normalizeSongLookup(body);
  const priority = deriveSongPriority({ guest, requesterName: guest?.name || body.requesterName });
  const requireApproval = songSettings.requireApproval !== false;
  const status = initialModerationStatus({
    guest,
    settings: invitation.content?.moderationSettings || event.externalContent?.moderationSettings || {},
    kind: 'song',
    requireApproval
  });

  const maxOrderDoc = await SongRequest.findOne({ event: event._id }).sort({ sortOrder: -1 }).select('sortOrder');
  const sortOrder = (maxOrderDoc?.sortOrder || 0) + 1;

  const songRequest = new SongRequest({
    owner: event.owner,
    event: event._id,
    invitation: invitation._id,
    guest: guest?._id,
    requesterName: guest?.name || body.requesterName || 'Invitado',
    requesterEmail: guest?.email || (body.requesterEmail ? String(body.requesterEmail).toLowerCase().trim() : ''),
    title: songData.title,
    artist: songData.artist || '',
    dedication: body.dedication || '',
    sourceProvider: songData.sourceProvider || 'manual',
    sourceUrl: songData.sourceUrl || body.sourceUrl || body.url,
    externalId: songData.externalId,
    thumbnailUrl: songData.thumbnailUrl,
    sortOrder,
    ...priority,
    status,
    reviewedAt: status === 'approved' ? new Date() : undefined
  });

  const saved = await songRequest.save();

  logEventActivity({
    eventId: event._id,
    actor: guest ? { _id: guest._id, name: guest.name, email: guest.email } : undefined,
    actorType: guest ? 'guest' : 'system',
    category: 'music',
    action: 'song_requested',
    description: `Canción solicitada por ${saved.requesterName}: ${saved.title}${saved.artist ? ' - ' + saved.artist : ''}`,
    metadata: { songRequestId: saved._id, title: saved.title, artist: saved.artist, status: saved.status }
  });

  res.status(201).json({ songRequest: saved });
});

exports.listPublicByInvitation = asyncHandler(async (req, res) => {
  const slug = String(req.params.slug || '').toLowerCase().trim();
  const invitation = await Invitation.findOne({ slug, status: 'published' }).select('_id event');
  if (!invitation) {
    const error = new Error('Invitación no disponible');
    error.statusCode = 404;
    throw error;
  }
  const query = { event: invitation.event, status: 'approved' };
  const songRequests = await SongRequest.find(query).sort({ sortOrder: 1, createdAt: -1 });
  res.json({ songRequests: orderSongRequests(songRequests) });
});

exports.removeOwnPendingInvitation = asyncHandler(async (req, res) => {
  const invitation = await Invitation.findOne({ slug: req.params.slug, status: 'published' }).select('_id event slug');
  if (!invitation) {
    const error = new Error('Invitacion no disponible'); error.statusCode = 404; throw error;
  }
  const event = await Event.findById(invitation.event).select('_id');
  const { guest } = await verifyGuestSessionForEvent(req, event, invitation.slug);
  const removed = await SongRequest.findOneAndDelete({ _id: req.params.songRequestId, invitation: invitation._id, guest: guest._id, status: 'pending' });
  if (!removed) {
    const error = new Error('Solo puedes cancelar canciones pendientes'); error.statusCode = 409; throw error;
  }
  res.json({ message: 'Solicitud de cancion cancelada' });
});

exports.lookupYouTubePublic = asyncHandler(async (req, res) => {
  const query = (req.body?.query || req.query?.query || [req.body?.artist, req.body?.title].filter(Boolean).join(' ')).trim();
  const video = await searchYouTubeVideo(query);
  res.json({ video, query });
});

exports.searchYouTubeVideo = searchYouTubeVideo;
