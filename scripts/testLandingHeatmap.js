const assert = require('node:assert/strict');
const { landingClick, landingReport, EVENT } = require('../src/services/landingHeatmap');
const Model = require('../src/models/AnalyticsEvent');
const expiresAt = new Date(Date.now() + 86400000);
const raw = {
  route: '/', rawPath: '/', zone: 'hero', width: 'mobile', col: 23, row: 31,
  deviceType: 'Web Móvil', userRole: 'admin', targetLabel: 'private', userId: 'fake',
  isDiagnostic: true, sessionId: 'private', distinctId: 'private', selector: '#private'
};
const cell = landingClick(raw, null, expiresAt);
assert.equal(cell.event, EVENT);
assert.equal(cell.userRole, 'guest');
assert.equal(cell.heatCol, 23);
assert.equal(cell.heatRow, 31);
assert.equal(cell.expiresAt, expiresAt);
assert(!JSON.stringify(cell).includes('private'));
assert.equal(new Model(cell).validateSync(), undefined);
for (const override of [
  { route: '/new/login' }, { rawPath: '/i/secret' }, { zone: 'form' },
  { width: 'phone' }, { col: 24 }, { col: -1 }, { row: 32 }, { row: 0.1 },
  { col: '2' }, { row: null }, { deviceType: 'foo' }
]) assert.equal(landingClick({ ...raw, ...override }, null, expiresAt), null);
const filters = { occurredAt: { $gte: new Date(0) }, deviceType: 'Web Desktop', userRole: 'guest' };
const pipeline = landingReport({ aggregate: stages => stages }, filters);
assert.equal(pipeline[0].$match.route, '/');
assert.equal(pipeline[0].$match.deviceType, filters.deviceType);
assert.equal(pipeline[0].$match.userRole, filters.userRole);
assert(!filters.event);
const facet = pipeline[1].$facet;
assert.equal(facet.cells[0].$match.event, EVENT);
assert.equal(facet.visits[0].$match.event, 'pageview');
assert.equal(facet.depth[0].$match.pageSection, 'landing-v1');
assert.equal(facet.depth[1].$group._id, '$sessionId');
assert.deepEqual(facet.depth[2].$bucket.boundaries, [0, 25, 50, 75, 90, 101]);
console.log('PASS: landing cell validation, identity stripping, TTL, filters and aggregation contract');
