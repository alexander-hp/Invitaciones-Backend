#!/usr/bin/env bash
# Prepare an immutable staging candidate. No production writes or provider activation.
set -Eeuo pipefail
umask 077
archive=${1:?Verified archive required}
sha=${2:?Expected SHA-256 required}
[[ "$sha" =~ ^[a-f0-9]{64}$ ]]
[[ $(id -u) = 0 ]]
printf '%s  %s\n' "$sha" "$archive" | sha256sum -c -
root=/opt/velisse
revision=e81b4a2
image=velisse-api:$revision
release="$root/releases/backend-$revision"
old="$root/releases/backend-24d1b3a/deploy/compose.velisse.yml"
oldenv="$root/staging-compose.env"
candidate="$root/staging-private-media-$revision.env"
stage=velisse-staging-api-1
prod=velisse-production-beta-api-1
test "$(docker inspect "$stage" --format '{{.Config.Image}}')" = velisse-api:24d1b3a
test "$(docker inspect "$prod" --format '{{.Config.Image}}')" = velisse-api:000ca06
test "$(docker inspect "$stage" --format '{{(index (index .HostConfig.PortBindings "4000/tcp") 0).HostPort}}')" = 4001
test -f "$old"; test -f "$oldenv"; test ! -e "$release"; test ! -e "$candidate"; test ! -e "$root/secrets/staging-media-$revision.env"
test "$(grep -c '^VELISSE_API_IMAGE=velisse-api:24d1b3a$' "$oldenv")" = 1
test "$(grep -c '^VELISSE_API_ENV_FILE=/opt/velisse/secrets/staging.env$' "$oldenv")" = 1
for p in 4000 4001; do curl -fsS --max-time 8 -o /dev/null "http://127.0.0.1:$p/ready"; done
awk '/^MemAvailable:/ {if($2<1250000)exit 1}' /proc/meminfo
# Reject unexpected files/directories and package path traversal before extracting.
python3 - "$archive" <<'PY'
import sys,tarfile,re
with tarfile.open(sys.argv[1],'r:gz') as archive:
    rows=archive.getmembers()
    assert all(r.isdir() or r.isfile() or r.type == tarfile.XGLTYPE for r in rows)
    assert all('..' not in r.name.split('/') and not r.name.startswith('/') for r in rows)
    assert all(re.fullmatch(r'(?:src/(?:[A-Za-z0-9_.-]+/)*[A-Za-z0-9_.-]+\.js|scripts/(?:testPrivateMedia|auditMediaReferences)\.cjs|deploy/compose\.velisse\.yml)',r.name) for r in rows if r.isfile())
    assert 'src/services/privateMedia.js' in {r.name for r in rows}
PY
mkdir "$release"
tar -xzf "$archive" -C "$release" --no-same-owner --no-same-permissions
cat > "$release/Dockerfile" <<'EOF'
FROM velisse-api:24d1b3a
COPY src/ /app/src/
COPY scripts/ /app/scripts/
EOF
docker build --network none -t "$image" "$release" >/dev/null
docker run --rm --network none --entrypoint node "$image" --check src/services/privateMedia.js
# Reuse the staging secrets without copying them to an archive or changing them in place.
install -m 600 "$root/secrets/staging.env" "$root/secrets/staging-media-$revision.env"
printf '\nPRIVATE_MEDIA_ENABLED=true\n' >> "$root/secrets/staging-media-$revision.env"
sed -e "s|^VELISSE_API_IMAGE=.*|VELISSE_API_IMAGE=$image|" -e "s|^VELISSE_API_ENV_FILE=.*|VELISSE_API_ENV_FILE=$root/secrets/staging-media-$revision.env|" "$oldenv" > "$candidate"
docker run --rm --network none --env-file "$root/secrets/staging-media-$revision.env" --entrypoint node "$image" -e 'const a=require("node:assert/strict"),e=process.env,u=new URL(e.MONGODB_URI);a.equal(u.hostname,"velisse-staging.hhjajk0.mongodb.net");a.equal(u.pathname,"/velisse_staging");a.equal(e.AWS_S3_BUCKET,"kyndrasoft-velisse-staging-media");a.equal(e.PRIVATE_MEDIA_ENABLED,"true");a.equal(e.API_PUBLIC_BASE_URL,"https://d3rcpqu85e5dwp.cloudfront.net/api");a.equal(e.SMTP_HOST,"velisse-staging-mailpit");a.equal(e.WHATSAPP_PROVIDER,"disabled");a.equal(e.STRIPE_MODE,"test");console.log("PASS_STAGE_ENV")'
docker compose -p velisse-staging --env-file "$candidate" -f "$release/deploy/compose.velisse.yml" config --quiet
qa=velisse-media-stage-qa
if docker inspect "$qa" >/dev/null 2>&1; then echo 'Existing QA container, stop for review'; exit 1; fi
docker image inspect mongo:8.0 >/dev/null
docker run -d --rm --name "$qa" --network none --memory 512m mongo:8.0 --wiredTigerCacheSizeGB 0.25 >/dev/null
trap 'docker rm -f -v "$qa" >/dev/null 2>&1 || true' EXIT
for i in $(seq 1 30); do if docker exec "$qa" mongosh --quiet --eval 'db.adminCommand({ping:1}).ok' >/dev/null 2>&1; then break; fi; sleep 1; done
docker run --rm --network "container:$qa" --memory 768m -e MEDIA_TEST_MONGO_URI=mongodb://127.0.0.1:27017/media_qa --entrypoint node "$image" scripts/testPrivateMedia.cjs
docker rm -f -v "$qa" >/dev/null
trap - EXIT
touch "$release/.isolated-media-tests-passed"
echo STAGING_CANDIDATE_READY_ONLY
echo "Candidate: $candidate"
echo "Compose: $release/deploy/compose.velisse.yml"
echo 'No live service changed. Verify candidate and use controlled staging switch.'
