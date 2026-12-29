// Local API only. Never inherit a real AWS profile, bucket, mail service or database.
const crypto = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { S3Client, HeadBucketCommand, CreateBucketCommand, PutBucketCorsCommand } = require('@aws-sdk/client-s3');

const endpoint = 'http://127.0.0.1:14566';
const Bucket = 'velisse-dev-media';
const accessPreview = process.argv.includes('--access-preview');
const origin = accessPreview ? 'http://127.0.0.1:4208' : 'http://127.0.0.1:4204';
const apiPort = accessPreview ? '4008' : '4000';
if (process.env.NODE_ENV === 'production') throw new Error('Development only');
Object.assign(process.env, {
  NODE_ENV: 'development', VELISSE_LOCAL_MEDIA: '1', PORT: apiPort,
  MONGODB_URI: 'mongodb://127.0.0.1:27017/invitaciones',
  JWT_SECRET: crypto.randomBytes(48).toString('hex'),
  CLIENT_URL: origin, FRONTEND_URL: origin, PUBLIC_BASE_URL: origin,
  API_PUBLIC_BASE_URL: `http://127.0.0.1:${apiPort}/api`, PRIVATE_MEDIA_API_BASE_URL: '',
  PRIVATE_MEDIA_ENABLED: 'true', MEDIA_LEGACY_BASE_URLS: '', MEDIA_PUBLIC_BASE_URL: '',
  AWS_ENDPOINT_URL_S3: endpoint, AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: 'false',
  AWS_REGION: 'us-east-1', AWS_S3_BUCKET: Bucket,
  // The browser supplies the bytes after signing; don't attach the SDK's empty-body CRC.
  AWS_REQUEST_CHECKSUM_CALCULATION: 'WHEN_REQUIRED',
  AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'test', AWS_SESSION_TOKEN: '',
  AWS_PROFILE: '', AWS_EC2_METADATA_DISABLED: 'true',
  SMTP_HOST: '', SMTP_SERVICE: '', SMTP_USER: '', SMTP_PASS: '', RESEND_API_KEY: '',
  WHATSAPP_PROVIDER: 'disabled', STRIPE_SECRET_KEY: ''
});

async function prepare() {
  const s3 = new S3Client({endpoint, region: 'us-east-1', forcePathStyle: true, maxAttempts: 1});
  for (let attempt = 0; ; attempt++) {
    try {
      await s3.send(new HeadBucketCommand({ Bucket }));
      break;
    } catch (error) {
      if (error.$metadata?.httpStatusCode === 404) {
        await s3.send(new CreateBucketCommand({ Bucket }));
        break;
      }
      if (attempt >= 35) throw error;
      await wait(1000);
    }
  }
  await s3.send(new PutBucketCorsCommand({Bucket, CORSConfiguration: {CORSRules: [{
    AllowedOrigins: ['http://127.0.0.1:4204', 'http://localhost:4204','http://127.0.0.1:4208'], AllowedMethods: ['GET', 'HEAD', 'PUT'],
    AllowedHeaders: ['*'], ExposeHeaders: ['ETag']
  }]}}));
  s3.destroy();
  console.log('Local media ready');
}

prepare().then(() => {
  if (!process.argv.includes('--prepare-only')) require('../src/server');
}).catch(error => {
  console.error('Local storage unavailable:', error.name, error.code || error.$metadata?.httpStatusCode);
  process.exitCode = 1;
});
