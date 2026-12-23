const readXlsxFile = require('read-excel-file/node');
const { parse } = require('csv-parse/sync');
const crypto = require('crypto');
const Guest = require('../models/Guest');
const Event = require('../models/Event');
const Invitation = require('../models/Invitation');
const Rsvp = require('../models/Rsvp');
const WhatsAppMessageLog = require('../models/WhatsAppMessageLog');
const { getEffectivePlanLimits, assertEffectivePlanFeature } = require('../config/plans');
const asyncHandler = require('../utils/asyncHandler');
const whatsappService = require('../services/whatsappService');
const emailService = require('../services/emailService');
const env = require('../config/env');
const { requireEventAccess } = require('../utils/eventAccess');
const { logEventActivity } = require('../services/eventLogService');
const { buildGuestPassWhatsAppMedia, verifyGuestPassToken } = require('../services/guestPassWhatsAppMedia');
const passImageService = require('../services/passImageService');
const privateMedia = require('../services/privateMedia');

const WHATSAPP_BULK_MEDIA_LIMIT = 30;

function normalizeEmail(email) {
  return email ? String(email).toLowerCase().trim() : '';
}

function normalizePhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 10) return `+52${digits}`;
  if (digits.startsWith('521') && digits.length === 13) return `+52${digits.slice(3)}`;
  return `+${digits}`;
}

function normalizeGuestPayload(payload) {
  const email = normalizeEmail(payload.email);
  const phone = normalizePhone(payload.phone);
  const normalizeList = (items) => Array.isArray(items) ? items.map((item) => String(item || '').trim().toLowerCase()).filter(Boolean) : undefined;
  const companions = Array.isArray(payload.companions)
    ? payload.companions
        .filter((companion) => companion?.name || companion?.seatLabel || companion?.tableName)
        .map((companion) => ({
          name: companion.name ? String(companion.name).trim() : undefined,
          tableName: companion.tableName ? String(companion.tableName).trim() : undefined,
          seatLabel: companion.seatLabel ? String(companion.seatLabel).trim() : undefined,
          checkedIn: companion.checkedIn !== undefined ? Boolean(companion.checkedIn) : undefined
        }))
    : undefined;
  return {
    ...payload,
    name: String(payload.name || '').trim(),
    email: email || undefined,
    phone: phone || undefined,
    group: payload.group ? String(payload.group).trim() : undefined,
    roles: normalizeList(payload.roles),
    tags: normalizeList(payload.tags),
    relationshipLabel: payload.relationshipLabel ? String(payload.relationshipLabel).trim() : undefined,
    visibilityGroup: payload.visibilityGroup ? String(payload.visibilityGroup).trim() : undefined,
    tableName: payload.tableName ? String(payload.tableName).trim() : undefined,
    seatLabel: payload.seatLabel ? String(payload.seatLabel).trim() : undefined,
    companions,
    allowedCompanions: Number(payload.allowedCompanions || 0),
    accessPin: payload.accessPin ? String(payload.accessPin).trim() : undefined,
    checkedIn: payload.checkedIn === true
  };
}

function companionRows(row) {
  return [1, 2, 3, 4, 5, 6, 7, 8].map((index) => ({
    name: row[`acompanante${index}`] || row[`companion${index}`],
    tableName: row[`mesaAcompanante${index}`] || row[`companionTable${index}`],
    seatLabel: row[`asientoAcompanante${index}`] || row[`companionSeat${index}`]
  })).filter((companion) => companion.name || companion.tableName || companion.seatLabel);
}

function getRowField(row, aliases) {
  const keys = Object.keys(row || {});
  for (const alias of aliases) {
    const cleanAlias = alias.toLowerCase().replace(/[^a-z0-9]/g, '');
    for (const key of keys) {
      const cleanKey = String(key)
        .toLowerCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]/g, '');
      if (cleanKey === cleanAlias || cleanKey.startsWith(cleanAlias)) {
        const val = row[key];
        if (val !== undefined && val !== null && String(val).trim() !== '') {
          return String(val).trim();
        }
      }
    }
  }
  return undefined;
}

function normalizeGuestRow(row, event, owner) {
  const rawName = getRowField(row, ['name', 'nombre']) || row.name || row.nombre || row.Nombre;
  if (!rawName) return null;
  // Limpiar prefijo de muestra si el usuario lo dejó en la plantilla
  const name = String(rawName).replace(/^\[?ejemplo\]?[:\s-]*|^ej[:\s-]+/i, '').trim();
  if (!name) return null;

  const email = getRowField(row, ['email', 'correo', 'mail']) || undefined;
  const phone = getRowField(row, ['phone', 'telefono', 'tel', 'whatsapp', 'celular']) || undefined;
  const group = getRowField(row, ['group', 'grupo']) || undefined;
  const tableName = getRowField(row, ['tablename', 'mesa', 'table']) || undefined;
  const seatLabel = getRowField(row, ['seatlabel', 'asiento', 'seat']) || undefined;
  const rawCompanions = getRowField(row, ['allowedcompanions', 'acompanantes', 'pasesextra', 'pasesadicionales', 'pases', 'extra']) || '0';
  const allowedCompanions = Number.isNaN(Number(rawCompanions)) ? 0 : Number(rawCompanions);
  const accessPin = getRowField(row, ['accesspin', 'nip', 'pin']) || undefined;

  return normalizeGuestPayload({
    owner,
    event: event._id,
    name,
    email,
    phone,
    group,
    tableName,
    seatLabel,
    companions: companionRows(row),
    allowedCompanions,
    accessPin
  });
}

