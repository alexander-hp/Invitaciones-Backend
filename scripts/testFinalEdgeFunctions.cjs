const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { buildFunctions } = require('./prepareFinalEdgeFunctions.cjs');
const spaFile = process.argv[2];
if (!spaFile) throw new Error('Pass the real frontend SPA route function');
const { staticSource, apiSource } = buildFunctions(fs.readFileSync(spaFile, 'utf8'), '192.0.2.1');
function run(source) {
  const context = vm.createContext({});
  vm.runInContext(source, context);
  return (uri, method = 'GET', ip = '192.0.2.1') => context.handler({ viewer: { ip }, request: { uri, method } });
}
const spa = run(staticSource), api = run(apiSource);
for (const uri of ['/', '/new/login', '/i/test', '/new/invitations/123/visual-editor']) assert.equal(spa(uri).uri, '/index.html');
for (const uri of ['/index.html', '/main.abc.js', '/ngsw.json', '/manifest.webmanifest', '/assets/runtime-config.js', '/assets/icons/logo.svg']) assert.equal(spa(uri).uri, uri);
for (const uri of ['/assets/demos/demo_cumplea%C3%B1os.html', '/assets/demos/demo_cumplea\u00f1os.html']) assert.equal(spa(uri).uri, uri);
for (const uri of ['/deployment-inbox/a.zip', '/public-app/123abcd/main.js', '/assets/../deployment-inbox/a.js', '/assets/%2e%2e/main.js', '/assets//main.js', '/.env', '/backup.tar.gz', '/media/assets/a.png', '/api/guests', '/unregistered']) assert.equal(spa(uri).statusCode, 403, uri);
assert.equal(spa('/', 'POST').statusCode, 403);
assert.equal(spa('/index.html', 'GET', '192.0.2.2').statusCode, 403);
assert.equal(spa('/legal.css', 'GET', '192.0.2.2').uri, '/legal.css');
assert.equal(spa('/robots.txt', 'GET', '192.0.2.2').statusCode, 200);
assert.equal(spa('/legal.css', 'POST', '192.0.2.2').statusCode, 403);
for (const uri of ['/api', '/api/guests', '/api/assets/file/assets/0123456789abcdef01234567/photo.png', '/webhook']) assert.equal(api(uri, 'POST').uri, uri);
for (const uri of ['/api/../deployment-inbox/a', '/api%2fguests', '/api//guests', '/assets/a.png']) assert.equal(api(uri).statusCode, 403);
assert.equal(api('/api/guests', 'GET', '192.0.2.2').statusCode, 403);
console.log('PASS restricted final edge: SPA routes, static files, API, operator gate, deployment isolation and encoded traversal denial');
