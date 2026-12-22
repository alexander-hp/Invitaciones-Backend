const assert = require('node:assert/strict');
const fs = require('node:fs');
const mongoose = require('mongoose');
const crypto = require('node:crypto');

async function main() {
  const uri = process.env.MONGODB_URI;
  assert.equal(new URL(uri).pathname, '/velisse_staging');
  assert.equal(process.env.STRIPE_MODE, 'test');
  assert.equal(process.env.WHATSAPP_PROVIDER, 'disabled');
  await mongoose.connect(uri);
  assert.equal(mongoose.connection.name, 'velisse_staging');
  const db = mongoose.connection.db;
  const collections = await db.listCollections({}, { nameOnly: true }).toArray();
  const counts = {};
  for (const { name } of collections) if (!name.startsWith('system.')) counts[name] = await db.collection(name).countDocuments();
  const marker = crypto.randomUUID();
  const result = await db.collection('backup_qa_markers').insertOne({ marker, createdAt: new Date(), sample: ['event', 'invitation', 'guest'] });
  // Only the config file contains the staging URI. It is copied with root-only permissions.
  fs.writeFileSync('/tmp/velisse-backup-config.yml', `uri: ${JSON.stringify(uri)}\n`, { mode: 0o600 });
  fs.writeFileSync('/tmp/velisse-backup-manifest.json', JSON.stringify({ counts, marker, id: String(result.insertedId) }), { mode: 0o600 });
  console.log('BACKUP_SOURCE_READY', Object.keys(counts).length, 'collections');
}

main().catch(e => { console.error(e.message); process.exitCode = 1; }).finally(() => mongoose.disconnect());
