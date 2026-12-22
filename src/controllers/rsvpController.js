const Invitation = require('../models/Invitation');
const Event = require('../models/Event');
const Guest = require('../models/Guest');
const Rsvp = require('../models/Rsvp');
const RsvpActivity = require('../models/RsvpActivity');
const { logEventActivity } = require('../services/eventLogService');
const emailService = require('../services/emailService');
const { assertEffectivePlanFeature } = require('../config/plans');
const asyncHandler = require('../utils/asyncHandler');
const { requireEventAccess } = require('../utils/eventAccess');
const { verifyGuestSessionForEvent } = require('../utils/guestSession');
const { withInvitationRsvpWrite, assertInvitationCapacity } = require('../services/rsvpCapacity');

function normalizeEmail(email) {
  return email ? email.toLowerCase().trim() : '';
}

function normalizePhoneDigits(value) {
  return value ? String(value).replace(/\D/g, '') : '';
}

function payloadPhoneDigits(payload) {
  return normalizePhoneDigits(payload.phone || [payload.phoneCountryCode, payload.phoneNationalNumber].filter(Boolean).join(''));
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

function normalizePhone({ phone, phoneCountryCode, phoneNationalNumber }) {
  if (phone && !phoneCountryCode && !phoneNationalNumber) {
    const nationalNumber = normalizePhoneDigits(phone);
    return {
      phoneNationalNumber: nationalNumber,
      phoneE164: nationalNumber,
      phoneVerified: false,
      phoneVerificationStatus: 'not_started'
    };
  }
  if (!phoneCountryCode || !phoneNationalNumber) return {};
  const countryCode = phoneCountryCode.trim();
  const nationalNumber = phoneNationalNumber.replace(/\D/g, '');
  return {
    phoneCountryCode: countryCode,
    phoneNationalNumber: nationalNumber,
    phoneE164: `${countryCode}${nationalNumber}`,
    phoneVerified: false,
    phoneVerificationStatus: 'not_started'
  };
}

function getRsvpSettings(invitation) {
  const raw = invitation.rsvpSettings || {};
  return {
    deadline: raw.deadline,
    allowMaybe: raw.allowMaybe !== false,
    allowChangesUntilDeadline: raw.allowChangesUntilDeadline !== false,
    declineRequiresConfirmation: raw.declineRequiresConfirmation !== false,
    reminderDaysBeforeDeadline: raw.reminderDaysBeforeDeadline ?? 3,
    identityMethods: raw.identityMethods?.length ? raw.identityMethods : ['email', 'phone'],
    allowCompanionsDefault: raw.allowCompanionsDefault === true,
    defaultAllowedCompanions: Number(raw.defaultAllowedCompanions || 0),
    maxAttendees: raw.maxAttendees ? Number(raw.maxAttendees) : undefined,
    allowedGuestIds: (raw.allowedGuestIds || []).map(String),
    allowedRoles: (raw.allowedRoles || []).map((value) => String(value || '').toLowerCase().trim()).filter(Boolean),
    allowedGroups: (raw.allowedGroups || []).map((value) => String(value || '').trim()).filter(Boolean),
    allowedEmails: (raw.allowedEmails || []).map(normalizeEmail).filter(Boolean),
    allowedPhones: (raw.allowedPhones || []).map(normalizePhoneDigits).filter(Boolean),
    customQuestions: raw.customQuestions || []
  };
}

function snapshotRsvp(rsvp) {
  if (!rsvp) return undefined;
  return {
    response: rsvp.response,
    companions: rsvp.companions,
    companionNames: rsvp.companionNames,
    attendingCount: rsvp.attendingCount,
    customAnswers: rsvp.customAnswers,
    message: rsvp.message,
    email: rsvp.email,
    phoneCountryCode: rsvp.phoneCountryCode,
    phoneNationalNumber: rsvp.phoneNationalNumber,
    phoneE164: rsvp.phoneE164,
    phoneVerificationStatus: rsvp.phoneVerificationStatus
  };
}

async function createRsvpActivity({ invitation, guest, rsvp, action, previous, next, metadata }) {
  const targetEventId = invitation?.event || rsvp?.event || guest?.event;
  const guestName = guest?.name || rsvp?.name || 'Invitado';
  let friendlyDesc = `RSVP (${action}): ${guestName}`;
  if (action === 'confirmed') friendlyDesc = `Asistencia confirmada por ${guestName}${rsvp?.attendingCount ? ' (' + rsvp.attendingCount + ' personas)' : ''}`;
  else if (action === 'declined') friendlyDesc = `Asistencia declinada por ${guestName}`;
  else if (action === 'maybe') friendlyDesc = `Respuesta tentativa (tal vez) de ${guestName}`;
  else if (action === 'updated') friendlyDesc = `Respuesta RSVP modificada por ${guestName}`;

  if (targetEventId) {
    logEventActivity({
      eventId: targetEventId,
      actorType: 'guest',
      category: 'rsvp',
      action: `rsvp_${action}`,
      description: friendlyDesc,
      metadata: { guestId: guest?._id, rsvpId: rsvp?._id, guestName, action, metadata }
    });
  }
  await RsvpActivity.create({
    invitation: invitation?._id,
    event: invitation?.event || rsvp?.event || guest?.event,
    guest: guest?._id,
    rsvp: rsvp?._id,
    actorType: 'guest',
    action,
    previous,
    next,
    metadata
  });
}

function assertResponseAllowed(payload, settings) {
  if (payload.response === 'maybe' && !settings.allowMaybe) {
    const error = new Error('La opcion No estoy seguro no esta habilitada para esta invitacion');
    error.statusCode = 400;
    throw error;
  }
  if (payload.response === 'declined' && settings.declineRequiresConfirmation && !payload.declineConfirmed) {
    const error = new Error('Confirma que no asistiras antes de enviar tu respuesta');
    error.statusCode = 400;
    throw error;
  }
}

function assertCustomAnswers(payload, settings) {
  const questions = settings.customQuestions || [];
  if (!questions.length) return;
  const answersByKey = new Map((payload.customAnswers || []).map((answer) => [answer.key, answer]));

  for (const question of questions) {
    const key = question.key || question.label;
    const answer = answersByKey.get(key);
    if (question.required && (answer?.value === undefined || answer?.value === null || answer?.value === '')) {
      const error = new Error(`La pregunta "${question.label}" es obligatoria`);
      error.statusCode = 400;
      throw error;
    }
    if (question.type === 'select' && answer?.value && question.options?.length && !question.options.includes(String(answer.value))) {
      const error = new Error(`Respuesta invalida para "${question.label}"`);
      error.statusCode = 400;
      throw error;
    }
  }
}

function buildRsvpData({ invitation, guest, payload, emailNormalized }) {
  const isFinalAttendance = payload.response === 'confirmed';
  const companionNames = isFinalAttendance
    ? (payload.companionNames || []).map((name) => String(name || '').trim()).filter(Boolean)
    : [];
  const companions = isFinalAttendance ? Number(payload.companions || companionNames.length || 0) : 0;
  return {
    invitation: invitation._id,
    event: invitation.event,
    guest: guest?._id,
    name: guest?.name || payload.name,
    email: guest?.email || payload.email,
    emailNormalized: guest?.email ? normalizeEmail(guest.email) : emailNormalized,
    response: payload.response,
    companions,
    companionNames,
    attendingCount: isFinalAttendance ? 1 + companions : 0,
    customAnswers: [
      ...(payload.customAnswers || []),
      ...['mealPreference', 'dietaryRestrictions', 'menuSelection']
        .filter((key) => payload[key])
        .map((key) => ({ key, value: payload[key] }))
    ],
    message: payload.message,
    ...normalizePhone(payload)
  };
}

async function findExistingRsvp(invitation, guest, emailNormalized, phoneE164, session = null) {
  if (guest) {
    const byGuest = await Rsvp.findOne({ event: invitation.event, invitation: invitation._id, guest: guest._id }).session(session);
    if (byGuest) return byGuest;
  }
  if (emailNormalized) {
    const byEmail = await Rsvp.findOne({ event: invitation.event, invitation: invitation._id, emailNormalized }).session(session);
    if (byEmail) return byEmail;
  }
  if (phoneE164) {
    return Rsvp.findOne({ invitation: invitation._id, phoneE164 }).session(session);
  }
  return null;
}

async function findExistingEventRsvp(event, guest, emailNormalized) {
  if (guest) {
    const byGuest = await Rsvp.findOne({ event: event._id, invitation: null, guest: guest._id });
    if (byGuest) return byGuest;
  }
  if (emailNormalized) {
    return Rsvp.findOne({ event: event._id, invitation: null, emailNormalized });
  }
  return null;
}

async function updateGuestStatus(guest, response, session = null) {
  if (!guest) return;
  const status = response === 'maybe' ? 'pending' : response;
  const update = { status };
  if (response === 'confirmed') update.communicationStatus = 'confirmed';
  await Guest.findByIdAndUpdate(guest._id, update, { session });
}

async function saveRsvp({ rsvpData, settings, existingRsvp, session }) {
  let rsvp;
  let statusCode = 201;
  let previousSnapshot;

  if (existingRsvp) {
    if (!settings.allowChangesUntilDeadline) {
      const error = new Error('Ya existe una respuesta para esta invitacion');
      error.statusCode = 409;
      throw error;
    }
    previousSnapshot = snapshotRsvp(existingRsvp);
    Object.assign(existingRsvp, rsvpData);
    rsvp = await existingRsvp.save({ session });
    statusCode = 200;
    return { rsvp, statusCode, previousSnapshot };
  }

  try {
    [rsvp] = await Rsvp.create([rsvpData], { session });
    return { rsvp, statusCode, previousSnapshot };
  } catch (error) {
    if (error?.code !== 11000) throw error;
    throw Object.assign(new Error('Ya existe una respuesta para esta invitacion'), { statusCode: 409 });
  }
}

async function saveEventRsvp({ event, guest, emailNormalized, rsvpData }) {
  const existingRsvp = await findExistingEventRsvp(event, guest, emailNormalized);
  let rsvp;
  let statusCode = 201;
  let previousSnapshot;

  if (existingRsvp) {
    previousSnapshot = snapshotRsvp(existingRsvp);
    Object.assign(existingRsvp, rsvpData);
    rsvp = await existingRsvp.save();
    return { rsvp, statusCode: 200, previousSnapshot };
  }

  try {
    rsvp = await Rsvp.create(rsvpData);
    return { rsvp, statusCode, previousSnapshot };
  } catch (error) {
    if (error?.code !== 11000) throw error;
    const duplicate = await findExistingEventRsvp(event, guest, emailNormalized);
    if (!duplicate) throw error;
    previousSnapshot = snapshotRsvp(duplicate);
    Object.assign(duplicate, rsvpData);
    rsvp = await duplicate.save();
    statusCode = 200;
    return { rsvp, statusCode, previousSnapshot };
  }
}

async function findGuestByIdentity(eventId, payload, emailNormalized, phoneDigits) {
  if (payload.guest) {
    const guest = await Guest.findOne({ _id: payload.guest, event: eventId });
    if (!guest) {
      const error = new Error('Invitado no pertenece a esta invitacion');
      error.statusCode = 400;
      throw error;
    }
    return guest;
  }
  if (emailNormalized) {
    const guest = await Guest.findOne({ event: eventId, email: emailNormalized });
    if (guest) return guest;
  }
  if (!phoneDigits) return null;
  const candidates = await Guest.find({ event: eventId, phone: { $exists: true, $ne: '' } });
  return candidates.find((guest) => {
    const stored = normalizePhoneDigits(guest.phone);
    return stored && (stored.endsWith(phoneDigits) || phoneDigits.endsWith(stored));
  }) || null;
}

function assertIdentityAllowed(emailNormalized, phoneDigits, settings) {
  const acceptsEmail = settings.identityMethods.includes('email');
  const acceptsPhone = settings.identityMethods.includes('phone');
  if ((emailNormalized && acceptsEmail) || (phoneDigits && acceptsPhone)) return;
  const required = [acceptsEmail ? 'correo' : '', acceptsPhone ? 'telefono' : ''].filter(Boolean).join(' o ');
  const error = new Error(`Para confirmar esta invitacion necesitas ${required}`);
  error.statusCode = 400;
  throw error;
}

function guestMatchesSpecificRules(guest, settings) {
  if (!guest) return false;
  if (settings.allowedGuestIds.includes(String(guest._id))) return true;
  const email = normalizeEmail(guest.email);
  const phone = normalizePhoneDigits(guest.phone);
  const roles = (guest.roles || []).map((value) => String(value || '').toLowerCase().trim());
  const groups = [guest.group, guest.visibilityGroup].map((value) => String(value || '').trim()).filter(Boolean);
  return (
    (email && settings.allowedEmails.includes(email)) ||
    (phone.length >= 10 && settings.allowedPhones.some((allowed) => allowed.length >= 10 && phone.slice(-10) === allowed.slice(-10))) ||
    roles.some((role) => settings.allowedRoles.includes(role)) ||
    groups.some((group) => settings.allowedGroups.includes(group))
  );
}

function allowedCompanionsFor(guest, settings) {
  if (guest && Number(guest.allowedCompanions || 0) > 0) return Number(guest.allowedCompanions || 0);
  return settings.allowCompanionsDefault ? Number(settings.defaultAllowedCompanions || 0) : 0;
}

exports.submitPublic = asyncHandler(async (req, res) => {
  const payload = req.validated.body;
  const invitation = await Invitation.findOne({ slug: req.params.slug, status: 'published' }).populate('owner', 'email name');
  if (!invitation) {
    const error = new Error('Invitacion no disponible');
    error.statusCode = 404;
    throw error;
  }

  const accessMode = invitation.accessMode || 'open';
  const settings = getRsvpSettings(invitation);
  const emailNormalized = normalizeEmail(payload.email);
  const phoneDigits = payloadPhoneDigits(payload);

  if (settings.deadline && new Date(settings.deadline) < new Date()) {
    await createRsvpActivity({ invitation, action: 'blocked_deadline', metadata: { email: emailNormalized } });
    const error = new Error('La fecha limite para responder esta vencida');
    error.statusCode = 409;
    throw error;
  }
  assertResponseAllowed(payload, settings);
  assertCustomAnswers(payload, settings);

  assertIdentityAllowed(emailNormalized, phoneDigits, settings);

  const guest = await findGuestByIdentity(invitation.event, payload, emailNormalized, phoneDigits);
  const privateAccess = accessMode === 'guest_list' || accessMode === 'specific_users';
  if (privateAccess && !guest) {
    const error = new Error('Invitado no autorizado para esta invitacion');
    error.statusCode = 403;
    throw error;
  }
  if (accessMode === 'specific_users' && !guestMatchesSpecificRules(guest, settings)) {
    const error = new Error('Esta invitacion esta disponible solo para usuarios especificos');
    error.statusCode = 403;
    throw error;
  }
  if (privateAccess) {
    const session = await verifyGuestSessionForEvent(req, invitation.event, invitation.slug);
    if (String(session.guest._id) !== String(guest._id)) {
      const error = new Error('El pase no corresponde a este invitado');
      error.statusCode = 403;
      throw error;
    }
  }

  const requestedCompanions = Number(payload.companions || (payload.companionNames || []).filter(Boolean).length || 0);
  const allowedCompanions = allowedCompanionsFor(guest, settings);
  if (payload.response === 'confirmed' && requestedCompanions > allowedCompanions) {
    await createRsvpActivity({
      invitation,
      guest,
      action: 'blocked_capacity',
      metadata: { companions: requestedCompanions, allowedCompanions }
    });
    const error = new Error('El numero de acompanantes excede lo permitido');
    error.statusCode = 400;
    throw error;
  }

  const rsvpData = buildRsvpData({ invitation, guest, payload, emailNormalized });
  const { rsvp, statusCode, previousSnapshot } = await withInvitationRsvpWrite(invitation._id, async (fresh, session) => {
    const current = getRsvpSettings(fresh);
    if (current.deadline && new Date(current.deadline) < new Date()) {
      throw Object.assign(new Error('La fecha limite para responder esta vencida'), { statusCode: 409 });
    }
    assertResponseAllowed(payload, current);
    assertCustomAnswers(payload, current);
    assertIdentityAllowed(emailNormalized, phoneDigits, current);
    if ((fresh.accessMode === 'guest_list' || fresh.accessMode === 'specific_users') && !privateAccess) {
      throw Object.assign(new Error('Vuelve a identificarte para confirmar'), { statusCode: 401 });
    }
    if (fresh.accessMode === 'specific_users' && !guestMatchesSpecificRules(guest, current)) {
      throw Object.assign(new Error('Invitado no autorizado para esta invitacion'), { statusCode: 403 });
    }
    if (payload.response === 'confirmed' && requestedCompanions > allowedCompanionsFor(guest, current)) {
      throw Object.assign(new Error('El numero de acompanantes excede lo permitido'), { statusCode: 400 });
    }
    const existingRsvp = await findExistingRsvp(fresh, guest, emailNormalized, rsvpData.phoneE164, session);
    await assertInvitationCapacity(fresh, existingRsvp, rsvpData.attendingCount, session);
    const saved = await saveRsvp({ rsvpData, settings: current, existingRsvp, session });
    await updateGuestStatus(guest, payload.response, session);
    return saved;
  });

  await createRsvpActivity({
    invitation,
    guest,
    rsvp,
    action: statusCode === 200 ? 'updated' : payload.response,
    previous: previousSnapshot,
    next: snapshotRsvp(rsvp),
    metadata: { updated: statusCode === 200 }
  });

  if (invitation.owner?.email) {
    try {
      await emailService.sendRsvpNotification({ to: invitation.owner.email, invitation, rsvp });
    } catch (error) {
      console.warn('RSVP notification email failed:', error.message);
    }
  }

  res.status(statusCode).json({ rsvp, updated: statusCode === 200 });
});

exports.submitPublicEvent = asyncHandler(async (req, res) => {
  const payload = req.validated.body;
  const event = await Event.findOne({
    externalPortalSlug: req.params.portalSlug,
    mode: 'external_dashboard',
    externalPortalEnabled: { $ne: false },
    'externalPortalSettings.rsvpEnabled': { $ne: false }
  });
  if (!event) {
    const error = new Error('Portal RSVP no disponible');
    error.statusCode = 404;
    throw error;
  }

  const { guest } = await verifyGuestSessionForEvent(req, event, event.externalPortalSlug);
  const emailNormalized = normalizeEmail(guest.email);
  if (payload.guest && payload.guest !== String(guest._id)) {
    const error = new Error('Invitado no autorizado para este evento');
    error.statusCode = 403;
    throw error;
  }

  const requestedCompanions = Number(payload.companions || (payload.companionNames || []).filter(Boolean).length || 0);
  if (payload.response === 'confirmed' && requestedCompanions > guest.allowedCompanions) {
    const error = new Error('El numero de acompanantes excede lo permitido');
    error.statusCode = 400;
    throw error;
  }

  const isFinalAttendance = payload.response === 'confirmed';
  const companionNames = isFinalAttendance
    ? (payload.companionNames || []).map((name) => String(name || '').trim()).filter(Boolean)
    : [];
  const rsvpData = {
    event: event._id,
    guest: guest._id,
    name: guest.name || payload.name,
    email: guest.email,
    emailNormalized: guest.email ? normalizeEmail(guest.email) : emailNormalized,
    response: payload.response,
    companions: isFinalAttendance ? Number(payload.companions || companionNames.length || 0) : 0,
    companionNames,
    attendingCount: isFinalAttendance ? 1 + Number(payload.companions || companionNames.length || 0) : 0,
    customAnswers: Array.isArray(payload.customAnswers) ? payload.customAnswers : [],
    message: payload.message,
    ...normalizePhone(payload)
  };

  const { rsvp, statusCode, previousSnapshot } = await saveEventRsvp({ event, guest, emailNormalized, rsvpData });
  await createRsvpActivity({
    guest,
    rsvp,
    action: statusCode === 200 ? 'updated' : payload.response,
    previous: previousSnapshot,
    next: snapshotRsvp(rsvp),
    metadata: { portalSlug: event.externalPortalSlug, updated: statusCode === 200 }
  });
  await updateGuestStatus(guest, payload.response);
  res.status(statusCode).json({ rsvp, updated: statusCode === 200 });
});

exports.updateOwnInvitation = asyncHandler(async (req, res) => {
  const payload = req.validated.body;
  const invitation = await Invitation.findOne({ slug: req.params.slug, status: 'published' });
  if (!invitation) {
    const error = new Error('Invitacion no disponible'); error.statusCode = 404; throw error;
  }
  const event = await Event.findById(invitation.event).select('_id');
  const { guest } = await verifyGuestSessionForEvent(req, event, invitation.slug);
  const settings = getRsvpSettings(invitation);
  if (settings.deadline && new Date(settings.deadline) < new Date()) {
    const error = new Error('La fecha limite para responder esta vencida'); error.statusCode = 409; throw error;
  }
  assertResponseAllowed(payload, settings);
  const requestedCompanions = Number(payload.companions || (payload.companionNames || []).filter(Boolean).length || 0);
  const allowedCompanions = allowedCompanionsFor(guest, settings);
  if (payload.response === 'confirmed' && requestedCompanions > allowedCompanions) {
    const error = new Error('El numero de acompanantes excede lo permitido'); error.statusCode = 400; throw error;
  }
  const { existing, rsvp, previousSnapshot } = await withInvitationRsvpWrite(invitation._id, async (fresh, session) => {
    const current = getRsvpSettings(fresh);
    if (current.deadline && new Date(current.deadline) < new Date()) {
      throw Object.assign(new Error('La fecha limite para responder esta vencida'), { statusCode: 409 });
    }
    assertResponseAllowed(payload, current);
    if (payload.response === 'confirmed' && requestedCompanions > allowedCompanionsFor(guest, current)) {
      throw Object.assign(new Error('El numero de acompanantes excede lo permitido'), { statusCode: 400 });
    }
    const existing = await findExistingRsvp(fresh, guest, normalizeEmail(guest.email), undefined, session);
    if (existing && !current.allowChangesUntilDeadline) {
      throw Object.assign(new Error('Esta invitacion no permite cambiar la respuesta'), { statusCode: 409 });
    }
    const rsvpData = buildRsvpData({ invitation: fresh, guest, payload, emailNormalized: normalizeEmail(guest.email) });
    if (existing && payload.customAnswers === undefined) rsvpData.customAnswers = existing.customAnswers || [];
    assertCustomAnswers({ ...payload, customAnswers: rsvpData.customAnswers }, current);
    await assertInvitationCapacity(fresh, existing, rsvpData.attendingCount, session);
    const previousSnapshot = snapshotRsvp(existing);
    const result = await saveRsvp({ rsvpData, settings: current, existingRsvp: existing, session });
    await updateGuestStatus(guest, payload.response, session);
    return { existing: Boolean(existing), rsvp: result.rsvp, previousSnapshot };
  });
  await createRsvpActivity({
    invitation,
    guest,
    rsvp,
    action: existing ? 'updated' : payload.response,
    previous: previousSnapshot,
    next: snapshotRsvp(rsvp),
    metadata: { source: 'guest_activity_center' }
  });
  res.json({ rsvp, updated: Boolean(existing) });
});

exports.listByEvent = asyncHandler(async (req, res) => {
  const { event } = await requireEventAccess({ eventId: req.params.eventId, user: req.user, permission: 'manage_guests', select: '_id' });
  const rsvps = await Rsvp.find({ event: req.params.eventId }).sort('-createdAt');
  res.json({ rsvps });
});

exports.exportByEvent = asyncHandler(async (req, res) => {
  const { event, ownerPlanUser } = await requireEventAccess({ eventId: req.params.eventId, user: req.user, permission: 'manage_guests', select: '_id plan planExpiresAt' });
  assertEffectivePlanFeature(ownerPlanUser, event, 'export_guests', 'La exportación de RSVP no está incluida en tu plan actual');

  const rsvps = await Rsvp.find({ event: event._id }).sort('-createdAt').lean();
  const rows = [
    ['Nombre', 'Email', 'Telefono', 'Respuesta', 'Asistentes totales', 'Acompanantes', 'Nombres acompanantes', 'Respuestas personalizadas', 'Mensaje', 'Fecha'],
    ...rsvps.map((rsvp) => [
      rsvp.name,
      rsvp.email,
      rsvp.phoneE164,
      rsvp.response,
      rsvp.attendingCount || (rsvp.response === 'confirmed' ? 1 + Number(rsvp.companions || 0) : 0),
      rsvp.companions || 0,
      (rsvp.companionNames || []).join('; '),
      (rsvp.customAnswers || []).map((answer) => `${answer.label || answer.key}: ${answer.value ?? ''}`).join('; '),
      rsvp.message || '',
      rsvp.createdAt ? new Date(rsvp.createdAt).toISOString() : ''
    ])
  ];

  csvResponse(res, `rsvps-${event._id}.csv`, rows);
});
