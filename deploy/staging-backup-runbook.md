# Staging: encrypted off-instance backups

The daily backup is explicitly restricted to MongoDB `velisse_staging` and
Stripe test mode. Do not reuse it unchanged for live production. It streams
the dump through authenticated CMS encryption (AES-256-GCM, RSA-OAEP SHA-256)
before uploading. The private recovery key never resides on Lightsail.

## AWS configuration

- Region: `us-east-1`; bucket: `kyndrasoft-velisse-staging-backups`.
- Public access blocked, versioning enabled, SSE-S3, TLS required. The
  `daily/` prefix expires after 30 days; noncurrent versions after 7 days.
- Recovery key: SSM SecureString `/velisse/staging/backup-recovery-key`
  (base64-encoded DER private key), encrypted with KMS
  `alias/velisse-staging-backup-recovery`. Preserve the key while matching
  archives exist. Restrict decryption to recovery administrators.
- Backup writer IAM user only has `s3:PutObject` to `daily/*`. Its credential
  is stored as a named systemd encrypted credential on the instance, not in Git.
  It cannot read, list or delete backups or decrypt the recovery key.

## Install and monitor

Install the shell script and uploader under `/opt/velisse` with root ownership
and modes 0700 and 0600 respectively. Ensure `secrets/backup-public.pem` is
the matching X.509 public certificate and `secrets/backup-writer.cred` is a
systemd credential named `velisse-backup-writer` containing the access key ID
and secret access key on two separate lines. Do not log either value.

Install `velisse-staging-backup.{service,timer}` under `/etc/systemd/system/`,
then run `sudo systemctl daemon-reload` and
`sudo systemctl enable --now velisse-staging-backup.timer`. Daily execution
is 09:00 UTC plus up to five minutes jitter. To test manually:

```bash
sudo systemctl start velisse-staging-backup.service
sudo journalctl -u velisse-staging-backup.service -n 15 --no-pager
systemctl list-timers velisse-staging-backup.timer
```

Look for `UPLOAD_OK`, `BACKUP_OK`, and a new S3 object. A successful upload
alone does not prove recovery; periodically run a separate restore test.

## Recovery drill (CloudShell or isolated recovery host)

Use a trusted AWS session with S3 read and SSM/KMS decrypt privileges. Set
`BACKUP_KEY` to a specific `daily/staging-...archive.gz.cms` object. Use RAM or
an encrypted scratch volume large enough for the dump. Do not restore over
Atlas or any running application database.

```bash
set -euo pipefail
umask 077
H=$(mktemp -d /dev/shm/velisse-restore.XXXXXX)
trap 'rm -rf -- "$H"' EXIT
B=kyndrasoft-velisse-staging-backups
aws s3api get-object --bucket "$B" --key "$BACKUP_KEY" "$H/backup.cms" \
  --query 'Metadata.sha256' --output text > "$H/expected.sha256"
test "$(sha256sum "$H/backup.cms" | cut -d ' ' -f 1)" = "$(cat "$H/expected.sha256")"
aws ssm get-parameter --name /velisse/staging/backup-recovery-key \
  --with-decryption --query Parameter.Value --output text | base64 -d | \
  openssl pkey -inform DER -out "$H/private.pem"
openssl cms -decrypt -inform DER -in "$H/backup.cms" \
  -inkey "$H/private.pem" -out "$H/archive.gz"
gzip -t "$H/archive.gz"
```

Then restore the archive into a disposable local MongoDB matching the source
major version (8), with networking disabled and no exposed port. Check the
restore exit code and collection/index counts. Destroy the disposable database
and scratch data after verification. Never use `--drop` against the live URI.

## Scope and limitations

These are MongoDB logical backups only. They do not capture media object
contents, application secrets, Stripe data or DNS. Live production requires
its own database, bucket, independent key, backup/media retention policy and
fresh recovery drill before accepting customer data. Atlas shared clusters
do not guarantee a point-in-time consistent dump during concurrent writes;
measure recovery requirements before moving to paid production traffic.

## Verification on 2026-12-22 UTC

- The first encrypted S3 upload succeeded. A separate AWS CloudShell session
  downloaded the object, matched its SHA-256 metadata, retrieved the recovery
  key from SSM, authenticated/decrypted the CMS archive and passed `gzip -t`.
- The systemd service was also started manually and uploaded a second
  versioned object successfully. The timer is enabled.
- A previous full local restore verified 27 collection counts and a test
  marker. A full restore directly from S3 was attempted in CloudShell but
  blocked by its container runtime (cgroup configuration). Repeat that part
  on a trusted isolated recovery host before declaring disaster recovery ready.
