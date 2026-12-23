const crypto = require('crypto');
const env = require('../config/env');
const { formatEventDay } = require('../utils/eventDate');
const WhatsAppMessageLog = require('../models/WhatsAppMessageLog');
const whatsappPilot = require('./whatsappPilot');
const privateMedia = require('./privateMedia');
const { customMessageRows, personalizeExternalUrlForGuest, resolveActivePin } = require('./guestMessageBody');

const TEMPLATE_BY_TYPE = {
  invitation: 'invitation_link',
  reminder: 'rsvp_reminder',
  event_reminder: 'event_reminder',
  location_change: 'event_reminder',
  thanks: 'thank_you'
};

function activeProvider() {
  return ['meta', 'openwa'].includes(env.whatsappProvider) ? env.whatsappProvider : 'disabled';
}

function fallbackProvider() {
  const fallback = env.whatsappFallbackProvider;
  const active = activeProvider();
  return ['meta', 'openwa'].includes(fallback) && fallback !== active ? fallback : '';
}

function isMetaConfigured() {
  return Boolean(env.whatsappPhoneNumberId && env.whatsappAccessToken);
}

function isOpenWaConfigured() {
  return Boolean(env.openWaBaseUrl && env.openWaApiKey && env.openWaSessionId);
}

function isEnabled() {
  return activeProvider() !== 'disabled';
}

function isFallbackEnabled() {
  const fallback = fallbackProvider();
  if (fallback === 'meta') return isMetaConfigured();
  if (fallback === 'openwa') return isOpenWaConfigured();
  return false;
}

function normalizePhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('521') && digits.length === 13) return `52${digits.slice(3)}`;
  return digits.length === 10 ? `52${digits}` : digits;
}

function normalizeOpenWaPhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('521') && digits.length === 13) return digits;
  if (digits.startsWith('52') && digits.length === 12) return `521${digits.slice(2)}`;
  return digits.length === 10 ? `521${digits}` : digits;
}

function sameWhatsAppNumber(left, right) {
  const leftDigits = normalizeOpenWaPhone(left);
  const rightDigits = normalizeOpenWaPhone(right);
  return Boolean(leftDigits && rightDigits && leftDigits === rightDigits);
}

