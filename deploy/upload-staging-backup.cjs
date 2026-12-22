const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');

async function main() {
  assert.equal(new URL(process.env.MONGODB_URI).pathname, '/velisse_staging');
  assert.equal(process.env.STRIPE_MODE, 'test');
  const name = process.argv[2];
  assert(/^staging-\d{8}T\d{6}Z\.archive\.gz\.cms$/.test(name));
  const [accessKeyId, secretAccessKey] = fs.readFileSync(0, 'utf8').trim().split('\n');
  assert(accessKeyId && secretAccessKey);
  const body = fs.readFileSync('/tmp/velisse-daily-backup.cms');
  const sha256 = crypto.createHash('sha256').update(body).digest('hex');
  const s3 = new S3Client({ region: 'us-east-1', credentials: { accessKeyId, secretAccessKey } });
  const result = await s3.send(new PutObjectCommand({ Bucket: 'kyndrasoft-velisse-staging-backups', Key: 'daily/' + name, Body: body, ContentType: 'application/octet-stream', ServerSideEncryption: 'AES256', Metadata: { sha256 }, IfNoneMatch: '*' }));
  assert(result.VersionId, 'Versioning expected');
  console.log('UPLOAD_OK', name, body.length, sha256, result.VersionId);
}
main().catch(e => { console.error(e.name || 'Backup upload failed'); process.exitCode = 1; });
