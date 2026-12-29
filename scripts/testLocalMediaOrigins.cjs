const assert = require('node:assert/strict');
const {randomBytes} = require('node:crypto');

Object.assign(process.env, {
  NODE_ENV:'development', VELISSE_LOCAL_MEDIA:'1', PRIVATE_MEDIA_ENABLED:'true',
  AWS_ENDPOINT_URL_S3:'http://127.0.0.1:14566', AWS_S3_BUCKET:'velisse-dev-media',
  MEDIA_PUBLIC_BASE_URL:'', MEDIA_LEGACY_BASE_URLS:'', PRIVATE_MEDIA_API_BASE_URL:'',
  JWT_SECRET:randomBytes(48).toString('hex')
});
const env = require('../src/config/env');
const owner = 'a'.repeat(24);
const key = 'covers/' + owner + '/photo.png';
const api = port => 'http://127.0.0.1:' + port + '/api';
const load = () => {
  delete require.cache[require.resolve('../src/services/privateMedia')];
  return require('../src/services/privateMedia');
};
for (const port of [4008,4000]) {
  env.port = port;
  env.apiPublicBaseUrl = api(port);
  const media = load();
  const own = api(port) + '/assets/file/' + key;
  assert.equal(media.reference(key),own);
  const other = api(port === 4000 ? 4008 : 4000) + '/assets/file/' + key + '?ticket=old';
  assert.equal(media.canonicalize(other),own);
  const signed = new URL(media.ownerView(other,owner));
  assert.equal(signed.port,String(port));
  assert.ok(media.verifyTicket(key,signed.searchParams.get('ticket')));
  assert.equal(media.ownerView(other,'b'.repeat(24)),own);
  for (const bad of [api(port === 4000 ? 4008 : 4000),api(4010),'http://localhost:4008/api','http://example.test/api',api(port)+'?invalid']) {
    env.apiPublicBaseUrl = bad;
    assert.throws(()=>media.reference(key),/canonical HTTPS/);
  }
}
env.apiPublicBaseUrl = api(4008);
env.port = 4008;
env.nodeEnv = 'production';
assert.throws(()=>load().reference(key),/canonical HTTPS/);
env.nodeEnv = 'development';
process.env.VELISSE_LOCAL_MEDIA = '0';
assert.throws(()=>load().reference(key),/canonical HTTPS/);
console.log('PASS local media origins, cross-port re-signing, owner isolation, HTTPS guard');
