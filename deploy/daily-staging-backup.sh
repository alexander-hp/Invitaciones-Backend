#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
api=velisse-staging-api-1
image=mongo@sha256:409c6c0c62512e19f2b24460e17d5114ed147d555ef4b782d72c902cb816c81c
root=/opt/velisse
scratch=$(mktemp -d /tmp/velisse-daily-backup.XXXXXXXX)
name="staging-$(date -u +%Y%m%dT%H%M%SZ).archive.gz.cms"
cleanup() { case "$scratch" in /tmp/velisse-daily-backup.*) rm -rf -- "$scratch";; esac; }
trap cleanup EXIT
exec 9>/run/lock/velisse-staging-backup.lock
flock -n 9 || { echo 'Backup already running'; exit 1; }
test -r "$root/secrets/backup-public.pem"
test -r "$root/secrets/backup-writer.cred"
docker exec "$api" node -e 'const uri=process.env.MONGODB_URI;if(new URL(uri).pathname!=="/velisse_staging"||process.env.STRIPE_MODE!=="test")throw Error("Not staging");process.stdout.write("uri: "+JSON.stringify(uri)+"\n")' > "$scratch/config.yml"
docker run --rm --user 0:0 --entrypoint mongodump --network velisse-staging_default --memory 400m --cpus 0.5 -v "$scratch/config.yml:/qa/config.yml:ro" "$image" --config /qa/config.yml --archive --gzip 2> "$scratch/dump.log" | openssl cms -encrypt -binary -stream -outform DER -aes-256-gcm -recip "$root/secrets/backup-public.pem" -keyopt rsa_padding_mode:oaep -keyopt rsa_oaep_md:sha256 -out "$scratch/$name"
test -s "$scratch/$name"
rm -f "$scratch/config.yml"
docker cp "$scratch/$name" "$api":/tmp/velisse-daily-backup.cms
trap 'docker exec -u 0 "$api" rm -f /tmp/velisse-daily-backup.cms >/dev/null 2>&1 || true; cleanup' EXIT
docker cp "$root/upload-staging-backup.cjs" "$api":/app/upload-staging-backup.cjs
systemd-creds decrypt --name=velisse-backup-writer "$root/secrets/backup-writer.cred" - | docker exec -u 0 -i "$api" node /app/upload-staging-backup.cjs "$name"
echo "BACKUP_OK $name"
