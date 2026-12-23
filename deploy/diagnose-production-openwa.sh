#!/usr/bin/env bash
# Read-only recovery diagnostics. Never print keys, QR data or message bodies.
set -Eeuo pipefail
container=velisse-production-beta-openwa-1
test "$(id -u)" = 0
test "$(docker inspect "$container" --format '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Name}}{{end}}{{end}}')" = velisse-production-beta_openwa-data
docker inspect "$container" --format 'CONTAINER={{.State.Status}} HEALTH={{.State.Health.Status}} OOM_KILLED={{.State.OOMKilled}}'
for port in 4000 4001; do
  code=$(curl -sS --max-time 8 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/ready")
  printf 'API_%s=%s\n' "$port" "$code"
done
printf 'OPENWA_HEALTH='
curl -sS --max-time 8 -o /dev/null -w '%{http_code}\n' http://127.0.0.1:2786/api/health
awk '/^MemAvailable:/ {print "HOST_AVAILABLE_KB=" $2}' /proc/meminfo
docker exec -i "$container" node - <<'JS'
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

async function main() {
  const token = fs.readFileSync('/app/data/.dashboard-operator-key', 'utf8').trim();
  const response = await fetch('http://127.0.0.1:2785/api/sessions', {headers: {'X-API-Key': token}, signal: AbortSignal.timeout(10000)});
  assert.equal(response.status, 200);
  const sessions = await response.json();
  assert(sessions.length === 1 && sessions[0].name === 'velisse-production');
  assert(/^[a-z_]+$/.test(sessions[0].status));
  console.log('SESSION_STATUS=' + sessions[0].status);
  const profile = '/app/data/sessions/session-velisse-production';
  console.log('PROFILE_EXISTS=' + fs.existsSync(profile));
  if (fs.existsSync(profile)) {
    for (const name of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
      let state = 'absent';
      try { state = fs.lstatSync(path.join(profile, name)).isSymbolicLink() ? 'symlink' : 'other'; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      console.log(name + '=' + state);
    }
    console.log('PROFILE_DEFAULT_EXISTS=' + fs.existsSync(path.join(profile, 'Default')));
  }
  let browserProcesses = 0;
  for (const pid of fs.readdirSync('/proc').filter(name => /^\d+$/.test(name))) {
    try {
      const args = fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').split('\0');
      if (args.some(arg => arg === '--user-data-dir=' + profile) && !args.some(arg => arg.startsWith('--type='))) browserProcesses++;
    } catch (error) { if (!['ENOENT','ESRCH'].includes(error.code)) throw error; }
  }
  console.log('PROFILE_BROWSER_PROCESSES=' + browserProcesses);
}
main().catch(() => { console.error('SESSION_DIAGNOSTIC_FAILED'); process.exitCode = 1; });
JS
# Emit categories and counts only; arbitrary application log lines may contain sensitive data.
docker logs --since 30m "$container" 2>&1 | python3 -c '
import re, sys
lines = sys.stdin.read().splitlines()
patterns = {"BROWSER_SINGLETON": r"Singleton(Lock|Socket|Cookie)|browser is already running|ProcessSingleton",
            "BROWSER_LAUNCH": r"Failed to launch (the )?browser",
            "AUTH_FAILURE": r"auth_failure|Authentication failed",
            "NAVIGATION_TIMEOUT": r"Navigation timeout|TimeoutError|auth.*timed out",
            "TARGET_CLOSED": r"Target closed|Session closed|Protocol error",
            "RESOURCES": r"ENOMEM|ENOSPC|out of memory|EACCES"}
for key, pattern in patterns.items():
    print(key + "=" + str(sum(bool(re.search(pattern, line, re.I)) for line in lines)))
'
echo FIN_OPENWA_DIAGNOSTIC
