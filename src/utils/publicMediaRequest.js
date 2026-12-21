const dns = require('node:dns').promises;
const net = require('node:net');
const http = require('node:http');
const https = require('node:https');

const blocked = new net.BlockList();
for (const [ip, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3]
]) blocked.addSubnet(ip, prefix, 'ipv4');
const globalV6 = new net.BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
for (const [ip, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) {
  blocked.addSubnet(ip, prefix, 'ipv6');
}

function isPublicAddress(ip) {
  const version = net.isIP(ip);
  if (version === 4) return !blocked.check(ip, 'ipv4');
  return version === 6 && globalV6.check(ip, 'ipv6') && !blocked.check(ip, 'ipv6');
}

function invalidDestination() {
  return Object.assign(new Error('La URL debe apuntar a un recurso publico HTTP o HTTPS.'), { statusCode: 400 });
}

async function resolvePublicTarget(value, lookup = dns.lookup) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) throw invalidDestination();
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(hostname)) {
    if (!isPublicAddress(hostname)) throw invalidDestination();
    return { url, address: hostname, family: net.isIP(hostname) };
  }
  if (!hostname.includes('.') || /\.(localhost|local|internal|test|invalid)$/.test(hostname.replace(/\.$/, ''))) throw invalidDestination();
  const addresses = await lookup(hostname, { all: true });
  if (!addresses.length || addresses.some(record => !isPublicAddress(record.address))) throw invalidDestination();
  return { url, ...addresses[0] };
}

// Pin the checked IP to the actual socket, while preserving the HTTP Host and TLS hostname.
async function requestPublicMedia(value, { method = 'HEAD', headers = {}, maxBytes = 0, redirects = 0 } = {}) {
  const { url, address, family } = await resolvePublicTarget(value);
  const transport = url.protocol === 'https:' ? https : http;
  const response = await new Promise((resolve, reject) => {
    const request = transport.request(url, {
      method, headers, agent: false, family,
      signal: AbortSignal.timeout(8000),
      lookup: (_host, options, callback) => options.all
        ? callback(null, [{ address, family }]) : callback(null, address, family)
    }, incoming => {
      const status = incoming.statusCode;
      const result = { status, ok: status >= 200 && status < 300,
        headers: new Headers(incoming.headers) };
      if (!maxBytes || !result.ok) {
        incoming.destroy();
        return resolve(result);
      }
      if (Number(incoming.headers['content-length']) > maxBytes) {
        incoming.destroy();
        return reject(Object.assign(new Error('La imagen supera el limite permitido'), { statusCode: 413 }));
      }
      let bytes = 0;
      const chunks = [];
      incoming.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > maxBytes) {
          incoming.destroy();
          return reject(Object.assign(new Error('La imagen supera el limite permitido'), { statusCode: 413 }));
        }
        chunks.push(chunk);
      });
      incoming.on('error', reject);
      incoming.on('aborted', () => reject(new Error('Respuesta de media incompleta')));
      incoming.on('end', () => resolve({ ...result, buffer: Buffer.concat(chunks) }));
    });
    request.on('error', reject);
    request.end();
  });
  if ([301, 302, 303, 307, 308].includes(response.status) && response.headers.get('location')) {
    if (redirects <= 0) throw invalidDestination();
    return requestPublicMedia(new URL(response.headers.get('location'), url), { method, headers, maxBytes, redirects: redirects - 1 });
  }
  return response;
}

module.exports = { isPublicAddress, resolvePublicTarget, requestPublicMedia };
