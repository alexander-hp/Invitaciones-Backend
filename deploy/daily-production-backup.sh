#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
root=/opt/velisse
secrets="$root/secrets"
tools_image=mongo@sha256:409c6c0c62512e19f2b24460e17d5114ed147d555ef4b782d72c902cb816c81c
api_image=${VELISSE_BACKUP_API_IMAGE:-velisse-api:04bd1bd}
scratch=$(mktemp -d /dev/shm/velisse-prod-backup.XXXXXXXX)
name="production-$(date -u +%Y%m%dT%H%M%SZ).archive.gz.cms"
cleanup() { case "$scratch" in /dev/shm/velisse-prod-backup.*) rm -rf -- "$scratch";; esac; }
trap cleanup EXIT
exec 9>/run/lock/velisse-production-backup.lock
flock -n 9 || { echo 'Production backup already running'; exit 1; }
test -r "$secrets/backup-prod-public.pem"
test -r "$secrets/backup-prod-writer.cred"
test -r "$secrets/mongodb-prod.cred"
# Only the short-lived configuration resides in RAM. Never select the staging URI.
systemd-creds decrypt --name=velisse-mongodb-prod "$secrets/mongodb-prod.cred" - | \
  docker run --rm -i --network none --entrypoint node "$api_image" -e 'const fs=require("fs"),a=require("node:assert/strict");const uri=fs.readFileSync(0,"utf8").trim(),u=new URL(uri);a.equal(u.protocol,"mongodb+srv:");a.equal(u.hostname,"velisse-prod.4e5khpw.mongodb.net");a.equal(u.pathname,"/velisse_prod");a.equal(u.username,"velisse_prod_app");process.stdout.write("uri: "+JSON.stringify(uri)+"\n")' > "$scratch/config.yml"
docker run --rm --user 0:0 --entrypoint mongodump --memory 400m --cpus 0.5 \
  -v "$scratch/config.yml:/qa/config.yml:ro" "$tools_image" --config /qa/config.yml --archive --gzip 2> "$scratch/dump.log" | \
  openssl cms -encrypt -binary -stream -outform DER -aes-256-gcm -recip "$secrets/backup-prod-public.pem" \
    -keyopt rsa_padding_mode:oaep -keyopt rsa_oaep_md:sha256 -out "$scratch/$name"
test -s "$scratch/$name"
rm -f "$scratch/config.yml"
systemd-creds decrypt --name=velisse-backup-prod-writer "$secrets/backup-prod-writer.cred" - | \
  docker run --rm -i --user 0:0 --memory 350m --cpus 0.5 --entrypoint node \
  -v "$root/upload-production-backup.cjs:/app/upload-production-backup.cjs:ro" \
  -v "$scratch/$name:/qa/backup.cms:ro" "$api_image" /app/upload-production-backup.cjs "$name"
echo "PRODUCTION_BACKUP_OK $name"
