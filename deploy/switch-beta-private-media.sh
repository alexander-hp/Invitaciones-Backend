#!/usr/bin/env bash
# Promote the staging-tested image to the protected beta only. Preserve the old service runner.
set -Eeuo pipefail
umask 077
[[ $(id -u) = 0 ]]
root=/opt/velisse
runner="$root/run-production-beta.sh"
backup="$runner.before-private-media"
candidate=${1:?candidate runner required}
expected=${2:?candidate SHA required}
config="$root/production-beta-media-dbda022.env"
oldenv="$root/production-beta-compose.env"
compose="$root/releases/backend-dbda022/deploy/compose.velisse.yml"
test -f "$root/releases/backend-dbda022/.isolated-media-tests-passed"
test "$(docker inspect velisse-staging-api-1 --format '{{.Config.Image}}')" = velisse-api:dbda022
test "$(docker inspect velisse-production-beta-api-1 --format '{{.Config.Image}}')" = velisse-api:000ca06
test ! -e "$backup"; test ! -e "$config"
printf '%s  %s\n' b23ca2d75b1493d9da0bacdc0d33ee6fd7ce293b37009c39955e66e572d0f5e1 "$runner" | sha256sum -c -
printf '%s  %s\n' "$expected" "$candidate" | sha256sum -c -
bash -n "$candidate"; bash "$candidate" --check-only
test "$(grep -c '^VELISSE_API_IMAGE=velisse-api:000ca06$' "$oldenv")" = 1
test "$(grep -c '^VELISSE_API_PORT=4000$' "$oldenv")" = 1
test "$(grep -c '^VELISSE_API_ENV_FILE=/run/velisse-production-beta/api.env$' "$oldenv")" = 1
sed 's/^VELISSE_API_IMAGE=.*/VELISSE_API_IMAGE=velisse-api:dbda022/' "$oldenv" > "$config"
docker compose -p velisse-production-beta --env-file "$config" -f "$compose" config --quiet
cp -p "$runner" "$backup"
rollback() {
  local code=$?
  trap - ERR
  cp -p "$backup" "$runner"
  systemctl restart velisse-production-beta.service
  echo BETA_PRIVATE_MEDIA_ROLLED_BACK
  exit "$code"
}
trap rollback ERR
install -m 700 "$candidate" "$runner"
systemctl restart velisse-production-beta.service
test "$(docker inspect velisse-production-beta-api-1 --format '{{.Config.Image}}')" = velisse-api:dbda022
docker exec velisse-production-beta-api-1 node -e 'const a=require("node:assert/strict"),e=require("./src/config/env");a(e.privateMediaEnabled);a.equal(e.s3Bucket,"kyndrasoft-velisse-prod-media");a.equal(e.whatsappProvider,"disabled");a(!e.stripeSecretKey);a(e.emailConsentRequired);a(e.googleClientId);console.log("PASS_BETA_CONFIG")'
docker exec velisse-production-beta-openwa-1 node -e 'require("node:dns").lookup("velisse-api.internal",(e,ip)=>{if(e||!ip)process.exitCode=1;else console.log("PASS_BETA_MEDIA_DNS")})'
for p in 4000 4001; do curl -fsS --max-time 8 -o /dev/null "http://127.0.0.1:$p/ready"; done
trap - ERR
echo BETA_PRIVATE_MEDIA_READY
