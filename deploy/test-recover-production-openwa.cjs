const assert = require('node:assert/strict');
const {recover} = require('./recover-production-openwa.cjs');
const vm = require('node:vm');
const fs = require('node:fs');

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
  // Exercise the actual stdin entrypoint, not only the exported helper.
  const source = fs.readFileSync(require.resolve('./recover-production-openwa.cjs'), 'utf8');
  const logs = [];
  const fakeModule = {exports: {}};
  const fakeProcess = {argv: ['node', '-']};
  const fakeRequire = name => name === 'node:fs' ? {statSync: () => ({mode: 0o600}), readFileSync: () => 'fixture'} : require(name);
  await vm.runInNewContext(source, {require: fakeRequire, module: fakeModule, process: fakeProcess, AbortSignal,
    fetch: async () => ({ok:true,json:async()=>[{name:'velisse-production',id:'fixture',status:'ready'}]}),
    console:{log:m=>logs.push(m),error:m=>logs.push(m)}});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(logs, ['SESSION_STATUS=ready']);
  console.log('PASS: bounded recovery, manual stop preserved, no QR loop, exact production scope');
})().catch(e => {console.error(e); process.exitCode = 1;});
