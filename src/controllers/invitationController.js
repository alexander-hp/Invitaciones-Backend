const CustomTemplateSubmission = require('../models/CustomTemplateSubmission');
const crypto = require('crypto');
const slugify = require('slugify');
const Invitation = require('../models/Invitation');
const Event = require('../models/Event');
const Guest = require('../models/Guest');
const AccessRequest = require('../models/InvitationAccessRequest');
const Template = require('../models/Template');
const AlbumAsset = require('../models/AlbumAsset');
const Dedication = require('../models/Dedication');
const Rsvp = require('../models/Rsvp');
const SongRequest = require('../models/SongRequest');
const { getEffectivePlanLimits } = require('../config/plans');
const asyncHandler = require('../utils/asyncHandler');
const env = require('../config/env');
const emailService = require('../services/emailService');
const whatsappService = require('../services/whatsappService');
const { logEventActivity } = require('../services/eventLogService');
const { requireEventAccess } = require('../utils/eventAccess');
const VisualDesignRevision = require('../models/VisualDesignRevision');
const { recordPublishedTemplateUsage } = require('./visualDesignTemplateController');
const { signGuestSession, verifyGuestSessionForEvent } = require('../utils/guestSession');
const { withInvitationRsvpWrite, assertInvitationCapacity } = require('../services/rsvpCapacity');
const privateMedia = require('../services/privateMedia');

async function buildUniqueSlug(source) {
  const base = slugify(source || 'invitacion', { lower: true, strict: true });
  let slug = base;
  let counter = 1;
  while (await Invitation.exists({ slug })) {
    counter += 1;
    slug = `${base}-${counter}`;
  }
  return slug;
}

function publicEvent(event) {
  if (!event || typeof event === 'string') return event;
  return {
    id: event._id,
    type: event.type,
    title: event.title,
    hosts: event.hosts,
    date: event.date,
    time: event.time,
    venue: event.venue,
    agenda: event.agenda
  };
}

function getDefaultItineraryTitle(eventType) {
  switch (eventType) {
    case 'boda': return 'Ceremonia / Recepción';
    case 'xv': return 'Recepción de XV Años';
    case 'graduacion': return 'Recepción de Graduación';
    case 'bautizo': return 'Ceremonia / Recepción';
    case 'cumpleanos': return 'Festejo y Recepción';
    default: return 'Recepción';
  }
}

function publicTemplate(template) {
  if (!template || typeof template === 'string') return template;
  return {
    id: template._id,
    name: template.name,
    eventType: template.eventType,
    tier: template.tier,
    previewImageUrl: template.previewImageUrl,
    config: template.config
  };
}

function plainInvitationContent(value) {
  if (!value) return {};
  const plain = value?.toObject ? value.toObject({ flattenMaps: true }) : value;
  return JSON.parse(JSON.stringify(plain, (_key, val) => (
    val instanceof Map ? Object.fromEntries(val.entries()) : val
  )));
}

function publicPlanFeatures(limits) {
  return { qrCheckIn: Boolean(limits.qr_checkin), vipPasses: Boolean(limits.vip_passes) };
}

function publicInvitation(invitation, { allowWhiteLabel = false, useDraft = false, visualPreview = false, planFeatures } = {}) {
  const sourceContent = !useDraft && invitation.status === 'published' && invitation.publishedContent
    ? invitation.publishedContent
    : invitation.content;
  const content = plainInvitationContent(sourceContent);
  if (useDraft) require('../services/textDrafts').withTexts(content, invitation.textDrafts, true);
  else if (!invitation.publishedContent) delete content.textLayer;
  if (useDraft && content.visualDesignDraft?.sections?.length && (visualPreview || !content.template || content.template === 'visual-builder')) {
    content.visualDesign = { ...content.visualDesignDraft, active: true };
    content.template = 'visual-builder';
  }
  if (useDraft && visualPreview) {
    if (!content.visualDesign?.sections?.length) {
      throw Object.assign(new Error('Guarda un diseño visual antes de abrir su vista previa.'), { statusCode: 409 });
    }
    content.template = 'visual-builder';
    content.visualDesign = { ...content.visualDesign, active: true };
    delete content.customHtml;
    delete content.textLayer;
    delete content.sourceTemplateKey;
  }
  delete content.visualDesignDraft;
  delete content.privateAlbum;
  content.hideBranding = allowWhiteLabel && Boolean(content.hideBranding);
  content.storyTitle = content.storyTitle || content.subheadline || '';
  content.storyBody = content.storyBody || content.message || '';
  content.subheadline = content.subheadline || content.storyTitle || '';
  content.message = content.message || content.storyBody || '';
  if (content.sectionMusic && content.sectionMusic instanceof Map) {
    content.sectionMusic = Object.fromEntries(content.sectionMusic);
  } else {
    content.sectionMusic = content.sectionMusic || {};
  }
  if (content.sectionMusicCues && content.sectionMusicCues instanceof Map) {
    content.sectionMusicCues = Object.fromEntries(content.sectionMusicCues);
  } else {
    content.sectionMusicCues = content.sectionMusicCues || {};
  }
  content.musicSettings = {
    playbackMode: 'first_interaction', sectionChangeMode: 'automatic', loop: true,
    volume: 0.7, startSeconds: 0, ...(content.musicSettings || {})
  };
  const storedGalleryItems = Array.isArray(content.galleryItems) ? content.galleryItems : [];
  const galleryUrls = (Array.isArray(content.gallery) && content.gallery.length
    ? content.gallery
    : storedGalleryItems.map((item) => item?.url))
    .filter(Boolean);
  content.galleryItems = galleryUrls.map((url, index) => {
    const saved = storedGalleryItems.find((item) => item?.url === url) || {};
    return {
      id: saved.id || `gallery-${index + 1}`,
      url,
      featured: Boolean(saved.featured),
      title: saved.title || '',
      description: saved.description || '',
      dedication: saved.dedication || '',
      alt: saved.alt || saved.title || 'Fotografía del evento',
      fit: saved.fit || 'cover',
      focalX: Number.isFinite(saved.focalX) ? saved.focalX : 50,
      focalY: Number.isFinite(saved.focalY) ? saved.focalY : 50
    };
  });
  content.gallery = galleryUrls;
  content.gallerySettings = {
    displayMode: 'grid', showCaptions: true, autoplay: false, intervalSeconds: 5,
    ...(content.gallerySettings || {})
  };
  content.locations = (content.locations || []).sort((a, b) => Number(a.priority || 0) - Number(b.priority || 0));
  content.lodging = (content.lodging || [])
    .sort((a, b) => Number(a.priority || 0) - Number(b.priority || 0))
    .map((item) => ({ ...item, services: (item.services || []).filter(Boolean) }));
  content.giftRegistry = (content.giftRegistry || []).sort((a, b) => Number(a.priority || 0) - Number(b.priority || 0));
  content.giftSettings = content.giftSettings || { enabled: true, showRegistry: true, showEnvelope: true };
  content.dedicationSettings = content.dedicationSettings || { enabled: true, requireApproval: true };
  const eventSongSettings = (invitation.event && typeof invitation.event === 'object') ? invitation.event.externalContent?.songRequestSettings : undefined;
  content.songRequestSettings = eventSongSettings || content.songRequestSettings || { enabled: true, maxRequestsPerGuest: 3, allowDedications: true, requireApproval: true };
  return {
    id: invitation._id,
    slug: invitation.slug,
    status: invitation.status,
    accessMode: invitation.accessMode,
    rsvpSettings: invitation.rsvpSettings,
    content,
    publishedAt: invitation.publishedAt,
    planFeatures,
    event: publicEvent(invitation.event),
    template: publicTemplate(invitation.template)
  };
}

