const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const mongoose = require('mongoose');

const host = 'velisse-prod.4e5khpw.mongodb.net';
const database = 'velisse_prod';

function verifyTarget(uri) {
  const url = new URL(uri);
  assert.equal(url.protocol, 'mongodb+srv:');
  assert.equal(url.hostname, host);
  assert.equal(url.pathname, '/' + database);
  assert.equal(url.username, 'velisse_prod_app');
  for (const key of url.searchParams.keys()) {
    assert(['retryWrites', 'w', 'appName'].includes(key), 'Unexpected connection option');
  }
}

async function main() {
  assert(process.argv.includes('--initialize-empty-production'), 'Explicit initialization required');
  const uri = fs.readFileSync(0, 'utf8').trim();
  verifyTarget(uri);
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 15000, maxPoolSize: 5, autoIndex: false, autoCreate: false });
  assert.equal(mongoose.connection.name, database);
  const db = mongoose.connection.db;
  assert.equal((await db.command({ ping: 1 })).ok, 1);
  for (const collection of await db.listCollections().toArray()) {
    assert.equal(await db.collection(collection.name).countDocuments(), 0, 'Nonempty production database');
  }
  const modelsDir = path.join(__dirname, '../src/models');
  for (const filename of fs.readdirSync(modelsDir).filter(name => name.endsWith('.js'))) {
    require(path.join(modelsDir, filename));
  }
  let indexes = 0;
  for (const model of Object.values(mongoose.models)) {
    await model.createCollection();
    await model.createIndexes();
    indexes += (await model.collection.indexes()).length;
  }
  const marker = crypto.randomUUID();
  const probes = await db.createCollection('production_setup_probe_' + marker.replaceAll('-', ''));
  try {
    await probes.insertOne({ marker });
    assert.equal(await probes.countDocuments({ marker }), 1);
  } finally {
    await probes.drop();
  }
  await assert.rejects(() => mongoose.connection.client.db('velisse_staging').collection('users').countDocuments({}), error =>
    error.code === 13 || (error.code === 8000 && /not authorized|unauthorized|not allowed/i.test(error.message)));
  console.log(JSON.stringify({ database, models: Object.keys(mongoose.models).length, indexes, writeReadCleaned: true, crossDatabaseDenied: true }));
}

if (require.main === module) {
  main().catch(error => { console.error('Production initialization failed:', error.name, error.code || ''); process.exitCode = 1; })
    .finally(() => mongoose.disconnect());
}
module.exports = { verifyTarget };
