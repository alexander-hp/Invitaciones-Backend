const assert = require('node:assert/strict');
const fs = require('node:fs');
const base = 'http://127.0.0.1:2785/api';
const file = '/app/data/.dashboard-operator-key';

async function main() {
  const admin = fs.readFileSync('/app/data/.api-key', 'utf8').trim();
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const old = fs.readFileSync(file, 'utf8').trim();
  assert(/^owa_k1_[a-f0-9]{64}$/.test(old));
  const raw = (path, method = 'GET', body, key = admin) => fetch(base + path, {
    method, headers: {'X-API-Key': key, 'Content-Type': 'application/json'},
    ...(body === undefined ? {} : {body: JSON.stringify(body)}), signal: AbortSignal.timeout(15000),
  });
  async function request(path, method, body, key) {
    const response = await raw(path, method, body, key);
    assert(response.ok, `${method || 'GET'} ${path}: ${response.status}`);
    return response.json();
  }
  const sessions = await request('/sessions');
  assert(sessions.length === 1 && sessions[0].name === 'velisse-production' && sessions[0].status === 'ready');
  const session = sessions[0];
  const matches = (await request('/auth/api-keys')).filter(k => k.isActive && k.role === 'operator' && k.keyPrefix === old.slice(0, 12));
  assert(matches.length === 1 && matches[0].allowedSessions?.length === 1 && matches[0].allowedSessions[0] === session.id, 'Old operator identity not unique or not scoped');
  const oldId = matches[0].id;
  const created = await request('/auth/api-keys', 'POST', {name: 'Velisse Production Dashboard Operator', role: 'operator', allowedSessions: [session.id]});
  let installed = false;
  const pending = file + '.next';
  try {
    assert(/^owa_k1_[a-f0-9]{64}$/.test(created.apiKey));
    const visible = await request('/sessions', 'GET', undefined, created.apiKey);
    assert(visible.length === 1 && visible[0].id === session.id);
    assert([401, 403].includes((await raw('/auth/api-keys', 'GET', undefined, created.apiKey)).status));
    fs.writeFileSync(pending, created.apiKey + '\n', {mode: 0o600, flag: 'wx'});
    fs.renameSync(pending, file);
    installed = true;
    await request(`/auth/api-keys/${oldId}/revoke`, 'POST');
    assert([401, 403].includes((await raw('/sessions', 'GET', undefined, old)).status), 'Old key still valid');
    assert.equal((await raw('/sessions', 'GET', undefined, created.apiKey)).status, 200);
    console.log('PASS: new restricted key stored, old key revoked, linked session preserved');
  } catch (error) {
    if (!installed) {
      await raw(`/auth/api-keys/${created.id}/revoke`, 'POST').catch(() => {});
    }
    throw error;
  }
}

main().catch(() => { console.error('ROTATION_FAILED: inspect key metadata privately before retrying'); process.exitCode = 1; });