function buildDuplicateError(duplicate, field) {
  const error = new Error('Este contacto ya esta registrado en la lista del evento. Puedes editar el invitado existente.');
  error.statusCode = 409;
  error.details = {
    field,
    guestId: duplicate?._id,
    guestName: duplicate?.name
  };
  return error;
}

function buildDuplicateKeyError(error) {
  if (error?.code !== 11000) return error;
  const key = error.keyPattern || error.keyValue || {};
  const field = key.phone ? 'phone' : 'email';
  return buildDuplicateError(null, field);
}

function buildDuplicateQuery({ owner, event, email, phone, excludeGuestId }) {
  const contactQueries = [];
  if (email) contactQueries.push({ email });
  if (phone) contactQueries.push({ phone });
  if (!contactQueries.length) return null;

  const query = { owner, event, $or: contactQueries };
  if (excludeGuestId) query._id = { $ne: excludeGuestId };
  return query;
}

function escapeCsv(value) {
  const text = value === undefined || value === null ? '' : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

function csvResponse(res, filename, rows) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(`\uFEFF${rows.map((row) => row.map(escapeCsv).join(',')).join('\n')}`);
}

function buildGuestFilters(query) {
  const filters = {};
  const search = String(query.search || '').trim();
  const status = String(query.status || '').trim();
  const communicationStatus = String(query.communicationStatus || '').trim();
  const group = String(query.group || '').trim();

  if (search) {
    const pattern = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filters.$or = [{ name: pattern }, { email: pattern }, { phone: pattern }, { group: pattern }];
  }
  if (['pending', 'confirmed', 'declined'].includes(status)) filters.status = status;
  if (['pending', 'sent', 'delivered', 'read', 'opened', 'failed', 'confirmed'].includes(communicationStatus)) filters.communicationStatus = communicationStatus;
  if (group) filters.group = group;

  return filters;
}

async function ensureGuestSecrets(guest) {
  let changed = false;
  if (!guest.invitationToken) {
    guest.invitationToken = crypto.randomBytes(16).toString('hex');
    changed = true;
  }
  if (!guest.accessPin) {
    guest.accessPin = String(crypto.randomInt(1000, 10000));
    changed = true;
  }
  if (!guest.checkInCode) {
    guest.checkInCode = crypto.randomBytes(5).toString('hex').toUpperCase();
    guest.qrCode = guest.checkInCode;
    changed = true;
  }
  if (!guest.personalizedLinkGeneratedAt) {
    guest.personalizedLinkGeneratedAt = new Date();
    changed = true;
  }
  if (changed) {
    await guest.save();
  }
}

function personalizedPublicUrl(invitation, guest) {
  const baseUrl = `${env.publicBaseUrl}/i/${invitation.slug}`;
  return guest.invitationToken ? `${baseUrl}?t=${encodeURIComponent(guest.invitationToken)}` : baseUrl;
}

async function assertWhatsAppProviderReady(media) {
  if (whatsappService.activeProvider() !== 'openwa') return;
  const session = await whatsappService.getOpenWaSessionStatus();
  if (!session.ready) {
    const error = new Error(`WhatsApp conectado pero no listo (${session.status}). Revisa OpenWA antes de enviar${media ? ' media' : ''}.`);
    error.statusCode = 503;
    error.details = { provider: 'openwa', session };
    throw error;
  }
}

function validatePassAttachment({ attachPass, media }) {
  if (!attachPass) return;
  if (media) {
    const error = new Error('El pase y otra imagen no pueden adjuntarse en el mismo mensaje. Elige solo uno.');
    error.statusCode = 400;
    throw error;
  }
  if (whatsappService.activeProvider() !== 'openwa') {
    const error = new Error('Los pases con imagen requieren OpenWA activo. Meta no admite este adjunto con la plantilla actual.');
    error.statusCode = 400;
    throw error;
  }
}

async function findDuplicateGuest({ owner, event, email, phone, excludeGuestId }) {
  const query = buildDuplicateQuery({ owner, event, email, phone, excludeGuestId });
  if (!query) return null;

  const duplicate = await Guest.findOne(query).select('_id name email phone');
  if (!duplicate) return null;

  return {
    guest: duplicate,
    field: email && duplicate.email === email ? 'email' : 'phone'
  };
}