function buildAccessGateData(invitation) {
  const publishedContent = plainInvitationContent(invitation.publishedContent || {});
  const baseContent = plainInvitationContent(invitation.content || {});
  const isPublished = invitation.status === 'published' && Object.keys(publishedContent).length > 0;
  const content = isPublished ? publishedContent : (Object.keys(publishedContent).length ? publishedContent : baseContent);
  const visualDesign = (isPublished ? publishedContent.visualDesign : null) || baseContent.visualDesign || baseContent.visualDesignDraft || publishedContent.visualDesign || {};
  const rawAccessScreen = env.privateMediaEnabled
    ? { ...(publishedContent.visualDesign?.accessScreen || {}), ...(publishedContent.accessScreen || {}) }
    : isPublished && (publishedContent.accessScreen || publishedContent.visualDesign?.accessScreen)
    ? {
      ...(baseContent.visualDesign?.accessScreen || {}),
      ...(baseContent.accessScreen || {}),
      ...(publishedContent.visualDesign?.accessScreen || {}),
      ...(publishedContent.accessScreen || {})
    }
    : {
      ...(publishedContent.visualDesign?.accessScreen || {}),
      ...(publishedContent.accessScreen || {}),
      ...(baseContent.visualDesign?.accessScreen || {}),
      ...(baseContent.visualDesignDraft?.accessScreen || {}),
      ...(baseContent.accessScreen || {})
    };
  let safeAccessScreen = null;
  if (Object.keys(rawAccessScreen).length > 0) {
    const { eventPin, ...rest } = rawAccessScreen;
    safeAccessScreen = {
      ...rest,
      responsiveMode: visualDesign.responsiveMode || 'shared',
      requirePin: Boolean(rawAccessScreen.requirePin),
      pinMode: rawAccessScreen.pinMode || 'event',
      pinInputLabel: rawAccessScreen.pinInputLabel || 'NIP de acceso',
      pinInputPlaceholder: rawAccessScreen.pinInputPlaceholder || 'Ingresa tu NIP',
      allowSelfRegistration: Boolean(rawAccessScreen.allowSelfRegistration),
      selfRegTitle: rawAccessScreen.selfRegTitle || 'Solicitar Invitación',
      selfRegSubtitle: rawAccessScreen.selfRegSubtitle || 'Ingresa tus datos para solicitar acceso a la lista oficial.',
      selfRegButtonText: rawAccessScreen.selfRegButtonText || 'ENVIAR SOLICITUD',
      selfRegSuccessMessage: rawAccessScreen.selfRegSuccessMessage || '',
      selfRegGroup: rawAccessScreen.selfRegGroup || 'Solicitudes de Acceso',
      selfRegRequireApproval: rawAccessScreen.selfRegRequireApproval !== false,
      selfRegMaxGuests: Number(rawAccessScreen.selfRegMaxGuests || 0)
    };
  }
  const effectiveTemplate = (safeAccessScreen?.templateKey && safeAccessScreen.templateKey !== 'visual-builder' ? safeAccessScreen.templateKey : null)
    || (content.sourceTemplateKey && content.sourceTemplateKey !== 'visual-builder' ? content.sourceTemplateKey : null)
    || (content.template && content.template !== 'visual-builder' ? content.template : null)
    || (invitation.template && invitation.template !== 'visual-builder' ? invitation.template : null)
    || 'envelope-cards';

  const gate = {
    slug: invitation.slug,
    eventTitle: invitation.event?.title || content.headline || 'Acceso al Evento',
    accessMode: invitation.accessMode,
    accessScreen: safeAccessScreen,
    responsiveMode: visualDesign.responsiveMode || 'shared',
    theme: visualDesign.theme || null,
    palette: content.palette || null,
    coverImageUrl: content.coverImageUrl || null,
    template: effectiveTemplate
  };
  // Only the deliberately published gate artwork is readable before guest identification.
  if (env.privateMediaEnabled) {
    const published = invitation.publishedContent;
    const owner = invitation.owner?._id || invitation.owner;
    const allowed = published ? privateMedia.referencedKeys({ cover: published.coverImageUrl, access: published.accessScreen, visualAccess: published.visualDesign?.accessScreen }, owner) : [];
    return privateMedia.signTree(gate, { keys: allowed });
  }
  return gate;
}

function publicGuest(guest) {
  return {
    id: guest._id,
    name: guest.name,
    email: guest.email,
    phone: guest.phone,
    phoneCountryCode: guest.phoneCountryCode,
    phoneNationalNumber: guest.phoneNationalNumber,
    group: guest.group,
    roles: guest.roles || [],
    tags: guest.tags || [],
    relationshipLabel: guest.relationshipLabel,
    visibilityGroup: guest.visibilityGroup,
    allowedCompanions: guest.allowedCompanions,
    status: guest.status,
    checkInCode: guest.checkInCode,
    qrCode: guest.qrCode,
    tableName: guest.tableName,
    seatLabel: guest.seatLabel,
    companions: guest.companions || []
  };
}

function guestMenuAnswer(rsvp, key) {
  // The RSVP writer appends menu choices after user-defined answers.
  const value = rsvp[key] ?? rsvp.customAnswers?.findLast(answer => answer.key === key)?.value;
  return typeof value === 'string' ? value : '';
}

