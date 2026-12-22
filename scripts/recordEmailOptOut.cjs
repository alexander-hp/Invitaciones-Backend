const assert = require('node:assert/strict');
const fs = require('node:fs');
const mongoose = require('mongoose');
const crypto = require('node:crypto');
const EmailSuppression = require('../src/models/EmailSuppression');

const targets = {
  staging: { host: 'velisse-staging.hhjajk0.mongodb.net', db: 'velisse_staging' },
  production: { host: 'velisse-prod.4e5khpw.mongodb.net', db: 'velisse_prod' }
};

function validateTarget(environment, uri) {
  const expected = targets[environment];
  assert(expected, 'Explicit staging or production target required');
  const url = new URL(uri);
  assert.equal(url.protocol, 'mongodb+srv:');
  assert.equal(url.hostname, expected.host);
  assert.equal(url.pathname, '/' + expected.db);
  return expected.db;
}

function validateRequest(input) {
  assert(input && typeof input.email === 'string', 'Recipient required');
  const email = input.email.trim().toLowerCase();
  assert(email.length <= 254 && /^[^\s,@<>;]+@[^\s,@<>;]+\.[^\s,@<>;]+$/.test(email), 'Invalid recipient');
  const scope = input.eventId === '*' ? '*' : String(input.eventId || '');
  assert(scope === '*' || /^[a-fA-F0-9]{24}$/.test(scope), 'Explicit event ID or * required');
  return { addressHash: crypto.createHash('sha256').update(email).digest('hex'), scope: scope.toLowerCase() };
}

async function recordOptOut(input) {
  const { addressHash, scope } = validateRequest(input);
  if (scope !== '*') {
    assert(await mongoose.connection.db.collection('events').findOne({ _id: new mongoose.Types.ObjectId(scope) }, { projection: { _id: 1 } }), 'Event not found');
  }
  try {
    const result = await EmailSuppression.updateOne({ addressHash, scope }, {
      $setOnInsert: { addressHash, scope, reason: 'unsubscribe' }
    }, { upsert: true });
    return { recorded: true, alreadySuppressed: result.upsertedCount === 0 };
  } catch (error) {
    if (error.code !== 11000) throw error;
    return { recorded: true, alreadySuppressed: true };
  }
}

async function main() {
  const [environment, confirmation] = process.argv.slice(2);
  assert.equal(confirmation, '--confirm-recipient-opt-out');
  const db = validateTarget(environment, process.env.MONGODB_URI);
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  validateRequest(input);
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
  try {
    assert.equal(mongoose.connection.name, db);
    await EmailSuppression.init();
    console.log(JSON.stringify(await recordOptOut(input)));
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) main().catch(() => { console.error('Opt-out could not be recorded; verify target, input and database access.'); process.exitCode = 1; });
module.exports = { validateTarget, validateRequest, recordOptOut };