async function checkOpenWaNumber(phone) {
  const baseUrl = env.openWaBaseUrl.replace(/\/$/, '');
  const number = normalizeOpenWaPhone(phone);
  const response = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(env.openWaSessionId)}/contacts/check/${encodeURIComponent(number)}`, {
    headers: { 'X-API-Key': env.openWaApiKey }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data?.message || 'No se pudo validar el numero en OpenWA');
    error.statusCode = response.status;
    error.providerResponse = data;
    throw error;
  }
  if (data.exists === false) {
    const error = new Error(`El numero ${number} no existe en WhatsApp o no puede recibir mensajes.`);
    error.statusCode = 400;
    error.providerResponse = data;
    throw error;
  }
  return data.whatsappId || `${number}@c.us`;
}

async function assertOpenWaRecipient(phone) {
  const session = await getOpenWaSessionStatus();
  if (!session.ready) {
    const error = new Error(`WhatsApp conectado pero no listo (${session.status}). Revisa OpenWA antes de enviar.`);
    error.statusCode = 503;
    error.providerResponse = session;
    throw error;
  }
  if (sameWhatsAppNumber(phone, session.phone)) {
    const error = new Error('OpenWA no puede enviar mensajes al mismo numero que esta conectado como sesion. Usa un invitado con otro telefono para pruebas reales.');
    error.statusCode = 400;
    error.providerResponse = { sessionPhone: session.phone, targetPhone: normalizeOpenWaPhone(phone) };
    throw error;
  }
  return checkOpenWaNumber(phone);
}

function isOpenWaAckBug(response, data) {
  return response.status === 500 && String(data?.message || '').toLowerCase() === 'internal server error';
}

function publicInvitationUrl(invitation, guest, event) {
  if (!invitation?.slug && event?.externalPortalSlug) {
    const token = guest?.invitationToken ? `?t=${encodeURIComponent(guest.invitationToken)}` : '';
    return `${env.publicBaseUrl}/e/${event.externalPortalSlug}${token}`;
  }
  if (!invitation?.slug) return env.publicBaseUrl;
  const token = guest?.invitationToken ? `?t=${encodeURIComponent(guest.invitationToken)}` : '';
  return `${env.publicBaseUrl}/i/${invitation.slug}${token}`;
}

function messageLinks(event, invitation, guest) {
  const portalLink = publicInvitationUrl(invitation, guest, event);
  if (event?.mode !== 'external_dashboard') return [portalLink];
  return [
    event.externalSiteUrl ? `Pagina del evento: ${event.externalSiteUrl}` : '',
    `RSVP, pase y album: ${portalLink}`
  ].filter(Boolean);
}

function eventDateText(event) {
  return formatEventDay(event?.date, 'es-MX', {});
}

function eventLocationText(event) {
  return [event?.venue?.name, event?.venue?.address].filter(Boolean).join(' - ');
}

function buildText({ guest, event, invitation, type, text, messageBody, externalUrl, externalLinkLabel }) {
  const isExternalLink = type === 'external_link';
  const activePin = isExternalLink ? '' : resolveActivePin(invitation, guest);
  const resolvedExternalUrl = isExternalLink ? personalizeExternalUrlForGuest(externalUrl, guest) : externalUrl;
  const formattedExternalLink = resolvedExternalUrl
    ? (externalLinkLabel?.trim() ? `${externalLinkLabel.trim()}: ${resolvedExternalUrl}` : resolvedExternalUrl)
    : '';
  const links = isExternalLink
    ? [formattedExternalLink].filter(Boolean)
    : messageLinks(event, invitation, guest);
  const customRows = customMessageRows({ guest, messageBody, links, activePin, externalUrl: resolvedExternalUrl || '' });
  if (customRows) return customRows.join('\n\n');
  if (text) return text;
  const title = event?.title || invitation?.content?.headline || 'nuestro evento';
  const date = eventDateText(event);
  const location = eventLocationText(event);
  const pinLine = activePin ? `🔑 Tu NIP de acceso: ${activePin}` : '';

  if (isExternalLink) {
    return [
      `Hola ${guest.name}, te compartimos el siguiente enlace de ${title}:`,
      ...links
    ].filter(Boolean).join('\n\n');
  }

  if (type === 'reminder') {
    return [
      `Hola ${guest.name}, te recordamos confirmar tu asistencia a ${title}.`,
      pinLine,
      date ? `Fecha: ${date}` : '',
      ...links,
      'Tu confirmacion nos ayuda a organizar mejor el evento.'
    ].filter(Boolean).join('\n\n');
  }

  if (type === 'event_reminder' || type === 'location_change') {
    return [
      `Hola ${guest.name}, te compartimos un recordatorio para ${title}.`,
      pinLine,
      date ? `Fecha: ${date}` : '',
      location ? `Lugar: ${location}` : '',
      ...links
    ].filter(Boolean).join('\n\n');
  }

  if (type === 'thanks') {
    return [
      `Hola ${guest.name}, gracias por confirmar tu asistencia a ${title}.`,
      date ? `Nos vemos el ${date}.` : '',
      location ? `Lugar: ${location}` : '',
      'Nos encantara verte ahi.'
    ].filter(Boolean).join('\n\n');
  }

  return [
    `Hola ${guest.name}, te comparto tu invitacion digital para ${title}.`,
    pinLine,
    date ? `Fecha: ${date}` : '',
    location ? `Lugar: ${location}` : '',
    ...links,
    'Por favor confirma tu asistencia desde el enlace.'
  ].filter(Boolean).join('\n\n');
}

function buildMetaTemplatePayload({ phone, type, guest, event, invitation }) {
  const templateName = TEMPLATE_BY_TYPE[type] || TEMPLATE_BY_TYPE.invitation;
  const link = publicInvitationUrl(invitation, guest, event);
  const components = [{
    type: 'body',
    parameters: [
      { type: 'text', text: guest.name },
      { type: 'text', text: event?.title || invitation?.content?.headline || 'nuestro evento' },
      { type: 'text', text: eventDateText(event) || 'fecha por confirmar' },
      { type: 'text', text: link }
    ]
  }];

  return {
    messaging_product: 'whatsapp',
    to: phone,
    type: 'template',
    template: {
      name: templateName,
      language: { code: 'es_MX' },
      components
    }
  };
}

async function sendMeta(payload) {
  if (!env.whatsappPhoneNumberId || !env.whatsappAccessToken) {
    const error = new Error('Meta WhatsApp Cloud API no configurada');
    error.statusCode = 501;
    throw error;
  }
  const url = `https://graph.facebook.com/${env.whatsappApiVersion}/${env.whatsappPhoneNumberId}/messages`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.whatsappAccessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data?.error?.message || 'Meta WhatsApp rechazo el mensaje');
    error.statusCode = response.status;
    error.providerResponse = data;
    throw error;
  }
  return data;
}