function publicGuestActivity({ guest, rsvp, albumUploads, songRequests, dedications }) {
  return {
    guest: publicGuest(guest),
    rsvp: rsvp ? {
      id: rsvp._id, response: rsvp.response, companions: rsvp.companions,
      companionNames: rsvp.companionNames || [], attendingCount: rsvp.attendingCount,
      mealPreference: guestMenuAnswer(rsvp, 'mealPreference'),
      dietaryRestrictions: guestMenuAnswer(rsvp, 'dietaryRestrictions'),
      menuSelection: guestMenuAnswer(rsvp, 'menuSelection'),
      customAnswers: rsvp.customAnswers || [], message: rsvp.message || '',
      createdAt: rsvp.createdAt, updatedAt: rsvp.updatedAt
    } : null,
    albumUploads: albumUploads.map((asset) => ({
      id: asset._id, url: asset.url, uploaderName: asset.uploaderName,
      status: asset.status, reviewedAt: asset.reviewedAt,
      createdAt: asset.createdAt, updatedAt: asset.updatedAt
    })),
    songRequests: songRequests.map((song) => ({
      id: song._id, title: song.title, artist: song.artist, dedication: song.dedication,
      status: song.status, sourceProvider: song.sourceProvider, sourceUrl: song.sourceUrl,
      thumbnailUrl: song.thumbnailUrl, previewUrl: song.previewUrl,
      reviewedAt: song.reviewedAt, playedAt: song.playedAt,
      createdAt: song.createdAt, updatedAt: song.updatedAt
    })),
    dedications: dedications.map((item) => ({
      id: item._id, publicName: item.publicName, message: item.message,
      type: item.type, status: item.status, visibility: item.visibility,
      reviewedAt: item.reviewedAt, createdAt: item.createdAt
    }))
  };
}

function normalizePhoneDigits(value) {
  return value ? String(value).replace(/\D/g, '') : '';
}

async function findGuestByPublicIdentity(eventId, { email, phone }) {
  const emailNormalized = email ? email.toLowerCase().trim() : '';
  if (emailNormalized) {
    const guest = await Guest.findOne({ event: eventId, email: emailNormalized }).select('name email phone invitationToken accessPin lastAccessLinkSentAt group roles tags relationshipLabel visibilityGroup allowedCompanions status checkInCode qrCode tableName seatLabel companions');
    if (guest) return guest;
  }
  const phoneDigits = normalizePhoneDigits(phone);
  if (!phoneDigits) return null;
  if (phoneDigits.length < 10) return null;
  const candidates = await Guest.find({ event: eventId, phone: { $exists: true, $ne: '' } }).select('name email phone invitationToken accessPin lastAccessLinkSentAt group roles tags relationshipLabel visibilityGroup allowedCompanions status checkInCode qrCode tableName seatLabel companions');
  return candidates.find((guest) => {
    const stored = normalizePhoneDigits(guest.phone);
    return stored && stored.slice(-10) === phoneDigits.slice(-10);
  }) || null;
}

function guestMatchesSpecificRules(guest, rsvpSettings = {}) {
  if (!guest) return false;
  const allowedGuestIds = (rsvpSettings.allowedGuestIds || []).map(String);
  if (allowedGuestIds.includes(String(guest._id))) return true;
  const allowedRoles = (rsvpSettings.allowedRoles || []).map((value) => String(value || '').toLowerCase().trim()).filter(Boolean);
  const allowedGroups = (rsvpSettings.allowedGroups || []).map((value) => String(value || '').trim()).filter(Boolean);
  const allowedEmails = (rsvpSettings.allowedEmails || []).map((value) => String(value || '').toLowerCase().trim()).filter(Boolean);
  const allowedPhones = (rsvpSettings.allowedPhones || []).map(normalizePhoneDigits).filter(Boolean);
  const email = guest.email ? String(guest.email).toLowerCase().trim() : '';
  const phone = normalizePhoneDigits(guest.phone);
  const roles = (guest.roles || []).map((value) => String(value || '').toLowerCase().trim());
  const groups = [guest.group, guest.visibilityGroup].map((value) => String(value || '').trim()).filter(Boolean);
  return (
    (email && allowedEmails.includes(email)) ||
    (phone.length >= 10 && allowedPhones.some((allowed) => allowed.length >= 10 && phone.slice(-10) === allowed.slice(-10))) ||
    roles.some((role) => allowedRoles.includes(role)) ||
    groups.some((group) => allowedGroups.includes(group))
  );
}

