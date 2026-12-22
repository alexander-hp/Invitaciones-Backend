const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = fs.readFileSync(path.join(__dirname, 'prepare-production-openwa.cjs'), 'utf8');
const adminPath = '/app/data/.api-key';
const operatorPath = '/app/data/.dashboard-operator-key';
const adminKey = 'synthetic-admin';
const operatorKey = 'synthetic-operator';
const session = { id: 'production-fixture', name: 'velisse-production' };

async function scenario({ sessions = [], files = {}, badPermission = false, adminRouteStatus = 401, badRole = false } = {}) {
  const saved = new Map([[adminPath, adminKey], ...Object.entries(files)]);
  const rows = [...sessions];
  const calls = [];
  const logs = [];
  const errors = [];
  const process = { exitCode: 0 };
  let created = 0;
  const fakeFs = {
    statSync: () => ({ mode: badPermission ? 0o644 : 0o600 }),
    existsSync: p => saved.has(p),
    readFileSync: p => { assert(saved.has(p)); return saved.get(p); },
    writeFileSync: (p, data, opts) => { assert.equal(opts.flag, 'wx'); assert.equal(opts.mode, 0o600); assert(!saved.has(p)); saved.set(p, data); },
  };
  const fetch = async (url, opts = {}) => {
    const route = new URL(url).pathname;
    const method = opts.method || 'GET';
    const key = opts.headers?.['X-API-Key'];
    calls.push({ route, method, key: key ? 'authenticated' : 'anonymous' });
    let status = 200;
    let body;
    if (!key) status = 401;
    else if (route === '/api/sessions' && method === 'GET') body = rows;
    else if (route === '/api/sessions' && method === 'POST') {
      assert.equal(key, adminKey); assert.equal(JSON.parse(opts.body).name, session.name); rows.push(session); body = session; status = 201;
    } else if (route === '/api/auth/api-keys' && method === 'POST') {
      assert.equal(key, adminKey);
      const input = JSON.parse(opts.body);
      assert.equal(input.role, 'operator'); assert.deepEqual(input.allowedSessions, [session.id]);
      body = { apiKey: operatorKey, role: 'operator' }; created++; status = 201;
    } else if (route === '/api/auth/validate' && method === 'POST') {
      assert.equal(key, operatorKey); body = { valid: true, role: badRole ? 'admin' : 'operator' };
    } else if (route === '/api/auth/api-keys' && method === 'GET') {
      assert.equal(key, operatorKey); status = adminRouteStatus;
    } else throw Error(`Unexpected route ${route}`);
    return { status, ok: status >= 200 && status < 300, json: async () => body };
  };
  await vm.runInNewContext(script, {
    require: name => name === 'node:fs' ? fakeFs : require(name),
    fetch, process, console: { log: line => logs.push(line), error: line => errors.push(line) },
  });
  assert(![...logs, ...errors].join(' ').includes(adminKey));
  assert(![...logs, ...errors].join(' ').includes(operatorKey));
  return { saved, rows, calls, logs, errors, exit: process.exitCode, created };
}

(async () => {
  const first = await scenario();
  assert.equal(first.exit, 0);
  assert.equal(first.created, 1);
  assert.equal(first.saved.get(operatorPath), operatorKey + '\n');
  assert.equal(first.rows.length, 1);
  const repeat = await scenario({ sessions: first.rows, files: { [operatorPath]: first.saved.get(operatorPath) }, adminRouteStatus: 403 });
  assert.equal(repeat.exit, 0); assert.equal(repeat.created, 0);
  assert.equal((await scenario({ sessions: [{ id: 'test', name: 'velisse-staging-qa' }] })).exit, 1);
  assert.equal((await scenario({ badPermission: true })).exit, 1);
  assert.equal((await scenario({ badRole: true })).exit, 1);
  assert.equal((await scenario({ adminRouteStatus: 200 })).exit, 1);
  console.log('OpenWA provisioning: new/repeat, environment isolation, key permissions, role and admin denial PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
