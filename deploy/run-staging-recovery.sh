#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
api=velisse-staging-api-1
image=mongo@sha256:409c6c0c62512e19f2b24460e17d5114ed147d555ef4b782d72c902cb816c81c
scratch=$(mktemp -d /tmp/velisse-recovery.XXXXXXXX)
backup=/opt/velisse/backups
name=velisse-restore-qa-$(date +%s)
archive="$backup/staging-$(date -u +%Y%m%dT%H%M%SZ).archive.gz.gpg"
cleanup() {
  docker rm -f -v "$name" >/dev/null 2>&1 || true
  docker exec "$api" node -e 'const fs=require("fs");const m=require("mongoose");(async()=>{if(!fs.existsSync("/tmp/velisse-backup-manifest.json"))return;await m.connect(process.env.MONGODB_URI);if(m.connection.name!=="velisse_staging")throw Error("Wrong DB");const a=JSON.parse(fs.readFileSync("/tmp/velisse-backup-manifest.json"));await m.connection.collection("backup_qa_markers").deleteOne({_id:new m.Types.ObjectId(a.id),marker:a.marker});await m.disconnect()})().catch(()=>process.exit(1))' || echo MARKER_CLEANUP_FAILED
  docker exec "$api" rm -f /tmp/velisse-backup-config.yml /tmp/velisse-backup-manifest.json >/dev/null 2>&1 || true
  case "$scratch" in /tmp/velisse-recovery.*) rm -rf -- "$scratch";; esac
}
trap cleanup EXIT
install -d -m 700 "$backup"
key=/opt/velisse/secrets/backup-encryption.key
if [ ! -f "$key" ]; then openssl rand -base64 48 > "$key"; chmod 600 "$key"; fi
docker cp /opt/velisse/probe-backup.cjs "$api":/app/probe-backup.cjs
docker exec "$api" node /app/probe-backup.cjs
docker cp "$api":/tmp/velisse-backup-config.yml "$scratch/config.yml"
docker cp "$api":/tmp/velisse-backup-manifest.json "$scratch/manifest.json"
chmod 600 "$scratch/config.yml" "$scratch/manifest.json"
docker exec "$api" rm -f /tmp/velisse-backup-config.yml
cp /opt/velisse/verify-backup.js "$scratch/verify.js"
if ! docker run --rm --user 0:0 --entrypoint mongodump --network velisse-staging_default --memory 400m --cpus 0.75 -v "$scratch/config.yml:/qa/config.yml:ro" "$image" --config /qa/config.yml --archive --gzip 2> "$scratch/dump.log" | gpg --batch --yes --pinentry-mode loopback --passphrase-file "$key" --symmetric --cipher-algo AES256 --output "$archive"; then
  sed -E 's#mongodb(\+srv)?://[^ ]+#mongodb://[redacted]#g' "$scratch/dump.log" | tail -5 >&2
  rm -f -- "$archive"
  exit 1
fi
chmod 600 "$archive"
echo "ENCRYPTED_ARCHIVE $(stat -c %s "$archive") bytes"
docker run -d --name "$name" --network none --memory 700m --cpus 0.75 -v /data/db -v "$scratch:/qa:ro" "$image" --bind_ip 127.0.0.1 >/dev/null
for i in $(seq 1 30); do
  if docker exec "$name" mongosh --quiet --eval 'db.adminCommand({ping:1}).ok' 2>/dev/null | grep -qx 1; then break; fi
  sleep 1
done
if ! gpg --batch --pinentry-mode loopback --passphrase-file "$key" --decrypt "$archive" 2>/dev/null | docker exec -i "$name" mongorestore --archive --gzip --nsInclude 'velisse_staging.*' --stopOnError > "$scratch/restore.log" 2>&1; then
  tail -8 "$scratch/restore.log" >&2
  docker logs --tail 5 "$name" >&2
  exit 1
fi
docker exec -u 0 "$name" mongosh --quiet /qa/verify.js
echo "BACKUP_FILE $(basename "$archive")"
echo RECOVERY_COMPLETE
