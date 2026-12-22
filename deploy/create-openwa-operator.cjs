const fs = require('node:fs');
const assert = require('node:assert/strict');

async function main() {
  const admin = fs.readFileSync('/app/data/.api-key', 'utf8').trim();
  const base = 'http://127.0.0.1:2785/api';
  const request = async (path, method = 'GET', body, key = admin) => {
    const response = await fetch(base + path, { method, headers: { 'X-API-Key': key, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    assert(response.ok, `${method} ${path}: ${response.status}`);
    return response.json();
  };
  const session = (await request('/sessions')).find(s => s.name === 'velisse-staging-qa');
  assert(session, 'QA session not found');
  const operator = await request('/auth/api-keys', 'POST', { name: 'Velisse QA Dashboard Operator', role: 'operator', allowedSessions: [session.id] });
  assert(operator.apiKey && operator.role === 'operator');
  const validated = await request('/auth/validate', 'POST', undefined, operator.apiKey);
  assert.equal(validated.role, 'operator');
  fs.writeFileSync('/app/data/.dashboard-operator-key', operator.apiKey + '\n', { mode: 0o600, flag: 'wx' });
  console.log('OPERATOR_CREATED', session.id, operator.id);
}

main().catch(e => { console.error(e.message); process.exitCode = 1; });
