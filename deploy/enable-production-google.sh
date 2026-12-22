#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
root=/opt/velisse
runner="$root/run-production-beta.sh"
config="$root/production-google-client-id"
client_id=601999675057-439fasn4p5p9fecqt59erdrc1cq56tqi.apps.googleusercontent.com
candidate="$(dirname "$0")/run-production-beta.sh"
test "$(id -u)" = 0
test "$(docker inspect velisse-production-beta-api-1 --format '{{.Config.Image}}')" = velisse-api:000ca06
bash -n "$candidate"
test -f "$runner"
grep -q 'velisse-api:000ca06' "$runner"
grep -q 'WHATSAPP_PROVIDER.*disabled' "$candidate"
if [[ -e "$config" ]]; then
  test "$(<"$config")" = "$client_id"
fi
backup="$runner.before-google-config"
had_config=false
if [[ -e "$config" ]]; then had_config=true; fi
changed_runner=false
if ! cmp -s "$runner" "$candidate"; then
  test ! -e "$backup"
  cp -p "$runner" "$backup"
  install -m 700 "$candidate" "$runner"
  changed_runner=true
fi
printf '%s\n' "$client_id" > "$config"
rollback() {
  if [[ "$had_config" = false ]]; then rm -f "$config"; fi
  if [[ "$changed_runner" = true ]]; then cp -p "$backup" "$runner"; fi
  systemctl restart velisse-production-beta.service
}
if ! systemctl restart velisse-production-beta.service; then
  rollback
  exit 1
fi
check_providers() {
  curl -fsS "http://127.0.0.1:$1/api/auth/social/providers" | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d["googleClientId"] and not d["facebookAppId"]; assert (d["googleClientId"] == sys.argv[1]) == (sys.argv[2] == "4000")' "$client_id" "$1"
}
if ! check_providers 4000 || ! check_providers 4001; then
  rollback
  exit 1
fi
echo 'PASS: production Google client, staging isolation and Facebook disabled'
