const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');

async function main() {
  const name = process.argv[2];
  assert(/^production-\d{8}T\d{6}Z\.archive\.gz\.cms$/.test(name));
  const [accessKeyId, secretAccessKey] = fs.readFileSync(0, 'utf8').trim().split('\n');
  assert(accessKeyId && secretAccessKey);
  const file = '/qa/backup.cms';
  const size = fs.statSync(file).size;
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  const digest = hash.digest();
  const sha256 = digest.toString('hex');
  const s3 = new S3Client({ region: 'us-east-1', credentials: { accessKeyId, secretAccessKey } });
  try {
    const result = await s3.send(new PutObjectCommand({ Bucket: 'kyndrasoft-velisse-prod-backups', Key: 'daily/' + name,
      Body: fs.createReadStream(file), ContentLength: size, ChecksumSHA256: digest.toString('base64'),
      ContentType: 'application/octet-stream', ServerSideEncryption: 'AES256', Metadata: { sha256 }, IfNoneMatch: '*' }));
    assert(result.VersionId, 'Versioning required');
    console.log('UPLOAD_OK', name, size, sha256, result.VersionId);
  } finally { s3.destroy(); }
}
main().catch(error => { console.error('Production backup upload failed:', error.name); process.exitCode = 1; });