async function requireGuestEventAccess(eventId, user, permission = 'manage_guests', select = '_id mode plan planExpiresAt') {
  return requireEventAccess({ eventId, user, permission, select });
}

async function requireGuestAccess(guestId, user, permission = 'manage_guests') {
  const guest = await Guest.findById(guestId);
  if (!guest) {
    const error = new Error('Invitado no encontrado');
    error.statusCode = 404;
    throw error;
  }

  const access = await requireGuestEventAccess(guest.event, user, permission);
  if (String(guest.owner) !== String(access.event.owner)) {
    const error = new Error('Invitado no encontrado');
    error.statusCode = 404;
    throw error;
  }

  return { guest, ...access };
}

exports.list = asyncHandler(async (req, res) => {
  const { event } = await requireGuestEventAccess(req.params.eventId, req.user);
  const guests = await Guest.find({ owner: event.owner, event: event._id, ...buildGuestFilters(req.query) }).sort('name');
  res.json({ guests });
});

exports.create = asyncHandler(async (req, res) => {
  const payload = normalizeGuestPayload(req.validated.body);
  const { event, ownerPlanUser } = await requireGuestEventAccess(payload.event, req.user);

  const duplicate = await findDuplicateGuest({
    owner: event.owner,
    event: event._id,
    email: payload.email,
    phone: payload.phone
  });
  if (duplicate) throw buildDuplicateError(duplicate.guest, duplicate.field);

  const limits = getEffectivePlanLimits(ownerPlanUser, event);
  const currentGuests = await Guest.countDocuments({ owner: event.owner, event: event._id });
  if (currentGuests >= limits.guests) {
    const error = new Error(`Tu plan permite hasta ${limits.guests} invitados por evento`);
    error.statusCode = 402;
    throw error;
  }

  let guest;
  try {
    const consent = payload.emailConsent === true && payload.email ? { emailConsentAddress: payload.email, emailConsentAt: new Date(), emailConsentBy: req.user._id } : {};
    guest = await Guest.create({ ...payload, ...consent, owner: event.owner, event: event._id });
  } catch (error) {
    throw buildDuplicateKeyError(error);
  }
  res.status(201).json({ guest });
});

exports.update = asyncHandler(async (req, res) => {
  const { guest, event } = await requireGuestAccess(req.params.id, req.user);

  const payload = normalizeGuestPayload({ ...guest.toObject(), ...req.validated.body });
  const duplicate = await findDuplicateGuest({
    owner: event.owner,
    event: guest.event,
    email: payload.email,
    phone: payload.phone,
    excludeGuestId: guest._id
  });
  if (duplicate) throw buildDuplicateError(duplicate.guest, duplicate.field);

  const changedEmail = normalizeEmail(guest.email) !== normalizeEmail(payload.email);
  if (req.validated.body.emailConsent === true && payload.email) {
    guest.emailConsentAddress = payload.email;
    guest.emailConsentAt = new Date();
    guest.emailConsentBy = req.user._id;
  } else if (changedEmail || req.validated.body.emailConsent === false) {
    guest.emailConsentAddress = undefined;
    guest.emailConsentAt = undefined;
    guest.emailConsentBy = undefined;
  }
  guest.name = payload.name;
  guest.email = payload.email;
  guest.phone = payload.phone;
  guest.group = payload.group;
  guest.roles = payload.roles || [];
  guest.tags = payload.tags || [];
  guest.relationshipLabel = payload.relationshipLabel;
  guest.visibilityGroup = payload.visibilityGroup;
  guest.tableName = payload.tableName;
  guest.seatLabel = payload.seatLabel;
  guest.companions = payload.companions || [];
  guest.allowedCompanions = payload.allowedCompanions;
  if (payload.accessPin !== undefined) guest.accessPin = payload.accessPin;
  guest.checkedIn = payload.checkedIn;
  guest.checkedInAt = payload.checkedIn ? (guest.checkedInAt || new Date()) : undefined;
  try {
    await guest.save();
  } catch (error) {
    throw buildDuplicateKeyError(error);
  }

  res.json({ guest });
});

exports.remove = asyncHandler(async (req, res) => {
  const { guest } = await requireGuestAccess(req.params.id, req.user);

  await Rsvp.updateMany({ guest: guest._id }, { $unset: { guest: '' } });
  await Guest.deleteOne({ _id: guest._id });

  logEventActivity({
    eventId: guest.event,
    actor: req.user,
    actorType: 'user',
    category: 'guest',
    action: 'guest_deleted',
    description: `Invitado eliminado: ${guest.name}`,
    metadata: { guestId: guest._id, name: guest.name }
  });

  res.json({ message: 'Invitado eliminado' });
});

