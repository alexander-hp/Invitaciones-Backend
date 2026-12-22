#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
stage=preflight
trap 'echo "FAIL: OpenWA production setup stage=$stage line=$LINENO" >&2' ERR
root=/opt/velisse
release="$root/releases/backend-000ca06"
project=velisse-production-beta
container=velisse-production-beta-openwa-1
envfile="$root/production-beta-compose.env"
test "$(id -u)" = 0
test -d "$release"
test -f "$envfile"
test "$(docker inspect "$project-api-1" --format '{{.Config.Image}}')" = velisse-api:000ca06
test -n "$(docker image ls -q velisse-openwa:5956b5c)"
if ! docker inspect "$container" >/dev/null 2>&1; then
  awk '/MemAvailable:/{exit !($2 >= 1000000)}' /proc/meminfo
fi
test -e "$root/secrets/openwa-prod.env" || install -m 600 /dev/null "$root/secrets/openwa-prod.env"
test "$(stat -c %a "$root/secrets/openwa-prod.env")" = 600
stage=compose-config
python3 - "$envfile" <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
config = p.read_text()
expected = {
    'VELISSE_OPENWA_IMAGE': 'velisse-openwa:5956b5c',
    'VELISSE_OPENWA_ENV_FILE': '/opt/velisse/secrets/openwa-prod.env',
    'VELISSE_OPENWA_PORT': '2786',
}
for key, value in expected.items():
    rows = [line for line in config.splitlines() if line.startswith(key + '=')]
    assert not rows or rows == [key + '=' + value], f'Unexpected existing setting: {key}'
    if not rows:
        config = config.rstrip('\n') + '\n' + key + '=' + value + '\n'
p.write_text(config)
PY
stage=container-start
docker compose -p "$project" --env-file "$envfile" -f "$release/deploy/compose.velisse.yml" -f "$release/deploy/compose.openwa-provider.yml" --profile whatsapp up -d --no-deps --wait --wait-timeout 120 openwa
stage=container-isolation
test "$(docker inspect "$container" --format '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Name}}{{end}}{{end}}')" = velisse-production-beta_openwa-data
test "$(docker port "$container" 2785/tcp)" = 127.0.0.1:2786
stage=operator-key
docker exec -i "$container" node - < "$(dirname "$0")/prepare-production-openwa.cjs"
stage=caddy-config
candidate=$(mktemp /etc/caddy/Caddyfile.openwa-prod.XXXXXX)
trap 'rm -f "$candidate"' EXIT
cp -p /etc/caddy/Caddyfile "$candidate"
python3 - "$candidate" <<'PY'
from pathlib import Path
import re
import sys
p = Path(sys.argv[1])
source = p.read_text()
old = 'openwa-velisse.kyndrasoft.com'
new = 'openwa-prod-velisse.kyndrasoft.com'
match = re.search(r'(?m)^(?:https://)?' + re.escape(old) + r'\s*\{\s*$', source)
assert match, 'Expected staging OpenWA host not found'
end = re.search(r'(?m)^\}\s*$', source[match.end():])
assert end, 'Expected end of staging OpenWA block not found'
block = source[match.start():match.end()+end.end()].rstrip()
assert 'remote_ip' in block and '127.0.0.1:2785' in block and '403' in block
newblock = block.replace(old, new).replace('127.0.0.1:2785', '127.0.0.1:2786')
if new in source:
    assert newblock in source, 'Existing production dashboard differs; review manually'
else:
    p.write_text(source.rstrip() + '\n\n' + newblock + '\n')
PY
# The service already has the operator allowlist configured. Preserve it when
# validating by adapting only through the existing service environment.
if ! cmp -s "$candidate" /etc/caddy/Caddyfile; then
  stage=caddy-validation
  python3 - "$candidate" <<'PY'
import subprocess
import sys
from pathlib import Path
pid = subprocess.check_output(['systemctl', 'show', '-p', 'MainPID', '--value', 'caddy'], text=True).strip()
assert pid.isdigit() and int(pid) > 1
env = dict(item.decode().split('=', 1) for item in Path(f'/proc/{pid}/environ').read_bytes().split(b'\0') if b'=' in item)
with open('/var/log/velisse-openwa-caddy-validation.log', 'w') as log:
    subprocess.run(['/usr/bin/caddy', 'validate', '--config', sys.argv[1], '--adapter', 'caddyfile'], env=env, stdout=log, stderr=log, check=True)
PY
  backup=/etc/caddy/Caddyfile.before-openwa-production
  test ! -e "$backup"
  cp -p /etc/caddy/Caddyfile "$backup"
  cp -p "$candidate" /etc/caddy/Caddyfile
  stage=caddy-reload
  if ! systemctl reload caddy; then
    cp -p "$backup" /etc/caddy/Caddyfile
    systemctl reload caddy
    exit 1
  fi
fi
stage=api-readiness
for port in 4000 4001; do
  curl --fail --silent "http://127.0.0.1:$port/ready" | python3 -c 'import json,sys; assert json.load(sys.stdin)["ok"] is True'
done
echo 'PASS: isolated OpenWA production and API readiness; verify HTTPS from operator and unauthorized networks'
