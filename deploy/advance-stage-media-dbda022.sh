#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
[[ $(id -u) = 0 ]]
root=/opt/velisse
old="$root/releases/backend-e81b4a2"
oldenv="$root/staging-private-media-e81b4a2.env"
release="$root/releases/backend-dbda022"
candidate="$root/staging-private-media-dbda022.env"
archive=${1:?verified archive required}
test "$(docker inspect velisse-staging-api-1 --format '{{.Config.Image}}')" = velisse-api:e81b4a2
test "$(docker inspect velisse-production-beta-api-1 --format '{{.Config.Image}}')" = velisse-api:000ca06
test -f "$old/.isolated-media-tests-passed"; test ! -e "$release"; test ! -e "$candidate"
printf '%s  %s\n' 4ce6edb25b5e73331f6883fbf1c140ac996699ef48bbd22530ea1cb83991eaf2 "$archive" | sha256sum -c -
mkdir "$release"
tar -xzf "$archive" -C "$release" --no-same-owner --no-same-permissions
mkdir "$release/deploy"
cp "$old/deploy/compose.velisse.yml" "$release/deploy/compose.velisse.yml"
printf 'FROM velisse-api:e81b4a2\nCOPY src/ /app/src/\nCOPY scripts/ /app/scripts/\n' > "$release/Dockerfile"
docker build --network none -t velisse-api:dbda022 "$release" >/dev/null
qa=velisse-media-dbda022-qa
if docker inspect "$qa" >/dev/null 2>&1; then exit 1; fi
awk '/^MemAvailable:/ {if($2<1250000)exit 1}' /proc/meminfo
docker run -d --rm --name "$qa" --network none --memory 512m mongo:8.0 --wiredTigerCacheSizeGB 0.25 >/dev/null
trap 'docker rm -f -v "$qa" >/dev/null 2>&1 || true' EXIT
for i in $(seq 1 30); do if docker exec "$qa" mongosh --quiet --eval 'db.adminCommand({ping:1}).ok' >/dev/null 2>&1; then break; fi; sleep 1; done
docker run --rm --network "container:$qa" --memory 768m -e MEDIA_TEST_MONGO_URI=mongodb://127.0.0.1:27017/media_qa --entrypoint node velisse-api:dbda022 scripts/testPrivateMedia.cjs
docker rm -f -v "$qa" >/dev/null
trap - EXIT
touch "$release/.isolated-media-tests-passed"
test "$(grep -c '^VELISSE_API_IMAGE=velisse-api:e81b4a2$' "$oldenv")" = 1
test "$(grep -c '^VELISSE_API_PORT=4001$' "$oldenv")" = 1
sed 's/^VELISSE_API_IMAGE=.*/VELISSE_API_IMAGE=velisse-api:dbda022/' "$oldenv" > "$candidate"
docker compose -p velisse-staging --env-file "$candidate" -f "$release/deploy/compose.velisse.yml" config --quiet
rollback() {
  local code=$?
  trap - ERR
  docker compose -p velisse-staging --env-file "$oldenv" -f "$old/deploy/compose.velisse.yml" up -d --no-deps --wait --wait-timeout 120 api
  exit "$code"
}
trap rollback ERR
docker compose -p velisse-staging --env-file "$candidate" -f "$release/deploy/compose.velisse.yml" up -d --no-deps --wait --wait-timeout 120 api
docker exec velisse-staging-api-1 node -e 'const a=require("node:assert/strict"),e=require("./src/config/env");a(e.privateMediaEnabled);a.equal(e.s3Bucket,"kyndrasoft-velisse-staging-media");a.equal(e.whatsappProvider,"disabled");a.equal(e.smtpHost,"velisse-staging-mailpit");console.log("PASS_STAGE_CONFIG")'
for p in 4000 4001; do curl -fsS --max-time 8 -o /dev/null "http://127.0.0.1:$p/ready"; done
trap - ERR
echo STAGING_MEDIA_DBDA022_READY