exports.markCommunication = asyncHandler(async (req, res) => {
  const { guest } = await requireGuestAccess(req.params.id, req.user);

  const { communicationStatus, messageType, channel } = req.validated.body;
  guest.communicationStatus = communicationStatus;
  if (messageType) guest.lastMessageType = messageType;
  if (channel) guest.lastMessageChannel = channel;
  if (communicationStatus === 'sent') guest.lastMessageSentAt = new Date();
  await guest.save();

  res.json({ guest });
});

async function primaryInvitationForEvent(eventId, owner) {
  const published = await Invitation.findOne({ event: eventId, owner, status: 'published' }).sort('-publishedAt');
  if (published) return published;
  return Invitation.findOne({ event: eventId, owner }).sort('-createdAt');
}

function applyWhatsAppGuestStatus(guest, { status, type }) {
  guest.lastMessageType = type;
  guest.lastMessageChannel = 'whatsapp';
  if (status === 'sent') {
    guest.communicationStatus = 'sent';
    guest.lastMessageSentAt = new Date();
  } else if (status === 'delivered' || status === 'read' || status === 'failed') {
    guest.communicationStatus = status;
  }
}

function applyEmailGuestStatus(guest, { status, type, error }) {
  guest.lastMessageType = type;
  guest.lastMessageChannel = 'email';
  if (status === 'sent') {
    guest.communicationStatus = 'sent';
    guest.lastMessageSentAt = new Date();
    guest.lastMessageError = undefined;
  } else {
    guest.communicationStatus = 'failed';
    guest.lastMessageError = String(error || 'No se pudo enviar el correo').slice(0, 240);
  }
}

exports.whatsappStatus = asyncHandler(async (_req, res) => {
  const openWaSession = await whatsappService.getOpenWaSessionStatus();
  res.json({
    provider: whatsappService.activeProvider(),
    fallbackProvider: whatsappService.fallbackProvider(),
    enabled: whatsappService.isEnabled(),
    fallbackEnabled: whatsappService.isFallbackEnabled(),
    openWaConfigured: whatsappService.isOpenWaConfigured(),
    metaConfigured: whatsappService.isMetaConfigured(),
    openWaSession
  });
});

exports.whatsappPassImage = asyncHandler(async (req, res) => {
  let payload;
  try {
    payload = verifyGuestPassToken(req.params.token);
  } catch {
    const error = new Error('El enlace del pase expiró o no es válido');
    error.statusCode = 401;
    throw error;
  }

  const [guest, event] = await Promise.all([
    Guest.findById(payload.guestId),
    Event.findById(payload.eventId).populate('venue')
  ]);
  if (!guest || !event || String(guest.event) !== String(event._id) || String(guest.owner) !== String(event.owner)) {
    const error = new Error('Pase no encontrado');
    error.statusCode = 404;
    throw error;
  }
  const invitation = payload.invitationId
    ? await Invitation.findOne({ _id: payload.invitationId, event: event._id, owner: event.owner })
    : null;
  if (payload.invitationId && !invitation) {
    const error = new Error('Pase no encontrado');
    error.statusCode = 404;
    throw error;
  }

  const passData = passImageService.generatePassDataForGuest({ guest, event, invitation });
  const buffer = await passImageService.generatePassImageBuffer(passData);
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(buffer);
});

exports.sendWhatsApp = asyncHandler(async (req, res) => {
  const { guest, event, ownerPlanUser } = await requireGuestAccess(req.params.id, req.user);
  assertEffectivePlanFeature(ownerPlanUser, event, 'orchestrator', 'El orquestador de WhatsApp automatizado está disponible desde el plan Essential');
  const type = req.validated.body.messageType;
  const externalUrl = req.validated.body.externalUrl;
  const externalLinkLabel = req.validated.body.externalLinkLabel;
  const invitation = await primaryInvitationForEvent(event._id, event.owner);
  if (!invitation && event.mode !== 'external_dashboard' && type !== 'external_link') {
    const error = new Error('Crea una invitacion antes de enviar WhatsApp');
    error.statusCode = 400;
    throw error;
  }

  const EventModel = require('../models/Event');
  const fullEvent = await EventModel.findById(event._id || guest.event).populate('venue') || event;

  await ensureGuestSecrets(guest);
  const attachPass = req.validated.body.attachPass === true;
  validatePassAttachment({ attachPass, media: req.validated.body.media });
  await assertWhatsAppProviderReady(req.validated.body.media || attachPass);
  const media = attachPass
    ? buildGuestPassWhatsAppMedia({ guest, event: fullEvent, invitation })
    : await privateMedia.whatsappAttachment(req.validated.body.media, event.owner, event._id);
  const result = await whatsappService.sendMessage({
    owner: event.owner,
    guest,
    event: fullEvent,
    invitation,
    type,
    text: req.validated.body.text,
    messageBody: req.validated.body.messageBody,
    externalUrl,
    externalLinkLabel,
    media
  });
  applyWhatsAppGuestStatus(guest, { status: result.status, type });
  await guest.save();

  logEventActivity({
    eventId: event._id,
    actor: req.user,
    actorType: 'user',
    category: 'communication',
    action: 'whatsapp_sent',
    description: `Mensaje de WhatsApp (${type}) enviado a ${guest.name}`,
    metadata: { guestId: guest._id, name: guest.name, type }
  });

  res.json({ guest, messageLog: result.log, provider: result.provider, status: result.status, manualText: result.manualText });
});

