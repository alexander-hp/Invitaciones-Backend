function resolveActivePin(invitation, guest = {}) {
  const accessScreen = {
    ...(invitation?.publishedContent?.visualDesign?.accessScreen || {}),
    ...(invitation?.publishedContent?.accessScreen || {}),
    ...(invitation?.content?.visualDesign?.accessScreen || {}),
    ...(invitation?.content?.visualDesignDraft?.accessScreen || {}),
    ...(invitation?.content?.accessScreen || {})
  };
  if (!accessScreen.requirePin) return '';
  if (accessScreen.pinMode === 'event' && String(accessScreen.eventPin || '').trim()) {
    return String(accessScreen.eventPin).trim();
  }
  return guest?.accessPin || '';
}

function replaceGuestPlaceholders(text, guest = {}, options = {}) {
  if (!text) return '';
  const pin = options.activePin !== undefined ? options.activePin : (guest.accessPin || '');
  const externalUrl = options.externalUrl || '';
  return text
    .replace(/\{\{\s*(?:nip|pin)\s*\}\}/gi, pin)
    .replace(/\{\{\s*(?:nombre|name)\s*\}\}/gi, guest.name || '')
    .replace(/\{\{\s*(?:mesa|table)\s*\}\}/gi, guest.tableName || '')
    .replace(/\{\{\s*(?:asiento|seat)\s*\}\}/gi, guest.seatLabel || '')
    .replace(/\{\{\s*(?:pases|companions)\s*\}\}/gi, String((guest.allowedCompanions || 0) + 1))
    .replace(/\{\{\s*(?:url|enlace)\s*\}\}/gi, externalUrl);
}

function customMessageRows({ guest, messageBody, links = [], activePin = '', externalUrl = '' }) {
  if (!messageBody?.trim()) return null;
  const resolvedBody = replaceGuestPlaceholders(messageBody.trim(), guest, { activePin, externalUrl });
  const hasPinInBody = activePin && (resolvedBody.includes(activePin) || /\{\{\s*(?:nip|pin)\s*\}\}/i.test(messageBody));
  const pinLine = activePin && !hasPinInBody ? `🔑 Tu NIP de acceso: ${activePin}` : '';
  return [
    `Hola ${guest?.name || 'Invitado'},`,
    resolvedBody,
    pinLine,
    ...links.filter(Boolean)
  ].filter(Boolean);
}

module.exports = { customMessageRows, replaceGuestPlaceholders, resolveActivePin };
