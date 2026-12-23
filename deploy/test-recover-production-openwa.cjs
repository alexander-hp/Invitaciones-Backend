const assert = require('node:assert/strict');
const {recover} = require('./recover-production-openwa.cjs');

async function run(status, allowStart, next, name = 'velisse-production') {
  let starts = 0;
  const result = await recover({allowStart, sleep: async () => {}, request: async (path, method) => {
    if (path === '/sessions') return [{name, id: 'fixture', status}];
    assert(path.startsWith('/sessions/fixture'));
    if (method === 'POST') {starts++; return {};}
    return {status: next};
  }});
  return {result, starts};
}

(async () => {
  assert.deepEqual(await run('ready', true), {result: 'ready', starts: 0});
  assert.deepEqual(await run('disconnected', false), {result: 'disconnected', starts: 0});
  assert.deepEqual(await run('disconnected', true, 'ready'), {result: 'ready', starts: 1});
  assert.deepEqual(await run('failed', true, 'qr_ready'), {result: 'qr_ready', starts: 1});
  assert.deepEqual(await run('qr_ready', true), {result: 'qr_ready', starts: 0});
  assert.deepEqual(await run('authenticating', true), {result: 'authenticating', starts: 0});
  assert.deepEqual(await run('failed', true, 'initializing'), {result: 'waiting', starts: 1});
  await assert.rejects(() => run('disconnected', true, 'ready', 'velisse-staging'));
  console.log('PASS: bounded recovery, manual stop preserved, no QR loop, exact production scope');
})().catch(e => {console.error(e); process.exitCode = 1;});