async function sendOpenWa({ phone, text }) {
  if (!env.openWaBaseUrl || !env.openWaApiKey || !env.openWaSessionId) {
    const error = new Error('OpenWA no configurado');
    error.statusCode = 501;
    throw error;
  }
  const chatId = await assertOpenWaRecipient(phone);
  const baseUrl = env.openWaBaseUrl.replace(/\/$/, '');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), env.whatsappOpenWaTimeoutMs);
  const response = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(env.openWaSessionId)}/messages/send-text`, {
    method: 'POST',
    signal: controller.signal,
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': env.openWaApiKey
    },
    body: JSON.stringify({ chatId, text })
  }).finally(() => clearTimeout(timeout));
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (env.nodeEnv !== 'production' && isOpenWaAckBug(response, data)) {
      return {
        ackUnconfirmed: true,
        message: 'OpenWA envio el mensaje, pero fallo al devolver el acuse/messageId.',
        providerResponse: data
      };
    }
    const error = new Error(data?.message || 'OpenWA rechazo el mensaje');
    error.statusCode = response.status;
    error.providerResponse = data;
    throw error;
  }
  return data;
}

async function getOpenWaSessionStatus() {
  if (!isOpenWaConfigured()) return { configured: false, ready: false, status: 'not_configured' };
  const baseUrl = env.openWaBaseUrl.replace(/\/$/, '');
  try {
    const response = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(env.openWaSessionId)}`, {
      headers: { 'X-API-Key': env.openWaApiKey },
      signal: AbortSignal.timeout(env.whatsappOpenWaTimeoutMs)
    });
    const data = await response.json().catch(() => ({}));
    return {
      configured: true,
      ready: response.ok && data.status === 'ready',
      status: data.status || (response.ok ? 'unknown' : 'unreachable'),
      phone: data.phone,
      pushName: data.pushName
    };
  } catch (error) {
    return { configured: true, ready: false, status: 'unreachable', error: error.message };
  }
}

function openWaMediaEndpoint(mediaType) {
  return {
    image: 'send-image',
    video: 'send-video',
    audio: 'send-audio',
    document: 'send-document'
  }[mediaType];
}