exports.sendEmail = asyncHandler(async (req, res) => {
  const { guest, event } = await requireGuestAccess(req.params.id, req.user);
  if (!guest.email) {
    const error = new Error('El invitado no tiene email');
    error.statusCode = 400;
    throw error;
  }
  const type = req.validated.body.messageType || 'invitation';
  const externalUrl = req.validated.body.externalUrl;
  const externalLinkLabel = req.validated.body.externalLinkLabel;
  const customSubject = req.validated.body.customSubject;
  const attachPass = req.validated.body.attachPass === true;
  const invitation = await primaryInvitationForEvent(event._id, event.owner);
  if (!invitation && type !== 'external_link') {
    const error = new Error('Crea una invitacion antes de enviar email');
    error.statusCode = 400;
    throw error;
  }

  const EventModel = require('../models/Event');
  const fullEvent = await EventModel.findById(event._id || guest.event).populate('venue') || event;

  await ensureGuestSecrets(guest);
  try {
    let attachments;
    if (attachPass && type !== 'external_link') {
      const passData = passImageService.generatePassDataForGuest({ guest, event: fullEvent, invitation });
      const passHtml = passImageService.generateGuestPassHtml(passData);
      const passBase64 = await passImageService.generatePassImageBase64(passHtml);
      attachments = [{
        filename: `pase_${guest.name.replace(/\s+/g, '_')}.png`,
        content: Buffer.from(passBase64, 'base64'),
        contentType: 'image/png'
      }];
    }
    await emailService.sendGuestInvitationEmail({
      to: guest.email,
      guest,
      event: fullEvent,
      invitation,
      publicUrl: invitation ? personalizedPublicUrl(invitation, guest) : '',
      type,
      messageBody: req.validated.body.messageBody,
      externalUrl,
      externalLinkLabel,
      customSubject,
      attachments
    });
    applyEmailGuestStatus(guest, { status: 'sent', type });
    await guest.save();

    logEventActivity({
      eventId: event._id,
      actor: req.user,
      actorType: 'user',
      category: 'communication',
      action: 'email_sent',
      description: `Correo electrónico (${type}) enviado a ${guest.name}`,
      metadata: { guestId: guest._id, name: guest.name, type }
    });

    res.json({ guest, status: 'sent' });
  } catch (error) {
    if ([402, 429].includes(error.statusCode)) throw error;
    applyEmailGuestStatus(guest, { status: 'failed', type, error: error.message });
    await guest.save();
    throw error;
  }
});

