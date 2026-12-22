function formatEventDay(value, locale = 'es-MX', options = { dateStyle: 'full' }) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const dateOnly = /T00:00:00\.000Z$/.test(date.toISOString());
  return date.toLocaleDateString(locale, dateOnly ? { ...options, timeZone: 'UTC' } : options);
}

module.exports = { formatEventDay };
