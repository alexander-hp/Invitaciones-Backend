const fs = require('node:fs');
const assert = require('node:assert/strict');

async function recover({request, sleep, allowStart}) {
  const sessions = await request('/sessions');
  assert(sessions.length === 1 && sessions[0].name === 'velisse-production', 'Unexpected session scope');
  const session = sessions[0];
  if (session.status === 'ready') return 'ready';
  if (['qr_ready', 'authenticating', 'initializing'].includes(session.status)) return session.status;
  // Only a new container generation may trigger one start. Do not undo a manual Stop.
  if (!allowStart || !['disconnected', 'failed'].includes(session.status)) return session.status;
  await request(`/sessions/${encodeURIComponent(session.id)}/start`, 'POST');
  for (let i = 0; i < 30; i++) {
    const next = await request(`/sessions/${encodeURIComponent(session.id)}`);
    if (['ready', 'failed', 'qr_ready', 'disconnected'].includes(next.status)) return next.status;
    await sleep(2000);
  }
  return 'waiting';
}

async function main() {
  const file = '/app/data/.dashboard-operator-key';
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const key = fs.readFileSync(file, 'utf8').trim();
  const request = async (path, method = 'GET') => {
    const response = await fetch('http://127.0.0.1:2785/api' + path, {method, headers: {'X-API-Key': key}, signal: AbortSignal.timeout(method === 'POST' ? 95000 : 10000)});
    assert(response.ok, `HTTP ${response.status}`);
    return response.json();
  };
  const status = await recover({request, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)), allowStart: process.argv.includes('--start-new-generation')});
  assert(/^[a-z_]+$/.test(status));
  console.log('SESSION_STATUS=' + status);
  if (status !== 'ready') process.exitCode = 1;
}

module.exports = {recover};
// The deployed runner streams this script to `node -`, which has no require.main.
if (require.main === module || process.argv[1] === '-') main().catch(() => { console.error('OPENWA_RECOVERY_CHECK_FAILED'); process.exitCode = 1; });
