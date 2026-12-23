#!/usr/bin/env bash
# Staging only. Keep both existing provider containers and production untouched.
set -Eeuo pipefail
umask 077
root=/opt/velisse
old="$root/releases/backend-24d1b3a/deploy/compose.velisse.yml"
oldenv="$root/staging-compose.env"
revision=e81b4a2
release="$root/releases/backend-$revision"
candidate="$root/staging-private-media-$revision.env"
[[ $(id -u) = 0 ]]
test "$(docker inspect velisse-staging-api-1 --format '{{.Config.Image}}')" = velisse-api:24d1b3a
test "$(docker inspect velisse-production-beta-api-1 --format '{{.Config.Image}}')" = velisse-api:000ca06
test -f "$candidate"; test -f "$release/deploy/compose.velisse.yml"
test -f "$release/.isolated-media-tests-passed"
docker image inspect "velisse-api:$revision" >/dev/null
test "$(grep -c '^VELISSE_API_IMAGE=velisse-api:e81b4a2$' "$candidate")" = 1
test "$(grep -c '^VELISSE_API_PORT=4001$' "$candidate")" = 1
test "$(grep -c '^VELISSE_API_ENV_FILE=/opt/velisse/secrets/staging-media-e81b4a2.env$' "$candidate")" = 1
rollback() {
  local result=$?
  trap - ERR
  echo 'STAGING_SWITCH_FAILED: restoring previous staging API'
  docker compose -p velisse-staging --env-file "$oldenv" -f "$old" up -d --no-deps --wait --wait-timeout 120 api
  curl -fsS --max-time 8 -o /dev/null http://127.0.0.1:4001/ready
  exit "$result"
}
trap rollback ERR
docker compose -p velisse-staging --env-file "$candidate" -f "$release/deploy/compose.velisse.yml" up -d --no-deps --wait --wait-timeout 120 api
test "$(docker inspect velisse-staging-api-1 --format '{{.Config.Image}}')" = "velisse-api:$revision"
docker exec velisse-staging-api-1 node -e 'const a=require("node:assert/strict"),e=require("./src/config/env");a(e.privateMediaEnabled);a.equal(e.whatsappProvider,"disabled");a.equal(e.s3Bucket,"kyndrasoft-velisse-staging-media");a.equal(e.smtpHost,"velisse-staging-mailpit");console.log("PASS_STAGE_CONFIG")'
docker exec velisse-staging-openwa-1 node -e 'require("node:dns").lookup("velisse-api.internal",(e,ip)=>{if(e||!ip)process.exitCode=1;else console.log("PASS_STAGE_MEDIA_DNS")})'
for p in 4000 4001; do curl -fsS --max-time 8 -o /dev/null "http://127.0.0.1:$p/ready"; done
trap - ERR
echo STAGING_PRIVATE_MEDIA_READY
echo 'Do not use the old staging compose command unless rolling back. Production is unchanged.'