function eventStartsAt(event) {
  if (!event?.date) return null;
  const rawDate = event.date instanceof Date ? event.date.toISOString().slice(0, 10) : String(event.date).slice(0, 10);
  const time = /^\d{2}:\d{2}/.test(String(event.time || '')) ? String(event.time).slice(0, 5) : '23:59';
  const parsed = new Date(`${rawDate}T${time}:00`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function assertInvitationRsvpDeadline(event, rawDeadline) {
  if (!rawDeadline) return;
  const deadline = rawDeadline instanceof Date ? rawDeadline : new Date(rawDeadline);
  if (Number.isNaN(deadline.getTime())) {
    const error = new Error('Selecciona una fecha limite de respuesta valida');
    error.statusCode = 400;
    throw error;
  }

  // Nota: Se permite que la fecha límite esté en el pasado para facilitar pruebas y eventos de testing/históricos.

  const eventDate = eventStartsAt(event);
  if (eventDate && deadline.getTime() > eventDate.getTime()) {
    const error = new Error('La fecha limite de respuesta no puede ser posterior al inicio del evento');
    error.statusCode = 400;
    throw error;
  }
}

async function assertInvitationPlanLimits(user, event, payload) {
  assertInvitationRsvpDeadline(event, payload.rsvpSettings?.deadline);
  const limits = getEffectivePlanLimits(user, event);
  const galleryCount = payload.content?.gallery?.length || 0;
  if (galleryCount > limits.galleryImages) {
    const error = new Error(`Tu plan permite hasta ${limits.galleryImages} imagenes de galeria`);
    error.statusCode = 402;
    throw error;
  }
  if (payload.content?.musicUrl && !limits.music) {
    const error = new Error('La música de fondo no está incluida en tu plan actual');
    error.statusCode = 402;
    throw error;
  }
  const secMusicRaw = payload.content?.sectionMusic;
  const secMusicValues = secMusicRaw
    ? (secMusicRaw instanceof Map
      ? Array.from(secMusicRaw.values())
      : typeof secMusicRaw === 'object'
        ? Object.values(secMusicRaw)
        : []
    ).filter(Boolean)
    : [];
  if (secMusicValues.length && !limits.music) {
    const error = new Error('La música por sección no está incluida en tu plan actual');
    error.statusCode = 402;
    throw error;
  }
  if (payload.content?.hideBranding && !limits.whiteLabel) {
    const error = new Error('Para ocultar la firma de Velisse necesitas el extra de Essential o un plan que lo incluya.');
    error.statusCode = 402;
    throw error;
  }
  if (payload.template) {
    const template = await Template.findById(payload.template).select('tier');
    if (template?.tier === 'premium' && !limits.premiumTemplates) {
      const error = new Error('Las plantillas premium no están incluidas en tu plan actual');
      error.statusCode = 402;
      throw error;
    }
  }
}

exports.list = asyncHandler(async (req, res) => {
  const invitations = await Invitation.find({ owner: req.user._id }).populate('event template').sort('-createdAt');
  if (env.privateMediaEnabled) res.set('Cache-Control', 'private, no-store');
  res.json({ invitations: await Promise.all(invitations.map(invitation => privateMedia.invitationView(invitation, invitation, privateMedia.PRIVATE_SECONDS))) });
});

exports.preview = asyncHandler(async (req, res) => {
  const { id, slug } = req.params;
  if (id && !/^[a-f\d]{24}$/i.test(id)) return res.status(400).json({ message: 'Invitación no válida.' });
  const invitation = await Invitation.findOne(id ? { _id: id } : { slug: slug.toLowerCase().trim() }).select('+textDrafts')
    .populate('event template')
    .populate('owner', 'plan subscriptionPlan subscriptionStatus subscriptionCurrentPeriodEnd');

  if (!invitation) {
    const error = new Error('Invitacion no encontrada');
    error.statusCode = 404;
    throw error;
  }

  const isOwner = String(invitation.owner?._id || invitation.owner) === String(req.user._id);
  if (!isOwner) {
    await requireEventAccess({ eventId: invitation.event?._id || invitation.event, user: req.user, permission: 'edit_event' });
  }

  const limits = getEffectivePlanLimits(invitation.owner, invitation.event);
  res.set('Cache-Control', 'private, no-store');
  const draft = publicInvitation(invitation, {
    allowWhiteLabel: Boolean(limits.whiteLabel), planFeatures: publicPlanFeatures(limits),
    useDraft: true, visualPreview: req.query.mode === 'visual'
  });
  res.json({ invitation: await privateMedia.invitationView(draft, invitation, privateMedia.PRIVATE_SECONDS, !isOwner) });
});

exports.create = asyncHandler(async (req, res) => {
  const payload = req.validated.body;
  const event = await Event.findOne({ _id: payload.event, owner: req.user._id });
  if (!event) {
    const error = new Error('Evento no encontrado');
    error.statusCode = 404;
    throw error;
  }
  await assertInvitationPlanLimits(req.user, event, payload);
  const slug = await buildUniqueSlug(payload.slug || event.title);

  const content = { ...(payload.content || {}) };
  const sectionSettings = { ...(content.sectionSettings || {}) };

  // Extraer ubicación por defecto del evento si no se proveyó
  if (!Array.isArray(content.locations) || content.locations.length === 0) {
    if (event.venue && (event.venue.name || event.venue.address || event.venue.mapUrl)) {
      content.locations = [{
        type: 'recepción',
        name: event.venue.name || '',
        address: event.venue.address || '',
        mapUrl: event.venue.mapUrl || '',
        wazeUrl: '',
        notes: ''
      }];
      if (sectionSettings.locations === undefined) {
        sectionSettings.locations = true;
      }
    }
  }

  // Extraer itinerario por defecto del evento si no se proveyó
  if (!Array.isArray(content.itinerary) || content.itinerary.length === 0) {
    if (Array.isArray(event.agenda) && event.agenda.length > 0) {
      content.itinerary = event.agenda.map((a) => ({
        time: a.time || '',
        title: a.title || '',
        description: a.description || ''
      }));
      if (sectionSettings.itinerary === undefined) {
        sectionSettings.itinerary = true;
      }
    } else if (event.time) {
      content.itinerary = [{
        time: event.time,
        title: getDefaultItineraryTitle(event.type),
        description: event.venue?.name ? `En ${event.venue.name}` : ''
      }];
      if (sectionSettings.itinerary === undefined) {
        sectionSettings.itinerary = true;
      }
    }
  }

  content.sectionSettings = sectionSettings;

  const invitation = await Invitation.create({ ...payload, content, owner: req.user._id, slug });
  res.status(201).json({ invitation: await privateMedia.invitationView(invitation, invitation, privateMedia.PRIVATE_SECONDS), publicUrl: `${env.publicBaseUrl}/i/${invitation.slug}` });
});

exports.update = asyncHandler(async (req, res) => {
  const currentInvitation = await Invitation.findOne({ _id: req.params.id, owner: req.user._id })
    .select('_id event slug status content publishedContent updatedAt +textDrafts');
  if (!currentInvitation) {
    const error = new Error('Invitacion no encontrada');
    error.statusCode = 404;
    throw error;
  }
  // Draft saves must evaluate the same event entitlements as preview and publication.
  const event = await Event.findOne({ _id: currentInvitation.event, owner: req.user._id })
    .select('_id date time plan mode status createdAt planActivatedAt planExpiresAt plannerCovered addons');
  // A revoked extra can leave the old flag in a merged draft. Only clear it on
  // unrelated edits. Explicit requests are still checked by the plan validator.
  if (req.brandingInherited && req.validated.body.content?.hideBranding &&
      !getEffectivePlanLimits(req.user, event).whiteLabel) {
    req.validated.body.content.hideBranding = false;
  }
  await assertInvitationPlanLimits(req.user, event, req.validated.body);
  if (req.validated.body.slug && req.validated.body.slug !== currentInvitation.slug) {
    const limits = getEffectivePlanLimits(req.user, event);
    if (!limits.custom_slug) {
      const error = new Error('La URL personalizada está disponible desde el plan Essential');
      error.statusCode = 402;
      error.code = 'PLAN_UPGRADE_REQUIRED';
      error.feature = 'custom_slug';
      throw error;
    }
  }
  const updatePayload = { ...req.validated.body };
  if (req.editedSections?.length) updatePayload.$addToSet = {editedSections:{$each:req.editedSections}};
  const linked = require('../services/textDrafts').linkFormChanges(currentInvitation, updatePayload.content);
  if (linked) updatePayload.textDrafts = linked;
  if (currentInvitation.status === 'published' && req.validated.body.content) {
    if (!currentInvitation.publishedContent) {
      updatePayload.publishedContent = plainInvitationContent(currentInvitation.content);
    } else if (req.validated.body.content.accessScreen && req.accessScreenChanged !== false) {
      const nextPublished = plainInvitationContent(currentInvitation.publishedContent);
      const nextAccess = plainInvitationContent(req.validated.body.content.accessScreen);
      nextPublished.accessScreen = nextAccess;
      if (nextPublished.visualDesign) {
        nextPublished.visualDesign = {
          ...nextPublished.visualDesign,
          accessScreen: {
            ...(nextPublished.visualDesign.accessScreen || {}),
            ...nextAccess
          }
        };
      }
      updatePayload.publishedContent = nextPublished;
    }
  }
  const filter = { _id: req.params.id, owner: req.user._id };
  if (req.saveRevision || linked) filter.updatedAt = req.saveRevision || currentInvitation.updatedAt;
  const invitation = await Invitation.findOneAndUpdate(filter, updatePayload, { new: true });
  if (!invitation && filter.updatedAt) {
    const error = new Error('Otra sesión guardó cambios. Revisa la versión más reciente antes de continuar.');
    error.statusCode = 409;
    throw error;
  }
  if (!invitation) {
    const error = new Error('Invitacion no encontrada');
    error.statusCode = 404;
    throw error;
  }
  res.json({ invitation: await privateMedia.invitationView(invitation, invitation, privateMedia.PRIVATE_SECONDS) });
});

exports.publish = asyncHandler(async (req, res) => {
  const invitation = await Invitation.findOne({ _id: req.params.id, owner: req.user._id }).select('+textDrafts');
  if (!invitation) {
    const error = new Error('Invitacion no encontrada');
    error.statusCode = 404;
    throw error;
  }
  const event = await Event.findOne({ _id: invitation.event, owner: req.user._id }).select('_id owner title type date time plan mode status createdAt planActivatedAt planExpiresAt plannerCovered addons');
  if (!event) {
    const error = new Error('Evento no encontrado');
    error.statusCode = 404;
    throw error;
  }
  await require('../utils/publicEventValidity').assertPublicEventAvailable(event, req.user);
  assertInvitationRsvpDeadline(event, invitation.rsvpSettings?.deadline);
  if (req.validated?.body?.source === 'visual') {
    const draft = invitation.content?.visualDesignDraft;
    if (!draft?.sections?.length) {
      const error = new Error('Guarda un diseño visual antes de publicarlo');
      error.statusCode = 400;
      throw error;
    }
    invitation.content.visualDesign = plainInvitationContent(draft);
    if (draft.accessScreen) {
      invitation.content.accessScreen = plainInvitationContent(draft.accessScreen);
      invitation.content.visualDesign.accessScreen = plainInvitationContent(draft.accessScreen);
    }
    if (!invitation.content.sourceTemplateKey || invitation.content.sourceTemplateKey === 'visual-builder') {
      invitation.content.sourceTemplateKey = draft.accessScreen?.templateKey || 'envelope-cards';
    }
    invitation.content.template = 'visual-builder';
    invitation.markModified('content');
  }
  const publishedContent = plainInvitationContent(invitation.content);
  require('../services/textDrafts').withTexts(publishedContent, invitation.textDrafts);
  if (invitation.content?.accessScreen) {
    const cleanAccess = plainInvitationContent(invitation.content.accessScreen);
    publishedContent.accessScreen = cleanAccess;
    if (publishedContent.visualDesign) {
      publishedContent.visualDesign = {
        ...publishedContent.visualDesign,
        accessScreen: {
          ...(publishedContent.visualDesign.accessScreen || {}),
          ...cleanAccess
        }
      };
    }
  }
  delete publishedContent.visualDesignDraft;
  if (publishedContent.template && publishedContent.template !== 'visual-builder' && publishedContent.visualDesign) {
    publishedContent.visualDesign.active = false;
  }
  invitation.publishedContent = publishedContent;
  invitation.markModified('publishedContent');
  invitation.status = 'published';
  invitation.publishedAt = new Date();
  // Do not publish a snapshot superseded while plan and event checks were running.
  invitation.$where = { updatedAt: invitation.updatedAt };
  try {
    await invitation.save();
  } catch (err) {
    if (err.name !== 'DocumentNotFoundError') throw err;
    throw Object.assign(new Error('La invitación cambió. Revisa el borrador antes de publicar.'), {statusCode:409});
  }
  invitation.textDrafts = undefined;
  if (invitation.sourceVisualTemplate) {
    try {
      await recordPublishedTemplateUsage({ invitation, event });
    } catch (error) {
      console.warn('Template usage tracking failed:', error.message);
    }
  }
  const publicUrl = `${env.publicBaseUrl}/i/${invitation.slug}`;
  if (req.user.email) {
    try {
      await emailService.sendInvitationPublishedEmail({ to: req.user.email, invitation, publicUrl });
    } catch (error) {
      console.warn('Invitation published email failed:', error.message);
    }
  }
  res.json({ invitation: await privateMedia.invitationView(invitation, invitation, privateMedia.PRIVATE_SECONDS), publicUrl });
});

exports.unpublish = asyncHandler(async (req, res) => {
  const invitation = await Invitation.findOneAndUpdate({ _id: req.params.id, owner: req.user._id }, { status: 'unpublished' }, { new: true });
  if (!invitation) {
    const error = new Error('Invitacion no encontrada');
    error.statusCode = 404;
    throw error;
  }
  res.json({ invitation: await privateMedia.invitationView(invitation, invitation, privateMedia.PRIVATE_SECONDS) });
});

exports.remove = asyncHandler(async (req, res) => {
  const invitation = await Invitation.findById(req.params.id);
  if (!invitation) {
    const error = new Error('Invitacion no encontrada');
    error.statusCode = 404;
    throw error;
  }

  const isOwner = String(invitation.owner) === String(req.user._id) || req.user.role === 'admin';
  if (!isOwner) {
    await requireEventAccess({ eventId: invitation.event, user: req.user, permission: 'edit_event' });
  }

  await Promise.all([
    CustomTemplateSubmission.updateMany({ invitation: invitation._id }, { $unset: { invitation: '' } }),
    AlbumAsset.updateMany({ invitation: invitation._id }, { $unset: { invitation: '' } }),
    Dedication.updateMany({ invitation: invitation._id }, { $unset: { invitation: '' } }),
    Rsvp.updateMany({ invitation: invitation._id }, { $unset: { invitation: '' } }),
    VisualDesignRevision.deleteMany({ invitation: invitation._id }),
    AccessRequest.deleteMany({ invitation: invitation._id })
  ]);

  await Invitation.deleteOne({ _id: invitation._id });

  try {
    logEventActivity({
      eventId: invitation.event,
      actor: req.user,
      actorType: 'user',
      category: 'invitation',
      action: 'invitation_deleted',
      description: `Invitación eliminada: ${invitation.content?.headline || invitation.slug}`,
      metadata: { invitationId: invitation._id, slug: invitation.slug }
    });
  } catch (logErr) {
    console.warn('Failed to log invitation deletion:', logErr.message);
  }

  res.json({ message: 'Invitación eliminada correctamente' });
});

exports.publicBySlug = asyncHandler(async (req, res) => {
  const rawSlug = String(req.params.slug || '').toLowerCase().trim();
  const invitation = await Invitation.findOne({ slug: rawSlug, status: 'published' })
    .populate('event template')
    .populate('owner', 'plan subscriptionPlan subscriptionStatus subscriptionCurrentPeriodEnd');

  if (!invitation) {
    const error = new Error('Invitacion no encontrada');
    error.statusCode = 404;
    throw error;
  }

  await require('../utils/publicEventValidity').assertPublicEventAvailable(invitation.event, invitation.owner);
  if (invitation.accessMode === 'guest_list' || invitation.accessMode === 'specific_users') {
    try {
      const { guest } = await verifyGuestSessionForEvent(req, invitation.event, invitation.slug);
      if (invitation.accessMode === 'specific_users' && !guestMatchesSpecificRules(guest, invitation.rsvpSettings)) {
        const error = new Error('Esta invitacion no esta disponible para tu acceso');
        error.statusCode = 403;
        error.accessGate = buildAccessGateData(invitation);
        throw error;
      }
    } catch (authError) {
      authError.statusCode = authError.statusCode || 401;
      authError.accessGate = buildAccessGateData(invitation);
      throw authError;
    }
  }
  const limits = getEffectivePlanLimits(invitation.owner, invitation.event);
  const view = publicInvitation(invitation, { allowWhiteLabel: limits.whiteLabel, planFeatures: publicPlanFeatures(limits) });
  if (env.privateMediaEnabled) {
    res.set('Cache-Control', 'private, no-store');
    view.content = privateMedia.publicContent(view.content);
    if (view.rsvpSettings) {
      view.rsvpSettings = plainInvitationContent(view.rsvpSettings);
      for (const field of ['allowedGuestIds', 'allowedRoles', 'allowedGroups', 'allowedEmails', 'allowedPhones']) delete view.rsvpSettings[field];
    }
    // A legacy published invitation without a snapshot must be republished before signing its media.
    if (!invitation.publishedContent) {
      const error = new Error('Esta invitacion requiere republicarse para activar sus archivos.');
      error.statusCode = 404;
      throw error;
    }
  }
  res.json({ invitation: await privateMedia.invitationView(view, invitation, privateMedia.PUBLIC_SECONDS, true) });
});

exports.requirePublicAccess = asyncHandler(async (req, _res, next) => {
  const invitation = await Invitation.findOne({ slug: req.params.slug, status: 'published' }).select('event slug accessMode rsvpSettings');
  if (!invitation) {
    const error = new Error('Invitacion no disponible');
    error.statusCode = 404;
    throw error;
  }
  if (invitation.accessMode === 'guest_list' || invitation.accessMode === 'specific_users' || req.get('authorization')) {
    const { guest } = await verifyGuestSessionForEvent(req, invitation.event, invitation.slug);
    if (invitation.accessMode === 'specific_users' && !guestMatchesSpecificRules(guest, invitation.rsvpSettings)) {
      const error = new Error('Esta invitacion no esta disponible para tu acceso');
      error.statusCode = 403;
      throw error;
    }
    req.publicGuest = guest;
  }
  next();
});

exports.guestAccess = asyncHandler(async (req, res) => {
  const invitation = await Invitation.findOne({ slug: req.params.slug, status: 'published' }).select('event slug accessMode rsvpSettings content publishedContent');
  if (!invitation) {
    const error = new Error('Invitacion no disponible');
    error.statusCode = 404;
    throw error;
  }

  const guest = await findGuestByPublicIdentity(invitation.event, req.validated.body);
  const defaultMessage = 'Si el contacto esta invitado, recibira su pase digital. Revisa tambien la invitacion original.';
  if (!guest || (invitation.accessMode === 'specific_users' && !guestMatchesSpecificRules(guest, invitation.rsvpSettings))) {
    return res.json({ message: defaultMessage });
  }

  const publishedContent = plainInvitationContent(invitation.publishedContent || {});
  const baseContent = plainInvitationContent(invitation.content || {});
  const content = Object.keys(publishedContent).length ? publishedContent : baseContent;
  const isPublished = invitation.status === 'published' && Object.keys(publishedContent).length > 0;
  const accessScreen = env.privateMediaEnabled
    ? { ...(publishedContent.visualDesign?.accessScreen || {}), ...(publishedContent.accessScreen || {}) }
    : isPublished && (publishedContent.accessScreen || publishedContent.visualDesign?.accessScreen)
    ? {
      ...(baseContent.visualDesign?.accessScreen || {}),
      ...(baseContent.accessScreen || {}),
      ...(publishedContent.visualDesign?.accessScreen || {}),
      ...(publishedContent.accessScreen || {})
    }
    : {
      ...(publishedContent.visualDesign?.accessScreen || {}),
      ...(publishedContent.accessScreen || {}),
      ...(baseContent.visualDesign?.accessScreen || {}),
      ...(baseContent.visualDesignDraft?.accessScreen || {}),
      ...(baseContent.accessScreen || {})
    };

  if (accessScreen.requirePin) {
    const providedPin = String(req.validated.body.pin || '').trim();
    if (!providedPin) {
      const error = new Error('Se requiere el NIP de acceso para ingresar.');
      error.statusCode = 401;
      throw error;
    }

    if (accessScreen.pinMode === 'individual') {
      const expectedPin = String(guest.accessPin || '').trim();
      if (!expectedPin || providedPin.toLowerCase() !== expectedPin.toLowerCase()) {
        const error = new Error('El NIP ingresado no es válido para este invitado. Revisa tu mensaje o invitación.');
        error.statusCode = 401;
        throw error;
      }
    } else {
      const expectedPin = String(accessScreen.eventPin || '').trim();
      if (!expectedPin || providedPin.toLowerCase() !== expectedPin.toLowerCase()) {
        const error = new Error('El NIP de acceso del evento es incorrecto.');
        error.statusCode = 401;
        throw error;
      }
    }
  }

  if (!guest.checkInCode) {
    guest.checkInCode = crypto.randomBytes(5).toString('hex').toUpperCase();
  }
  if (!guest.qrCode) {
    guest.qrCode = guest.checkInCode;
  }
  if (!guest.invitationToken) {
    guest.invitationToken = crypto.randomBytes(16).toString('hex');
  }
  await Guest.updateOne({ _id: guest._id }, {
    $set: {
      checkInCode: guest.checkInCode,
      qrCode: guest.qrCode,
      invitationToken: guest.invitationToken
    }
  });

  const now = new Date();
  const eligibleBefore = new Date(now.getTime() - 2 * 60 * 1000);
  const claimed = await Guest.findOneAndUpdate({
    _id: guest._id,
    $or: [{ lastAccessLinkSentAt: { $exists: false } }, { lastAccessLinkSentAt: { $lt: eligibleBefore } }]
  }, { $set: { lastAccessLinkSentAt: now } });

  const event = await Event.findById(invitation.event);
  const link = whatsappService.publicInvitationUrl(invitation, guest, event);
  const guestSessionToken = signGuestSession(event, guest, invitation.slug);

  if (claimed) {
    try {
      if (req.validated.body.email && guest.email && emailService.isEmailConfigured()) {
        await emailService.sendGuestInvitationEmail({
          to: guest.email,
          guest,
          event,
          invitation,
          publicUrl: link,
          type: 'pass'
        });
      } else if (req.validated.body.phone && guest.phone && whatsappService.isEnabled()) {
        await whatsappService.sendMessage({ owner: event.owner, guest, event, invitation, type: 'invitation' });
      }
    } catch (error) {
      console.warn('No se pudo enviar el pase por correo/WhatsApp:', error.message);
    }
  }

  res.json({
    message: `¡Pase encontrado para ${guest.name}!`,
    guest: publicGuest(guest),
    guestSessionToken
  });
});

exports.guestByToken = asyncHandler(async (req, res) => {
  const invitation = await Invitation.findOne({ slug: req.params.slug, status: 'published' }).select('event slug accessMode rsvpSettings');
  if (!invitation) {
    const error = new Error('Invitacion no disponible');
    error.statusCode = 404;
    throw error;
  }

  const guest = await Guest.findOne({
    event: invitation.event,
    invitationToken: String(req.params.token || '').trim()
  }).select('name email group roles tags relationshipLabel visibilityGroup allowedCompanions status communicationStatus checkInCode qrCode tableName seatLabel companions invitationOpenedAt invitationToken accessPin personalizedLinkGeneratedAt');

  if (!guest) {
    const error = new Error('Link personalizado invalido');
    error.statusCode = 404;
    throw error;
  }
  if (invitation.accessMode === 'specific_users' && !guestMatchesSpecificRules(guest, invitation.rsvpSettings)) {
    const error = new Error('Esta invitacion no esta disponible para tu acceso');
    error.statusCode = 403;
    throw error;
  }

  const openedAt = guest.invitationOpenedAt || new Date();
  const newCommStatus = guest.communicationStatus === 'sent' ? 'opened' : guest.communicationStatus;
  await Guest.updateOne({ _id: guest._id }, {
    $set: {
      invitationOpenedAt: openedAt,
      communicationStatus: newCommStatus
    }
  });
  guest.invitationOpenedAt = openedAt;
  guest.communicationStatus = newCommStatus;

  const event = await Event.findById(invitation.event).select('_id');
  res.json({ guest: publicGuest(guest), guestSessionToken: signGuestSession(event, guest, invitation.slug) });
});

exports.guestActivity = asyncHandler(async (req, res) => {
  const invitation = await Invitation.findOne({ slug: req.params.slug, status: 'published' }).select('_id event slug');
  if (!invitation) {
    const error = new Error('Invitacion no disponible');
    error.statusCode = 404;
    throw error;
  }
  const event = await Event.findById(invitation.event).select('_id');
  if (!event) {
    const error = new Error('Evento no disponible');
    error.statusCode = 404;
    throw error;
  }
  const { guest } = await verifyGuestSessionForEvent(req, event, invitation.slug);
  const [rsvp, albumUploads, songRequests, dedications] = await Promise.all([
    Rsvp.findOne({ event: event._id, invitation: invitation._id, guest: guest._id }),
    AlbumAsset.find({ event: event._id, invitation: invitation._id, guest: guest._id }).sort('-createdAt').limit(100),
    SongRequest.find({ event: event._id, guest: guest._id, $or: [{ invitation: invitation._id }, { invitation: { $exists: false } }] }).sort('-createdAt').limit(100),
    Dedication.find({ event: event._id, invitation: invitation._id, guest: guest._id }).sort('-createdAt').limit(100)
  ]);
  res.json(privateMedia.albumView(publicGuestActivity({ guest, rsvp, albumUploads, songRequests, dedications }), albumUploads));
});

function accessError(statusCode, message) {
  return Object.assign(new Error(message), {statusCode});
}

function privateRegistration(invitation, limits, passes) {
  const content = invitation.publishedContent || invitation.content;
  const gate = {...content?.visualDesign?.accessScreen, ...content?.accessScreen};
  if (gate.allowSelfRegistration !== true || !limits.self_registration) {
    throw accessError(403, 'No se admiten solicitudes en esta invitación.');
  }
  const max = Math.min(10, Math.max(1, Number(gate.selfRegMaxGuests) || 1));
  if (passes > max) throw accessError(400, 'La solicitud supera los pases permitidos.');
  return gate;
}

async function enrollGuest(invitation, event, limits, gate, applicant, session) {
  const group = String(gate.selfRegGroup || 'Solicitudes de Acceso').trim();
  const {name, email, phone, companions} = applicant;
  const candidate = {owner:event.owner, event:event._id, name, email, phone, group, allowedCompanions:companions};
  if (invitation.accessMode === 'specific_users' && !guestMatchesSpecificRules(candidate, invitation.rsvpSettings)) {
    throw accessError(409, 'El grupo o el contacto debe estar autorizado en las reglas de acceso.');
  }
  if (await Guest.countDocuments({owner:event.owner, event:event._id}).session(session) >= limits.guests) {
    throw accessError(409, 'Se alcanzó el límite de invitados del plan.');
  }
  const [guest] = await Guest.create([candidate], {session});
  return guest;
}

async function ownedInvitation(req) {
  const id = req.params.id;
  const invitation = /^[a-f0-9]{24}$/i.test(id) && await Invitation.findOne({_id:id,owner:req.user._id}).select('event');
  if (!invitation) throw accessError(404, 'Invitación no encontrada.');
  return invitation;
}

exports.listAccessRequests = asyncHandler(async (req,res) => {
  const invitation = await ownedInvitation(req);
  res.set('Cache-Control','private, no-store');
  const requests = await AccessRequest.find({invitation:invitation._id}).sort({createdAt:1}).select('name email phone companions createdAt');
  res.json({requests});
});

exports.reviewAccessRequest = asyncHandler(async (req,res) => {
  const invitation = await ownedInvitation(req);
  if (!/^[a-f0-9]{24}$/i.test(req.params.requestId)) throw accessError(404,'Solicitud no encontrada.');
  const filter = {invitation:invitation._id, _id:req.params.requestId};
  const {approve} = req.validated.body;
  await withInvitationRsvpWrite(invitation._id, async (fresh, session) => {
    const applicant = await AccessRequest.findOne(filter).session(session);
    if (!applicant) throw accessError(404,'Esta solicitud ya se atendió.');
    if (approve) {
      const event = await Event.findById(fresh.event).session(session);
      if (!event || !['guest_list','specific_users'].includes(fresh.accessMode)) {
        throw accessError(409, 'La invitación ya no tiene acceso privado.');
      }
      const limits = getEffectivePlanLimits(req.user, event);
      const gate = privateRegistration(fresh, limits, applicant.companions+1);
      try {
        await enrollGuest(fresh, event, limits, gate, applicant, session);
      } catch (err) {
        if (err.code === 11000) throw accessError(409, 'El contacto ya está en la lista. Revisa Invitados.');
        throw err;
      }
    }
    await AccessRequest.deleteOne(filter, {session});
  });
  res.json({approved:approve});
});

exports.selfRegisterGuest = asyncHandler(async (req, res) => {
  const invitation = await Invitation.findOne({ slug: req.params.slug, status: 'published' })
    .populate('owner', 'email name plan planExpiresAt subscriptionStatus subscriptionPlan subscriptionCurrentPeriodEnd');
  if (!invitation) {
    const error = new Error('Invitación no disponible');
    error.statusCode = 404;
    throw error;
  }
  const event = await Event.findById(invitation.event);
  if (!event) {
    const error = new Error('Evento no disponible');
    error.statusCode = 404;
    throw error;
  }

  const { name, phone, email, companions, companionNames, notes, group, status } = req.validated.body;

  const emailNormalized = email && email.trim() ? email.toLowerCase().trim() : undefined;
  const rawDigits = phone ? String(phone).replace(/\D/g, '') : '';
  let phoneNormalized = undefined;
  if (rawDigits) {
    if (rawDigits.length === 10) phoneNormalized = `+52${rawDigits}`;
    else if (rawDigits.startsWith('521') && rawDigits.length === 13) phoneNormalized = `+52${rawDigits.slice(3)}`;
    else phoneNormalized = `+${rawDigits}`;
  }

  const companionsCount = Number(companions || 0);
  const guestStatus = ['confirmed', 'pending', 'declined'].includes(status) ? status : 'confirmed';
  const outcome = await withInvitationRsvpWrite(invitation._id, async (fresh, session) => {
    const limits = getEffectivePlanLimits(invitation.owner, event);
    const contactOr = [];
    if (emailNormalized) contactOr.push({ email: emailNormalized });
    if (phoneNormalized) contactOr.push({ phone: phoneNormalized });
    if (['guest_list','specific_users'].includes(fresh.accessMode)) {
      const gate = privateRegistration(fresh, limits, companionsCount+1);
      if (!emailNormalized) throw accessError(400, 'Escribe un correo para solicitar acceso.');
      const applicant = {name:name.trim(), email:emailNormalized, phone:phoneNormalized, companions:companionsCount};
      const filter = {invitation:fresh._id, email:emailNormalized};
      if (await Guest.exists({event:event._id, $or:contactOr}).session(session)) {
        return {registration:'existing'};
      }
      if (gate.selfRegRequireApproval !== false) {
        await AccessRequest.updateOne(filter, {$setOnInsert:applicant}, {upsert:true, session});
        return {registration:'pending'};
      }
      const enrolled = await enrollGuest(fresh, event, limits, gate, applicant, session);
      await AccessRequest.deleteOne(filter,{session});
      return {registration:gate.requirePin ? 'pin' : 'accepted', guest:enrolled};
    }
    let guest = contactOr.length ? await Guest.findOne({ owner: event.owner, event: event._id, $or: contactOr }).session(session) : null;
    const isNew = !guest;
    const selfRegSection = (fresh.publishedContent || fresh.content)?.visualDesign?.sections?.find(s => s.type === 'selfRegister' && s.enabled !== false);
    const sectionMaxGuests = Number(selfRegSection?.pluginSettings?.maxGuests || 0);
    const assignedGroup = (group && group.trim()) || selfRegSection?.pluginSettings?.defaultGroup || 'Auto-registro';
    if (isNew && await Guest.countDocuments({ owner: event.owner, event: event._id }).session(session) >= limits.guests) {
      throw Object.assign(new Error(`Se ha alcanzado el limite maximo de ${limits.guests} invitados permitidos para tu plan.`), { statusCode: 402 });
    }
    if (isNew && sectionMaxGuests > 0 && await Guest.countDocuments({ owner: event.owner, event: event._id, group: assignedGroup }).session(session) >= sectionMaxGuests) {
      throw Object.assign(new Error(`Se ha alcanzado el cupo maximo de ${sectionMaxGuests} personas registradas por este formulario.`), { statusCode: 409 });
    }
    const identity = [];
    if (guest) identity.push({ guest: guest._id });
    if (emailNormalized) identity.push({ emailNormalized });
    const existingRsvp = identity.length ? await Rsvp.findOne({ invitation: fresh._id, $or: identity }).session(session) : null;
    await assertInvitationCapacity(fresh, existingRsvp, guestStatus === 'confirmed' ? 1 + companionsCount : 0, session);
    const companionList = Array.isArray(companionNames)
      ? companionNames.map((cn) => ({ name: String(cn || '').trim() })).filter((c) => c.name)
      : [];
    if (guest) {
      guest.name = name.trim();
      if (emailNormalized) guest.email = emailNormalized;
      if (phoneNormalized) guest.phone = phoneNormalized;
      guest.status = guestStatus;
      guest.allowedCompanions = Math.max(guest.allowedCompanions || 0, companionsCount);
      if (!guest.group) guest.group = assignedGroup;
      if (companionList.length) guest.companions = companionList;
      await guest.save({ session });
    } else {
      [guest] = await Guest.create([{ owner: event.owner, event: event._id, name: name.trim(), email: emailNormalized,
        phone: phoneNormalized, group: assignedGroup, allowedCompanions: companionsCount, companions: companionList,
        status: guestStatus, communicationStatus: 'confirmed' }], { session });
    }
    const rsvpData = {
      invitation: invitation._id,
      event: event._id,
      guest: guest._id,
      name: guest.name,
      email: guest.email,
      emailNormalized: guest.email ? guest.email.toLowerCase().trim() : undefined,
      response: guestStatus === 'pending' ? 'maybe' : guestStatus,
      companions: companionsCount,
      companionNames: Array.isArray(companionNames) ? companionNames.filter(Boolean) : [],
      attendingCount: guestStatus === 'confirmed' ? (1 + companionsCount) : 0,
      message: notes ? String(notes).trim() : undefined
    };

    if (existingRsvp) {
      Object.assign(existingRsvp, rsvpData);
      await existingRsvp.save({ session });
    } else {
      await Rsvp.create([rsvpData], { session });
    }
    return { guest, isNew };
  });

  const {guest, isNew, registration} = outcome;
  if (registration) {
    if (registration === 'accepted') return res.status(201).json({
      ok:true, guest:publicGuest(guest), guestSessionToken:signGuestSession(event,guest,invitation.slug),
      message:'Ya estás en la lista.'
    });
    const pending = registration === 'pending';
    return res.status(pending ? 202 : 200).json({ok:true, pending, message: pending
      ? 'Solicitud recibida. Podrás entrar cuando el anfitrión la apruebe.'
      : 'Usa la pantalla de acceso con tus datos de invitado y el NIP si se solicita.'});
  }
  // Log activity
  try {
    logEventActivity({
      eventId: event._id,
      actorType: 'guest',
      category: 'guest',
      action: isNew ? 'guest_self_registered' : 'guest_self_updated',
      description: isNew
        ? `Auto-registro de invitado: ${guest.name}${companionsCount > 0 ? ` (+${companionsCount} pases)` : ''}`
        : `Actualización de auto-registro: ${guest.name}`,
      metadata: { guestId: guest._id, group: guest.group, companions: companionsCount, status: guest.status }
    });
  } catch (logErr) {
    console.warn('Error registrando log de auto-registro:', logErr.message);
  }

  const guestSessionToken = signGuestSession(event, guest, invitation.slug);

  res.status(isNew ? 201 : 200).json({
    ok: true,
    isNew,
    guest: publicGuest(guest),
    guestSessionToken,
    message: isNew
      ? '¡Registro exitoso! Ya estás en la lista oficial de invitados.'
      : '¡Tus datos han sido actualizados en la lista de invitados!'
  });
});

exports.buildAccessGateData = buildAccessGateData;
exports.plainInvitationContent = plainInvitationContent;

