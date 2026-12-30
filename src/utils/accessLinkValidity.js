const MS_PER_DAY = 24 * 60 * 60 * 1000;
const MIN_ACCESS_DAYS = 1;
const MAX_ACCESS_DAYS = 365;
const POST_EVENT_GRACE_DAYS = 7;

function toValidDate(value) {
  if (!value) return null;
  const parsed = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Normalizes an event date to the end of that calendar day in UTC (23:59:59.999Z)
 * plus a safety buffer so timezone offsets (e.g. UTC-6) never expire a link
 * before the event finishes locally.
 */
function endOfEventDayUtc(eventDate) {
  const d = toValidDate(eventDate);
  if (!d) return null;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 23, 59, 59, 999));
}

function computeAccessLinkExpiresAt({
  now = new Date(),
  days,
  explicitExpiresAt,
  eventDate,
  planExpiresAt,
  role
} = {}) {
  const nowDate = toValidDate(now) || new Date();

  const explicitDate = toValidDate(explicitExpiresAt);
  if (explicitDate) {
    return new Date(Math.min(explicitDate.getTime(), nowDate.getTime() + MAX_ACCESS_DAYS * MS_PER_DAY));
  }

  const hasExplicitDays = days !== undefined && days !== null && days !== '';
  const defaultDays = role === 'guest_portal' ? 30 : 7;
  const clampedDays = Math.min(MAX_ACCESS_DAYS, Math.max(MIN_ACCESS_DAYS, Number(hasExplicitDays ? days : defaultDays) || defaultDays));
  let expiresAt = new Date(nowDate.getTime() + clampedDays * MS_PER_DAY);

  // For future events, avoid expiring guest_portal links before the event happens
  // when using the default duration (no explicit short override).
  const eventEnd = endOfEventDayUtc(eventDate);
  if (eventEnd && eventEnd.getTime() > nowDate.getTime() && (!hasExplicitDays || role === 'guest_portal')) {
    const minCoverage = new Date(eventEnd.getTime() + POST_EVENT_GRACE_DAYS * MS_PER_DAY);
    const maxAllowed = new Date(nowDate.getTime() + MAX_ACCESS_DAYS * MS_PER_DAY);
    const targetCoverage = minCoverage.getTime() > maxAllowed.getTime() ? maxAllowed : minCoverage;
    if (!hasExplicitDays && targetCoverage.getTime() > expiresAt.getTime()) {
      expiresAt = targetCoverage;
    } else if (role === 'guest_portal' && clampedDays >= 30 && targetCoverage.getTime() > expiresAt.getTime()) {
      expiresAt = targetCoverage;
    }
  }

  const planExpiry = toValidDate(planExpiresAt);
  if (planExpiry && planExpiry.getTime() > nowDate.getTime() && planExpiry.getTime() > expiresAt.getTime() && !hasExplicitDays && role === 'guest_portal') {
    const maxAllowed = new Date(nowDate.getTime() + MAX_ACCESS_DAYS * MS_PER_DAY);
    expiresAt = planExpiry.getTime() > maxAllowed.getTime() ? maxAllowed : planExpiry;
  }

  return expiresAt;
}

/**
 * Evaluates an EventAccessToken against `now`:
 * - before or at `expiresAt` (`now <= expiresAt`) => active
 * - strictly after `expiresAt` (`now > expiresAt`) => expired (410)
 * - `revokedAt` set => revoked (410)
 * - missing => not_found (404)
 */
function evaluateAccessLinkState(access, now = new Date()) {
  if (!access) {
    return {
      ok: false,
      state: 'not_found',
      statusCode: 404,
      code: 'ACCESS_LINK_NOT_FOUND',
      message: 'Enlace de acceso no encontrado o inválido.'
    };
  }

  if (access.revokedAt) {
    return {
      ok: false,
      state: 'revoked',
      statusCode: 410,
      code: 'ACCESS_LINK_REVOKED',
      message: 'Este enlace de acceso fue revocado por el organizador.',
      revokedAt: access.revokedAt
    };
  }

  const nowDate = toValidDate(now) || new Date();
  const expiresAt = toValidDate(access.expiresAt);
  if (!expiresAt || nowDate.getTime() > expiresAt.getTime()) {
    return {
      ok: false,
      state: 'expired',
      statusCode: 410,
      code: 'ACCESS_LINK_EXPIRED',
      message: 'Este enlace de acceso ha expirado.',
      expiresAt
    };
  }

  return {
    ok: true,
    state: 'active',
    expiresAt
  };
}

function buildAccessLinkError(evaluation) {
  const error = new Error(evaluation.message);
  error.statusCode = evaluation.statusCode;
  error.code = evaluation.code;
  if (evaluation.expiresAt) error.expiresAt = evaluation.expiresAt;
  if (evaluation.revokedAt) error.revokedAt = evaluation.revokedAt;
  return error;
}

module.exports = {
  MS_PER_DAY,
  MIN_ACCESS_DAYS,
  MAX_ACCESS_DAYS,
  POST_EVENT_GRACE_DAYS,
  endOfEventDayUtc,
  computeAccessLinkExpiresAt,
  evaluateAccessLinkState,
  buildAccessLinkError
};