exports.sendWhatsAppBulk = asyncHandler(async (req, res) => {
  if (!req.validated.body.confirm) {
    const error = new Error('Confirma el envio masivo antes de continuar');
    error.statusCode = 400;
    throw error;
  }
  const { event, ownerPlanUser } = await requireGuestEventAccess(req.params.eventId, req.user);
  assertEffectivePlanFeature(ownerPlanUser, event, 'campaigns', 'Las campañas y envíos masivos por WhatsApp están disponibles desde el plan Essential');
  const type = req.validated.body.messageType;
  const externalUrl = req.validated.body.externalUrl;
  const externalLinkLabel = req.validated.body.externalLinkLabel;
  const invitation = await primaryInvitationForEvent(event._id, event.owner);
  if (!invitation && event.mode !== 'external_dashboard' && type !== 'external_link') {
    const error = new Error('Crea una invitacion antes de enviar WhatsApp');
    error.statusCode = 400;
    throw error;
  }

  const EventModel = require('../models/Event');
  const fullEvent = await EventModel.findById(event._id).populate('venue') || event;

  const filters = buildGuestFilters(req.validated.body.filters || {});
  const query = { owner: event.owner, event: event._id, phone: { $exists: true, $ne: '' }, ...filters };
  if (req.validated.body.guestIds?.length) query._id = { $in: req.validated.body.guestIds };
  const guests = await Guest.find(query).sort('name').limit(200);
  const messageBody = req.validated.body.messageBody;
  const media = await privateMedia.whatsappAttachment(req.validated.body.media, event.owner, event._id);
  const attachPass = req.validated.body.attachPass === true;
  validatePassAttachment({ attachPass, media });
  if ((messageBody || type === 'external_link') && whatsappService.activeProvider() === 'meta') {
    const error = new Error(type === 'external_link'
      ? 'Meta solo permite plantillas aprobadas. Usa OpenWA o envío por correo para compartir enlaces externos.'
      : 'Meta solo permite el texto de la plantilla aprobada. Quita el texto personalizado o usa OpenWA.');
    error.statusCode = 400;
    throw error;
  }
  if ((media || attachPass) && guests.length > WHATSAPP_BULK_MEDIA_LIMIT) {
    const error = new Error(`El envio masivo con imagen/media permite maximo ${WHATSAPP_BULK_MEDIA_LIMIT} invitados por campana. Envia media solo a grupos especiales y el resto con mensaje seguro.`);
    error.statusCode = 400;
    error.details = {
      limit: WHATSAPP_BULK_MEDIA_LIMIT,
      requested: guests.length,
      recommendation: 'Usa mensaje seguro con link para la lista general.'
    };
    throw error;
  }
  await assertWhatsAppProviderReady(media || attachPass);
  const results = [];

  for (const guest of guests) {
    try {
      await ensureGuestSecrets(guest);
      const guestMedia = attachPass
        ? buildGuestPassWhatsAppMedia({ guest, event: fullEvent, invitation })
        : media;
      const result = await whatsappService.sendMessage({
        owner: event.owner,
        guest,
        event: fullEvent,
        invitation,
        type,
        messageBody,
        externalUrl,
        externalLinkLabel,
        media: guestMedia
      });
      applyWhatsAppGuestStatus(guest, { status: result.status, type });
      await guest.save();
      results.push({ guest: guest._id, status: result.status, provider: result.provider, log: result.log._id });
    } catch (error) {
      guest.communicationStatus = 'failed';
      guest.lastMessageType = type;
      guest.lastMessageChannel = 'whatsapp';
      await guest.save();
      results.push({ guest: guest._id, status: 'failed', error: error.message });
    }
  }

  res.json({
    provider: whatsappService.activeProvider(),
    requested: guests.length,
    sent: results.filter((item) => item.status === 'sent').length,
    skipped: results.filter((item) => item.status === 'skipped').length,
    failed: results.filter((item) => item.status === 'failed').length,
    results
  });
});

exports.listWhatsAppLogs = asyncHandler(async (req, res) => {
  const { event } = await requireGuestEventAccess(req.params.eventId, req.user);
  const logs = await WhatsAppMessageLog.find({ owner: event.owner, event: event._id }).sort('-createdAt').limit(100);
  res.json({ logs });
});

exports.listWhatsAppPassStatus = asyncHandler(async (req, res) => {
  const { event } = await requireGuestEventAccess(req.params.eventId, req.user);
  const guestIds = await WhatsAppMessageLog.distinct('guest', {
    owner: event.owner,
    event: event._id,
    provider: 'openwa',
    status: { $in: ['sent', 'delivered', 'read'] },
    messageId: { $exists: true, $nin: ['', null] },
    'payload.media.type': 'image',
    'payload.media.filename': /^pase-.*\.png$/
  });
  res.json({ sentGuestIds: guestIds.map(String) });
});

exports.checkIn = asyncHandler(async (req, res) => {
  const code = String(req.validated.body.code || '').trim().toUpperCase();
  const guest = await Guest.findOne({ checkInCode: code });
  if (!guest) {
    const error = new Error('Codigo de check-in no encontrado');
    error.statusCode = 404;
    throw error;
  }
  const { event } = await requireGuestEventAccess(guest.event, req.user, 'check_in');
  if (String(guest.owner) !== String(event.owner)) {
    const error = new Error('Codigo de check-in no encontrado');
    error.statusCode = 404;
    throw error;
  }

  guest.checkedIn = true;
  guest.checkedInAt = guest.checkedInAt || new Date();
  await guest.save();
  res.json({ guest });
});