async function sendOpenWaMedia({ phone, media }) {
  if (!env.openWaBaseUrl || !env.openWaApiKey || !env.openWaSessionId) {
    const error = new Error('OpenWA no configurado');
    error.statusCode = 501;
    throw error;
  }
  const endpoint = openWaMediaEndpoint(media?.type);
  if (!endpoint) {
    const error = new Error('Tipo de media WhatsApp no soportado');
    error.statusCode = 400;
    throw error;
  }
  const chatId = await assertOpenWaRecipient(phone);
  const ref = env.privateMediaEnabled && media.url ? privateMedia.parseReference(media.url) : null;
  const mediaUrl = ref && privateMedia.verifyTicket(ref.key, new URL(media.url).searchParams.get('ticket'))
    ? await privateMedia.downloadUrl(ref.key) : media.url;
  const baseUrl = env.openWaBaseUrl.replace(/\/$/, '');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), env.whatsappOpenWaTimeoutMs);
  const response = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(env.openWaSessionId)}/messages/${endpoint}`, {
    method: 'POST',
    signal: controller.signal,
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': env.openWaApiKey
    },
    body: JSON.stringify({
      chatId,
      url: mediaUrl,
      base64: media.base64,
      mimetype: media.mimetype,
      filename: media.filename,
      caption: media.caption
    })
  }).finally(() => clearTimeout(timeout));
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data?.message || 'OpenWA rechazo el archivo');
    error.statusCode = response.status;
    error.providerResponse = data;
    throw error;
  }
  return data;
}

function shouldFallbackFromOpenWa(error, normalizedMedia, messageBody, type) {
  // Never send through a second provider after an ambiguous production pilot attempt.
  if (env.nodeEnv === 'production') return false;
  if (activeProvider() !== 'openwa' || fallbackProvider() !== 'meta' || !isFallbackEnabled()) return false;
  if (normalizedMedia || messageBody || type === 'external_link') return false;
  if (error.name === 'AbortError') return true;
  if (!error.statusCode) return true;
  return error.statusCode === 501 || error.statusCode >= 500;
}

async function sendViaProvider(provider, { phone, type, guest, event, invitation, text, normalizedMedia }) {
  if (provider === 'meta') {
    if (normalizedMedia) {
      const error = new Error('Media por Meta requiere plantillas/media aprobada; usa OpenWA o configura template oficial');
      error.statusCode = 501;
      throw error;
    }
    const payload = buildMetaTemplatePayload({ phone, type, guest, event, invitation });
    return {
      payload: { templateName: TEMPLATE_BY_TYPE[type] || TEMPLATE_BY_TYPE.invitation, to: phone },
      providerResponse: await sendMeta(payload)
    };
  }

  const payload = normalizedMedia ? { phone, media: normalizedMedia } : { phone, text };
  return {
    payload: { chatId: `${normalizeOpenWaPhone(phone)}@c.us`, media: normalizedMedia ? { type: normalizedMedia.type, url: privateMedia.canonicalize(normalizedMedia.url), filename: normalizedMedia.filename } : undefined },
    providerResponse: normalizedMedia ? await sendOpenWaMedia(payload) : await sendOpenWa(payload)
  };
}

function normalizeMedia(media, fallbackCaption) {
  if (!media) return undefined;
  const normalized = {
    type: media.type,
    url: media.url ? String(media.url).trim() : undefined,
    base64: media.base64 ? String(media.base64).trim() : undefined,
    mimetype: media.mimetype ? String(media.mimetype).trim() : undefined,
    filename: media.filename ? String(media.filename).trim() : undefined,
    caption: media.caption ? String(media.caption).trim() : fallbackCaption
  };
  if (!normalized.url && !normalized.base64) {
    const error = new Error('El archivo WhatsApp requiere url o base64');
    error.statusCode = 400;
    throw error;
  }
  if (normalized.base64 && !normalized.mimetype) {
    const error = new Error('El archivo WhatsApp en base64 requiere mimetype');
    error.statusCode = 400;
    throw error;
  }
  return normalized;
}

async function sendMessage({ owner, guest, event, invitation, type = 'invitation', text, messageBody, externalUrl, externalLinkLabel, media }) {
  const provider = activeProvider();
  if (provider === 'meta' && (messageBody || type === 'external_link')) {
    const error = new Error(type === 'external_link'
      ? 'Meta solo permite plantillas aprobadas. Usa OpenWA o envío por correo para compartir enlaces externos.'
      : 'Meta solo permite el texto de la plantilla aprobada. Quita el texto personalizado o usa OpenWA.');
    error.statusCode = 400;
    throw error;
  }
  const phone = normalizePhone(guest.phone);
  const finalText = buildText({ guest, event, invitation, type, text, messageBody, externalUrl, externalLinkLabel });
  const normalizedMedia = normalizeMedia(media, finalText);
  const templateName = provider === 'meta' ? (TEMPLATE_BY_TYPE[type] || TEMPLATE_BY_TYPE.invitation) : undefined;
  const log = await WhatsAppMessageLog.create({
    owner,
    event: event?._id || event,
    invitation: invitation?._id || invitation,
    guest: guest?._id || guest,
    provider,
    type,
    phone,
    textPreview: finalText.slice(0, 500),
    templateName,
    payload: normalizedMedia ? { media: { type: normalizedMedia.type, url: privateMedia.canonicalize(normalizedMedia.url), filename: normalizedMedia.filename } } : undefined,
    status: provider === 'disabled' ? 'skipped' : 'pending'
  });

  if (!phone) {
    log.status = 'failed';
    log.error = 'Invitado sin telefono';
    log.failedAt = new Date();
    await log.save();
    return { log, provider, status: log.status, manualText: finalText };
  }

  if (provider === 'disabled') {
    return { log, provider, status: 'skipped', manualText: finalText };
  }

  try {
    await whatsappPilot.reserve({ phone, normalizePhone });
    let finalProvider = provider;
    let sendResult;
    try {
      sendResult = await sendViaProvider(provider, { phone, type, guest, event, invitation, text: finalText, normalizedMedia });
    } catch (error) {
      if (!shouldFallbackFromOpenWa(error, normalizedMedia, messageBody, type)) throw error;
      log.fallbackFrom = 'openwa';
      log.fallbackError = error.message;
      finalProvider = 'meta';
      sendResult = await sendViaProvider('meta', { phone, type, guest, event, invitation, text: finalText, normalizedMedia });
    }
    const providerResponse = sendResult.providerResponse;
    const messageId = providerResponse?.messages?.[0]?.id
      || providerResponse?.data?.messageId
      || providerResponse?.data?.id
      || providerResponse?.id
      || providerResponse?.messageId;
    if (finalProvider === 'openwa' && !messageId) {
      const error = new Error('OpenWA no devolvio un identificador para el mensaje; verifica el chat antes de reintentar.');
      error.statusCode = 502;
      error.providerResponse = providerResponse;
      throw error;
    }
    log.provider = finalProvider;
    log.templateName = finalProvider === 'meta' ? (TEMPLATE_BY_TYPE[type] || TEMPLATE_BY_TYPE.invitation) : undefined;
    log.payload = sendResult.payload;
    log.providerResponse = providerResponse;
    log.messageId = messageId;
    log.status = 'sent';
    log.sentAt = new Date();
    await log.save();
    return { log, provider: finalProvider, status: 'sent', messageId };
  } catch (error) {
    log.status = 'failed';
    log.error = error.message;
    log.providerResponse = error.providerResponse;
    log.failedAt = new Date();
    await log.save();
    throw error;
  }
}

async function updateMessageStatus({ provider, messageId, status, payload }) {
  if (!messageId) return null;
  const allowedStatus = ['sent', 'delivered', 'read', 'failed'].includes(status) ? status : 'sent';
  const update = {
    status: allowedStatus,
    providerResponse: payload
  };
  if (allowedStatus === 'delivered') update.deliveredAt = new Date();
  if (allowedStatus === 'read') update.readAt = new Date();
  if (allowedStatus === 'failed') update.failedAt = new Date();
  return WhatsAppMessageLog.findOneAndUpdate({ provider, messageId }, update, { new: true });
}

function verifyMetaSignature(req) {
  if (!env.whatsappAppSecret) return env.nodeEnv !== 'production';
  const signature = req.get('x-hub-signature-256');
  if (!signature || !req.rawBody) return false;
  const expected = `sha256=${crypto.createHmac('sha256', env.whatsappAppSecret).update(req.rawBody).digest('hex')}`;
  if (!/^sha256=[a-f0-9]{64}$/.test(signature)) return false;
  return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}

function verifyOpenWaWebhook(req) {
  if (!env.openWaWebhookSecret) return env.nodeEnv !== 'production';
  const supplied = req.get('X-Webhook-Token');
  if (!supplied) return false;
  const actual = Buffer.from(supplied);
  const expected = Buffer.from(env.openWaWebhookSecret);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

module.exports = {
  activeProvider,
  fallbackProvider,
  isEnabled,
  isFallbackEnabled,
  isMetaConfigured,
  isOpenWaConfigured,
  normalizePhone,
  normalizeOpenWaPhone,
  publicInvitationUrl,
  buildText,
  buildMetaTemplatePayload,
  getOpenWaSessionStatus,
  sendMessage,
  updateMessageStatus,
  verifyMetaSignature,
  verifyOpenWaWebhook
};
