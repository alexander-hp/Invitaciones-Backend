// Generate restricted acceptance functions, not a public launch configuration.
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

function buildFunctions(spaSource, allowedIp) {
  if (net.isIP(allowedIp) !== 4) throw new Error('Expected an explicit operator IPv4 address');
  const gate = `
function denied() { return { statusCode: 403, statusDescription: 'Forbidden', headers: { 'cache-control': { value: 'no-store' } } }; }
function approved(event) { return event.viewer && event.viewer.ip === ${JSON.stringify(allowedIp)}; }
function validPath(uri) {
  return typeof uri === 'string' && /^\\/[A-Za-z0-9_./-]*$/.test(uri) && uri.indexOf('//') === -1 && !/(?:^|\\/)\\.{1,2}(?:\\/|$)/.test(uri);
}
`;
  const staticSource = `${gate}
var spa = (function () { ${spaSource}\nreturn handler; }());
function handler(event) {
  var request = event.request;
  if (request.method === 'GET' || request.method === 'HEAD') {
    if (request.uri === '/legal.css') return request;
    if (request.uri === '/robots.txt') return { statusCode: 200, headers: { 'content-type': {value: 'text/plain; charset=utf-8'}, 'cache-control': {value: 'no-store'} }, body: 'User-agent: *\\nDisallow: /\\n' };
  }
  if (!approved(event) || (request.method !== 'GET' && request.method !== 'HEAD')) return denied();
  // Exactly one bundled legacy demo has a non-ASCII filename.
  if (request.uri === '/assets/demos/demo_cumplea%C3%B1os.html' || request.uri === '/assets/demos/demo_cumplea\\u00f1os.html') return request;
  if (!validPath(request.uri)) return denied();
  if (/^\\/(?:deployment-inbox|public-app|media|api)(?:\\/|$)/.test(request.uri)) return denied();
  request = spa(event);
  var uri = request.uri;
  if (uri === '/index.html' || /^\\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\\.(?:js|css|json|ico|webmanifest|svg|png|jpe?g|avif|webp|gif|woff2?|ttf|otf|cur|txt)$/.test(uri) || /^\\/assets\\/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(uri)) return request;
  return denied();
}
`;
  const apiSource = `${gate}
function handler(event) {
  var request = event.request;
  if (!approved(event) || !validPath(request.uri) || !/^\\/(?:api(?:\\/|$)|webhook$)/.test(request.uri)) return denied();
  return request;
}
`;
  return { staticSource, apiSource };
}

if (require.main === module) {
  const [spaFile, allowedIp, directory] = process.argv.slice(2);
  if (!directory) throw new Error('Usage: node prepareFinalEdgeFunctions.cjs SPA_SOURCE OPERATOR_IPV4 OUTPUT_DIRECTORY');
  const { staticSource, apiSource } = buildFunctions(fs.readFileSync(spaFile, 'utf8'), allowedIp);
  for (const [name, source] of [['velisse-final-private-spa.js', staticSource], ['velisse-final-private-api.js', apiSource]]) {
    fs.writeFileSync(path.join(directory, name), source, { flag: 'wx', mode: 0o600 });
  }
  console.log('Generated local acceptance functions; no AWS changes');
}
module.exports = { buildFunctions };