exports.importGuests = asyncHandler(async (req, res) => {
  if (!req.file) {
    const error = new Error('Archivo requerido');
    error.statusCode = 400;
    throw error;
  }
  const { event, ownerPlanUser } = await requireGuestEventAccess(req.validated.body.event, req.user);

  const ext = (req.file.originalname.split('.').pop() || '').toLowerCase();
  if (!['csv', 'xlsx'].includes(ext)) {
    const error = new Error('Formato de archivo no soportado');
    error.statusCode = 400;
    throw error;
  }

  let rows = [];
  if (ext === 'csv') {
    rows = parse(req.file.buffer.toString('utf8'), { columns: true, skip_empty_lines: true, trim: true });
  } else {
    const rawResult = await readXlsxFile(req.file.buffer);
    let targetSheet = null;
    if (Array.isArray(rawResult) && rawResult.length > 0 && Array.isArray(rawResult[0]?.data)) {
      // 1. Buscar la hoja de invitados explícita
      targetSheet = rawResult.find((s) => /invitado|guest/i.test(s.sheet || s.name || ''));
      // 2. Si no se llama así, buscar la hoja que tenga encabezado con 'nombre' o 'name'
      if (!targetSheet) {
        targetSheet = rawResult.find((s) => {
          const firstRows = (s.data || []).slice(0, 5);
          return firstRows.some((row) => (row || []).some((cell) => /nombre|name/i.test(String(cell || ''))));
        });
      }
      targetSheet = targetSheet || rawResult[0];
    }

    const sheetData = targetSheet?.data || (Array.isArray(rawResult) ? rawResult : []);

    let headerRowIndex = 0;
    for (let i = 0; i < Math.min(sheetData.length, 5); i++) {
      const rowStrings = (sheetData[i] || []).map((v) => String(v || '').toLowerCase());
      if (rowStrings.some((s) => s.includes('nombre') || s.includes('name'))) {
        headerRowIndex = i;
        break;
      }
    }

    const headers = (sheetData[headerRowIndex] || []).map((header) => String(header || '').trim());
    rows = sheetData.slice(headerRowIndex + 1).map((values) => headers.reduce((item, header, index) => {
      if (header) {
        item[header] = values ? values[index] : undefined;
      }
      return item;
    }, {}));
  }

  const normalizedRows = rows.map((row, index) => ({ rowNumber: index + 2, guest: normalizeGuestRow(row, event, event.owner) }));
  const payload = normalizedRows.filter((row) => row.guest).map((row) => row.guest);
  const invalidRows = rows.length - payload.length;

  const existingGuests = await Guest.find({ owner: event.owner, event: event._id }).select('_id name email phone');
  const limits = getEffectivePlanLimits(ownerPlanUser, event);
  if (existingGuests.length >= limits.guests) {
    const error = new Error(`Tu plan permite hasta ${limits.guests} invitados por evento`);
    error.statusCode = 402;
    throw error;
  }
  const existingByEmail = new Map(existingGuests.filter((guest) => guest.email).map((guest) => [guest.email, guest]));
  const existingByPhone = new Map(existingGuests.filter((guest) => guest.phone).map((guest) => [guest.phone, guest]));
  const seenByEmail = new Map();
  const seenByPhone = new Map();
  const duplicates = [];
  const guestsToCreate = [];

  for (const row of normalizedRows) {
    if (!row.guest) continue;
    const { guest } = row;
    const emailDuplicate = guest.email && (existingByEmail.get(guest.email) || seenByEmail.get(guest.email));
    const phoneDuplicate = guest.phone && (existingByPhone.get(guest.phone) || seenByPhone.get(guest.phone));
    const duplicate = emailDuplicate || phoneDuplicate;

    if (duplicate) {
      const field = emailDuplicate ? 'email' : 'phone';
      duplicates.push({
        row: row.rowNumber,
        field,
        value: field === 'email' ? guest.email : guest.phone,
        guestName: duplicate.name
      });
      continue;
    }

    if (existingGuests.length + guestsToCreate.length >= limits.guests) {
      duplicates.push({
        row: row.rowNumber,
        field: 'plan',
        value: String(limits.guests),
        guestName: 'Limite del plan'
      });
      continue;
    }

    guestsToCreate.push(guest);
    if (guest.email) seenByEmail.set(guest.email, guest);
    if (guest.phone) seenByPhone.set(guest.phone, guest);
  }

  let guests = [];
  try {
    guests = guestsToCreate.length ? await Guest.insertMany(guestsToCreate, { ordered: false }) : [];
  } catch (error) {
    throw buildDuplicateKeyError(error);
  }
  if (guests.length > 0) {
    logEventActivity({
      eventId: event._id,
      actor: req.user,
      actorType: 'user',
      category: 'guest',
      action: 'guests_imported',
      description: `Importación masiva: ${guests.length} invitados añadidos`,
      metadata: { count: guests.length, skipped: invalidRows + duplicates.length }
    });
  }

  res.status(201).json({
    created: guests.length,
    updated: 0,
    skipped: invalidRows + duplicates.length,
    errors: invalidRows,
    imported: guests.length,
    invalidRows,
    duplicateRows: duplicates.length,
    duplicates,
    guests
  });
});

