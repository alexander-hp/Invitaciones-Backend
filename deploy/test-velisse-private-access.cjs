const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, 'velisse-private-access.pac'), 'utf8'), context);
const route = host => context.FindProxyForURL(`https://${host}/`, host);
for (const host of ['d3rcpqu85e5dwp.cloudfront.net', 'D3QKHRBM36G9QM.CLOUDFRONT.NET', 'velisse.kyndrasoft.com']) {
  assert.equal(route(host), 'PROXY 10.203.194.1:3128');
}
for (const host of ['accounts.google.com', 'openwa-prod-velisse.kyndrasoft.com', 'velisse.kyndrasoft.com.example.com', 'd3qkhrbm36g9qm.cloudfront.net.example.com', '127.0.0.1']) {
  assert.equal(route(host), 'DIRECT');
}
console.log('PASS: exact beta host routing; Google and unrelated traffic remain direct');
