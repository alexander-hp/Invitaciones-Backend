const assert = require('node:assert/strict');
const { verifyTarget } = require('./prepareProductionDatabase.cjs');

const correct = 'mongodb+srv://velisse_prod_app:fixture@velisse-prod.4e5khpw.mongodb.net/velisse_prod?retryWrites=true&w=majority';
assert.doesNotThrow(() => verifyTarget(correct));
for (const wrong of [
  correct.replace('velisse_prod?', 'velisse_staging?'),
  correct.replace('velisse-prod.4e5khpw.mongodb.net', 'velisse-staging.hhjajk0.mongodb.net'),
  correct.replace('velisse_prod_app', 'admin'),
  correct.replace('mongodb+srv:', 'mongodb:'),
  correct + '&tls=false',
  correct + '&tlsAllowInvalidCertificates=true',
  correct + '&tlsInsecure=true',
  correct + '&dbName=velisse_staging'
]) assert.throws(() => verifyTarget(wrong));
console.log('Production database target guard: OK');