exports.exportGuests = asyncHandler(async (req, res) => {
  const { event, ownerPlanUser } = await requireGuestEventAccess(req.params.eventId, req.user);
  assertEffectivePlanFeature(ownerPlanUser, event, 'export_guests', 'La exportación de datos no está incluida en tu plan actual');

  const guests = await Guest.find({ owner: event.owner, event: event._id, ...buildGuestFilters(req.query) }).sort('name').lean();
  const rsvps = await Rsvp.find({ event: event._id, guest: { $in: guests.map((guest) => guest._id) } }).lean();
  const rsvpByGuest = new Map(rsvps.map((rsvp) => [String(rsvp.guest), rsvp]));
  const rows = [
    ['Nombre', 'Email', 'Telefono', 'Grupo', 'Mesa', 'Asiento', 'NIP', 'Acompanantes nombrados', 'Check-in', 'Codigo QR', 'Token link', 'Link generado', 'Abierta en', 'Acompanantes permitidos', 'Estado invitado', 'Seguimiento', 'Ultimo mensaje', 'Canal', 'Enviado en', 'RSVP', 'Asistentes totales', 'Acompanantes RSVP', 'Nombres acompanantes', 'Respuestas personalizadas', 'Mensaje'],
    ...guests.map((guest) => {
      const rsvp = rsvpByGuest.get(String(guest._id));
      return [
        guest.name,
        guest.email,
        guest.phone,
        guest.group || 'General',
        guest.tableName || '',
        guest.seatLabel || '',
        guest.accessPin || '',
        (guest.companions || []).map((companion) => [companion.name, companion.tableName, companion.seatLabel].filter(Boolean).join(' / ')).join('; '),
        guest.checkedIn ? 'Si' : 'No',
        guest.checkInCode || '',
        guest.invitationToken || '',
        guest.personalizedLinkGeneratedAt ? new Date(guest.personalizedLinkGeneratedAt).toISOString() : '',
        guest.invitationOpenedAt ? new Date(guest.invitationOpenedAt).toISOString() : '',
        guest.allowedCompanions || 0,
        guest.status,
        guest.communicationStatus || 'pending',
        guest.lastMessageType || '',
        guest.lastMessageChannel || '',
        guest.lastMessageSentAt ? new Date(guest.lastMessageSentAt).toISOString() : '',
        rsvp?.response || '',
        rsvp?.attendingCount || '',
        rsvp?.companions || 0,
        (rsvp?.companionNames || []).join('; '),
        (rsvp?.customAnswers || []).map((answer) => `${answer.label || answer.key}: ${answer.value ?? ''}`).join('; '),
        rsvp?.message || ''
      ];
    })
  ];

  csvResponse(res, `invitados-${event._id}.csv`, rows);
});

exports.downloadGuestPassImage = asyncHandler(async (req, res) => {
  const guest = await Guest.findById(req.params.id);
  if (!guest) {
    const error = new Error('Invitado no encontrado');
    error.statusCode = 404;
    throw error;
  }
  const { event, ownerPlanUser } = await requireGuestEventAccess(guest.event, req.user);

  const EventModel = require('../models/Event');
  const fullEvent = await EventModel.findById(guest.event).populate('venue');
  const invitation = await primaryInvitationForEvent(event._id, event.owner);

  const passData = passImageService.generatePassDataForGuest({ guest, event: fullEvent, invitation, ownerPlanUser });
  const buffer = await passImageService.generatePassImageBuffer(passData);

  const safeName = guest.name.replace(/[^a-zA-Z0-9_\-\s]/g, '').trim().replace(/\s+/g, '_') || 'Invitado';
  const filePrefix = passData.passVariant === 'standard' ? 'Pase_' : 'Pase_VIP_';
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Content-Disposition', 'attachment; filename="' + filePrefix + safeName + '.png"');
  res.send(buffer);
});

exports.downloadAllPassesZip = asyncHandler(async (req, res) => {
  const { eventId } = req.params;
  const { event, ownerPlanUser } = await requireGuestEventAccess(eventId, req.user);

  const guests = await Guest.find({ owner: event.owner, event: eventId });
  if (!guests.length) {
    const error = new Error('No hay invitados en este evento');
    error.statusCode = 404;
    throw error;
  }

  const EventModel = require('../models/Event');
  const fullEvent = await EventModel.findById(eventId).populate('venue');
  const invitation = await primaryInvitationForEvent(event._id, event.owner);

  const JSZip = require('jszip');

  const items = guests.map((guest) => {
    const passData = passImageService.generatePassDataForGuest({ guest, event: fullEvent, invitation, ownerPlanUser });
    const filePrefix = passData.passVariant === 'standard' ? 'Pase_' : 'Pase_VIP_';
    return {
      filename: filePrefix + (guest.name.replace(/[^a-zA-Z0-9_\-\s]/g, '').trim().replace(/\s+/g, '_') || 'Invitado') + '-' + guest._id + '.png',
      data: passData
    };
  });

  const images = await passImageService.generateBatchPassImages(items);
  const zip = new JSZip();
  for (const img of images) {
    zip.file(img.filename, img.buffer);
  }
  const zipBuffer = await zip.generateAsync({ type: 'nodebuffer' });

  const safeTitle = (fullEvent?.title || 'Evento').replace(/[^a-zA-Z0-9_\-\s]/g, '').trim().replace(/\s+/g, '_');
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="Pases_VIP_' + safeTitle + '.zip"');
  res.send(zipBuffer);
});
