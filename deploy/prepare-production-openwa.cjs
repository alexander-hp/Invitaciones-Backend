const assert = require('node:assert/strict');
const fs = require('node:fs');

const base = 'http://127.0.0.1:2785/api';
const operatorPath = '/app/data/.dashboard-operator-key';
const sessionName = 'velisse-production';

async function main() {
  const anonymous = await fetch(base + '/sessions');
  assert.equal(anonymous.status, 401);
  const adminPath = '/app/data/.api-key';
  assert.equal(fs.statSync(adminPath).mode & 0o777, 0o600);
  const admin = fs.readFileSync(adminPath, 'utf8').trim();
  async function request(path, method = 'GET', body, key = admin) {
    const response = await fetch(base + path, {
      method, headers: { 'X-API-Key': key, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    assert(response.ok, `${method} ${path}: HTTP ${response.status}`);
    return response.json();
  }
  const sessions = await request('/sessions');
  assert(sessions.length <= 1 && sessions.every(s => s.name === sessionName), 'Unexpected sessions; inspect environment before continuing');
  const session = sessions[0] || await request('/sessions', 'POST', { name: sessionName });
  let key;
  if (fs.existsSync(operatorPath)) {
    assert.equal(fs.statSync(operatorPath).mode & 0o777, 0o600);
    key = fs.readFileSync(operatorPath, 'utf8').trim();
  } else {
    const operator = await request('/auth/api-keys', 'POST', {
      name: 'Velisse Production Dashboard Operator', role: 'operator', allowedSessions: [session.id],
    });
    assert(operator.apiKey && operator.role === 'operator');
    key = operator.apiKey;
    fs.writeFileSync(operatorPath, key + '\n', { mode: 0o600, flag: 'wx' });
  }
  const validated = await request('/auth/validate', 'POST', undefined, key);
  assert(validated.valid && validated.role === 'operator', 'Operator key validation failed');
  const visible = await request('/sessions', 'GET', undefined, key);
  assert(visible.length === 1 && visible[0].id === session.id);
  const adminOnly = await fetch(base + '/auth/api-keys', { headers: { 'X-API-Key': key } });
  assert([401, 403].includes(adminOnly.status));
  console.log('PASS: production session and restricted operator key ready; no phone linked by this script');
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
