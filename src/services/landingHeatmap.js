// Only the public landing layout. Do not retain the raw DOM, URLs, labels or coordinates.
const sections = new Set(['nav', 'hero', 'benefits', 'templates', 'editor', 'steps', 'plans', 'faq', 'footer']);
const widths = new Set(['mobile', 'tablet', 'desktop']);
const EVENT = 'landing_click';

function landingClick(raw, user, expiresAt) {
  const { zone, width, col, row } = raw;
  if (raw.route !== '/' || raw.rawPath !== '/' || !sections.has(zone) || !widths.has(width) ||
      !Number.isInteger(col) || col < 0 || col >= 24 ||
      !Number.isInteger(row) || row < 0 || row >= 32 ||
      !['Web Desktop', 'Web Móvil', 'Android App'].includes(raw.deviceType)) return null;
  return {
    event: EVENT, route: '/', routeLabel: 'Landing Principal', moduleGroup: 'Captación',
    // The heatmap is aggregate-only. No browser, person or session key needed.
    distinctId: 'aggregate', sessionId: 'aggregate', userRole: user?.role || 'guest',
    deviceType: raw.deviceType, pageSection: zone, sectionTab: width,
    heatCol: col, heatRow: row, occurredAt: new Date(), expiresAt
  };
}

function landingReport(Model, filters) {
  const match = { ...filters, route: '/', event: { $in: [EVENT, 'pageview', 'pageleave'] },
    $or: [{ event: { $ne: 'pageview' } }, { rawPath: { $in: ['/', '/new/landing', '/landing', '/inicio'] } }]
  };
  return Model.aggregate([
    { $match: match },
    { $facet: {
      cells: [
        { $match: { event: EVENT } },
        { $group: {
          _id: { zone: '$pageSection', width: '$sectionTab', col: '$heatCol', row: '$heatRow' },
          count: { $sum: 1 }
        } },
        { $project: { _id: 0, zone: '$_id.zone', width: '$_id.width', col: '$_id.col', row: '$_id.row', count: 1 } }
      ],
      visits: [
        { $match: { event: 'pageview' } },
        { $group: { _id: '$sessionId', views: { $sum: 1 } } },
        { $group: { _id: null, sessions: { $sum: 1 }, views: { $sum: '$views' } } }
      ],
      depth: [
        { $match: { event: 'pageleave', pageSection: 'landing-v1', maxScrollPct: { $gte: 0, $lte: 100 } } },
        { $group: { _id: '$sessionId', pct: { $max: '$maxScrollPct' } } },
        { $bucket: { groupBy: '$pct', boundaries: [0, 25, 50, 75, 90, 101] } }
      ]
    } }
  ]);
}

module.exports = { EVENT, landingClick, landingReport };
