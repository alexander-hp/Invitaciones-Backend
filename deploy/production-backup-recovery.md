# Production recovery drill

Use an authorized recovery session separate from the Lightsail application host. The production recovery key is a base64-encoded PEM stored in SSM SecureString (`/velisse/production/backup-recovery-key`). The writer host holds only the public certificate. Do not print, upload or retain the private key or decrypted archive. The database in this drill is local to a disposable container with networking disabled, not Atlas.

## Restore an exact snapshot

The following was exercised in CloudShell on 2026-12-22 with MongoDB 8. The tiny RAM-backed filesystem in CloudShell requires a reduced index-build free-space threshold for this small test archive only. For a larger archive use a trusted recovery host with appropriately sized encrypted scratch storage and normal index-build settings.

```bash
set -Eeuo pipefail
umask 077
: "${BACKUP_KEY:?Choose a specific daily/production-...archive.gz.cms key}"
[[ "$BACKUP_KEY" =~ ^daily/production-[0-9]{8}T[0-9]{6}Z\.archive\.gz\.cms$ ]]
B=kyndrasoft-velisse-prod-backups
H=$(mktemp -d /dev/shm/velisse-prod-restore.XXXXXX)
N=velisse-prod-restore-qa-$(date +%s)-$$
cleanup() {
  docker rm -fv "$N" >/dev/null 2>&1 || true
  case "$H" in /dev/shm/velisse-prod-restore.*) rm -rf -- "$H";; esac
}
trap cleanup EXIT
IMAGE=mongo@sha256:409c6c0c62512e19f2b24460e17d5114ed147d555ef4b782d72c902cb816c81c
aws s3api get-object --bucket "$B" --key "$BACKUP_KEY" "$H/backup.cms" \
  --query Metadata.sha256 --output text > "$H/expected.sha256"
test "$(sha256sum "$H/backup.cms" | cut -d ' ' -f 1)" = "$(cat "$H/expected.sha256")"
aws ssm get-parameter --name /velisse/production/backup-recovery-key \
  --with-decryption --query Parameter.Value --output text | base64 -d > "$H/key.pem"
openssl cms -decrypt -binary -inform DER -in "$H/backup.cms" \
  -inkey "$H/key.pem" -out "$H/backup.archive.gz"
rm -f "$H/key.pem"
gzip -t "$H/backup.archive.gz"
docker run -d --name "$N" --network none \
  --tmpfs /data/db:rw,size=256m --tmpfs /data/configdb:rw,size=32m \
  "$IMAGE" --bind_ip 127.0.0.1 --wiredTigerCacheSizeGB 0.25 \
  --setParameter indexBuildMinAvailableDiskSpaceMB=10 >/dev/null
for i in $(seq 1 15); do
  if docker exec "$N" mongosh --quiet --eval 'db.adminCommand({ping:1}).ok' 2>/dev/null | grep -qx 1; then break; fi
  sleep 2
done
docker exec "$N" mongosh --quiet --eval 'db.adminCommand({ping:1}).ok' | grep -qx 1
docker exec -i "$N" mongorestore --archive --gzip --nsInclude 'velisse_prod.*' \
  --stopOnError < "$H/backup.archive.gz" > "$H/restore.log" 2>&1
tail -1 "$H/restore.log"
docker exec "$N" mongosh --quiet --eval '
  const d=db.getSiblingDB("velisse_prod"), c=d.getCollectionNames();
  let docs=0, idx=0;
  for (const n of c) { docs+=d[n].countDocuments({}); idx+=d[n].getIndexes().length; }
  printjson({collections:c.length, documents:docs, indexes:idx});
  if (!d.emailsendguards.getIndexes().some(x=>x.expireAfterSeconds===0)) quit(1);
'
```

Record the snapshot hash, restore result, counts and application-level checks of known synthetic records; do not disclose restored personal data. Verify cleanup of the container and scratch paths. The 2026-12-22 20:24 UTC snapshot restored 614 documents, 29 collections and 169 indexes with zero failed documents, the known visual draft/publication, two confirmed RSVPs and the email guard TTL index. The database may change after snapshot time; compare against the snapshot, not a later live count.

This backup covers MongoDB, not S3 media bytes, Stripe, DNS or runtime credentials. Keep media versioning/retention and separate secret recovery; a broader disaster recovery exercise must cover those dependencies. Logical backups of an active shared Atlas cluster are not a guaranteed point-in-time snapshot. Do not restore over live production during a drill.
