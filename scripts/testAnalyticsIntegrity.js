// Exercise the production dashboard formatter with deterministic aggregate results.
const assert = require('node:assert/strict');
const Events = require('../src/models/AnalyticsEvent');
const Settings = require('../src/models/SystemSetting');
const { getAdminDashboard } = require('../src/controllers/analyticsController');
Settings.findOne = () => ({ lean: async () => null });
Events.countDocuments = async () => 0;
Events.findOne = () => ({ sort: () => ({ lean: async () => null }) });
Events.find = () => ({ sort: () => ({ limit: () => ({ lean: async () => [] }) }) });
let match, landing, routes = [];
Events.aggregate = pipeline => {
  const filter = pipeline[0].$match;
  const group = pipeline[1].$group;
  if (pipeline[1].$facet) landing = filter;
  if (group?.distinctSessions) match = filter;
  if (group?.deepScrollUsers) return routes;
  if (group?.maxLatencyMs) return [{ _id: { method: 'GET', endpoint: '/api/test' }, calls: 2, avgLatencyMs: 11, maxLatencyMs: 19 }];
  return [];
};
async function report(query = {}) {
  let result;
  await getAdminDashboard({ query }, { json: data => { result = data; } }, err => { throw err; });
  return result;
}
(async () => {
  let result = await report();
  assert.equal(result.includeDiagnostics, false);
  assert.deepEqual(match.isDiagnostic, { $ne: true });
  assert.equal(landing.userRole, 'guest');
  assert.equal(match.event.$ne, 'landing_click');
  assert(match.$nor.some(f=>f.endpoint?.test('/api/invitations/public/velisse-qa-qa-beta-abc/my-status')));
  assert(!match.$nor.some(f=>f.endpoint?.test('/api/invitations/public/mi-fiesta/my-status')));
  assert.equal(result.kpis.avgApiLatencyMs, null);
  assert.equal(result.kpis.avgDwellSeconds, null);
  assert.equal(result.kpis.apiErrorRate, null);
  assert.equal(result.apiHealth[0].maxLatencyMs,19);
  assert(!('p95LatencyMs' in result.apiHealth[0]));
  assert(result.funnels.every(f=>f.steps.every(step=>step.avgTimeSec===null)));
  routes = [
    { _id:'/', usersSet:['uno'] },
    { _id:'/new/events/:id', usersSet:['dos'] },
    { _id:'/new/invitations/:id/editor', usersSet:['dos'] }
  ];
  result = await report({includeDiagnostics:'true'});
  assert.equal(result.includeDiagnostics, true);
  assert.equal(match.isDiagnostic,undefined);
  assert.equal(match.$nor,undefined);
  assert.deepEqual(result.funnels[0].steps.map(step=>step.users),[1,0,0,0]);
  console.log('PASS: opt-in diagnostics, aggregate scope, no invented durations, API peak, empty cohorts');
})().catch(err=>{console.error(err);process.exitCode=1;});
