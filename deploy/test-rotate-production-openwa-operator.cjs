const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const script = fs.readFileSync(path.join(__dirname, 'rotate-production-openwa-operator.cjs'), 'utf8');
const file = '/app/data/.dashboard-operator-key';
const old = 'owa_k1_' + 'a'.repeat(64);
const next = 'owa_k1_' + 'b'.repeat(64);
const admin = 'synthetic-admin';
const session = {id: 'fixture-id', name: 'velisse-production', status: 'ready'};

async function scenario({wrongSession = false, duplicate = false, badNewRole = false, badMode = false} = {}) {
  const files = new Map([[file, old], ['/app/data/.api-key', admin]]);
  const revoked = [];
  const messages = [];
  const process = {exitCode: 0};
  let created = 0;
  const fakeFs = {
    readFileSync: p => files.get(p),
    statSync: () => ({mode: badMode ? 0o644 : 0o600}),
    writeFileSync: (p, contents, opts) => {assert.equal(opts.mode, 0o600); assert.equal(opts.flag, 'wx'); assert(!files.has(p)); files.set(p, contents);},
    renameSync: (from, to) => {files.set(to, files.get(from)); files.delete(from);},
  };
  const fetch = async (url, opts) => {
    const route = new URL(url).pathname;
    const key = opts.headers['X-API-Key'];
    const method = opts.method;
    let body, status = 200;
    if (route === '/api/sessions') {
      if ((key === old && revoked.includes('old')) || (key === next && revoked.includes('new'))) status = 401;
      else body = [wrongSession ? {...session, name: 'velisse-staging-qa'} : session];
    } else if (route === '/api/auth/api-keys' && method === 'GET') {
      if (key === admin) {
        const row = {id: 'old', role: 'operator', isActive: true, keyPrefix: old.slice(0,12), allowedSessions: [session.id]};
        body = duplicate ? [row, {...row, id: 'another'}] : [row];
      } else status = badNewRole ? 200 : 403;
    } else if (route === '/api/auth/api-keys' && method === 'POST') {
      assert.equal(key, admin);
      assert.equal(JSON.parse(opts.body).role, 'operator');
      assert.deepEqual(JSON.parse(opts.body).allowedSessions, [session.id]);
      created++;
      body = {id: 'new', apiKey: next}; status = 201;
    } else if (/^\/api\/auth\/api-keys\/(old|new)\/revoke$/.test(route)) {
      assert.equal(key, admin); revoked.push(route.split('/')[4]); body = {};
    } else throw Error('Unexpected route');
    return {status, ok: status >= 200 && status < 300, json: async () => body};
  };
  await vm.runInNewContext(script, {require: n => n === 'node:fs' ? fakeFs : require(n), fetch, process, AbortSignal, console: {log: m => messages.push(m), error: m => messages.push(m)}});
  for (const secret of [old, next, admin]) assert(!messages.join(' ').includes(secret));
  return {revoked, created, exit: process.exitCode, key: files.get(file)};
}

(async () => {
  const pass = await scenario();
  assert.equal(pass.exit, 0); assert.equal(pass.key, next + '\n'); assert.deepEqual(pass.revoked, ['old']);
  for (const opts of [{wrongSession: true}, {duplicate: true}, {badMode: true}]) {
    const failed = await scenario(opts);
    assert.equal(failed.exit, 1); assert.equal(failed.created, 0); assert.equal(failed.key, old);
  }
  const badRole = await scenario({badNewRole: true});
  assert.equal(badRole.exit, 1); assert.equal(badRole.key, old); assert.deepEqual(badRole.revoked, ['new']);
  console.log('PASS operator rotation, scope, revocation, secret-safe output and pre-install rollback');
})().catch(e => {console.error(e); process.exitCode = 1;});
