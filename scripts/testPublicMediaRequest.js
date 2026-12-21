const assert = require('node:assert/strict');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const { isPublicAddress, resolvePublicTarget, requestPublicMedia } = require('../src/utils/publicMediaRequest');

async function main() {
  for (const address of ['0.0.0.0', '10.1.2.3', '127.0.0.1', '169.254.169.254', '172.31.1.2',
    '192.168.1.2', '100.64.0.1', '198.18.0.1', '224.0.0.1', '240.0.0.1', '::1',
    '::ffff:127.0.0.1', 'fd00::1', 'fe80::1', '2001:db8::1', '2002:7f00:1::1', '64:ff9b::a9fe:a9fe']) {
    assert(!isPublicAddress(address), address);
  }
  assert(isPublicAddress('8.8.8.8'));
  assert(isPublicAddress('2606:4700::1111'));
  for (const url of ['http://localhost', 'http://127.1/a.png', 'http://2130706433',
    'http://0x7f000001', 'http://[::ffff:127.0.0.1]', 'http://169.254.169.254/latest/',
    'http://user:pass@8.8.8.8', 'http://8.8.8.8:9000', 'file:///etc/passwd']) {
    await assert.rejects(resolvePublicTarget(url), { statusCode: 400 });
  }
  const mixed = async () => [{ address: '8.8.8.8', family: 4 }, { address: '127.0.0.1', family: 4 }];
  await assert.rejects(resolvePublicTarget('https://cdn.example.com/a.png', mixed), { statusCode: 400 });
  const safe = await resolvePublicTarget('https://cdn.example.com/a.png',
    async () => [{ address: '8.8.8.8', family: 4 }]);
  assert.equal(safe.address, '8.8.8.8');
  assert.equal(safe.url.hostname, 'cdn.example.com');
  await assert.rejects(requestPublicMedia('http://127.0.0.1/secret'), { statusCode: 400 });
  const originalRequest = https.request;
  let outbound = 0;
  try {
    https.request = (_url, options, onResponse) => {
      outbound++;
      assert.equal(options.agent, false);
      options.lookup('example.com', {}, (error, address, family) => {
        assert.ifError(error);
        assert.equal(address, '8.8.8.8');
        assert.equal(family, 4);
      });
      const request = new EventEmitter();
      request.end = () => {
        const incoming = Readable.from([]);
        incoming.statusCode = 302;
        incoming.headers = { location: 'http://169.254.169.254/latest/meta-data/' };
        onResponse(incoming);
      };
      return request;
    };
    await assert.rejects(requestPublicMedia('https://8.8.8.8/image.jpg', { redirects: 3 }), { statusCode: 400 });
    assert.equal(outbound, 1, 'Must never contact the redirect target');
    https.request = (_url, _options, onResponse) => {
      const request = new EventEmitter();
      request.end = () => {
        const incoming = Readable.from([Buffer.alloc(8), Buffer.alloc(8)]);
        incoming.statusCode = 200;
        incoming.headers = { 'content-type': 'image/png' };
        onResponse(incoming);
      };
      return request;
    };
    await assert.rejects(requestPublicMedia('https://8.8.8.8/image.png', { method: 'GET', maxBytes: 10 }), { statusCode: 413 });
  } finally {
    https.request = originalRequest;
  }
  console.log('Public media rejects internal IPs, encoded hosts, mixed DNS, unsafe redirects and oversized responses: OK');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
