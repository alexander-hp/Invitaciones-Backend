const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const { validateTarget, validateRequest, recordOptOut } = require('./recordEmailOptOut.cjs');
const EmailSuppression = require('../src/models/EmailSuppression');
const { hash, assertNotSuppressed } = require('../src/services/emailConsent');
require('../src/config/env').emailConsentRequired = true;

async function main() {
  assert.equal(validateTarget('staging', 'mongodb+srv://fixture@velisse-staging.hhjajk0.mongodb.net/velisse_staging'), 'velisse_staging');
  assert.throws(() => validateTarget('production', 'mongodb+srv://fixture@velisse-staging.hhjajk0.mongodb.net/velisse_staging'));
  assert.throws(() => validateTarget('staging', 'mongodb://127.0.0.1:27017/velisse_staging'));
  assert.throws(() => validateRequest({ email: 'bad@example.test,other@example.test', eventId: '*' }));
  assert.throws(() => validateRequest({ email: 'guest@example.test' }));
  await mongoose.connect('mongodb://127.0.0.1:27017', { dbName: 'manual_optout_qa_' + crypto.randomBytes(8).toString('hex') });
  try {
    await EmailSuppression.init();
    const id = new mongoose.Types.ObjectId();
    const other = new mongoose.Types.ObjectId();
    await mongoose.connection.db.collection('events').insertOne({ _id: id });
    const email = 'guest@example.test';
    await assert.rejects(recordOptOut({ email, eventId: other.toString() }), /Event not found/);
    const request = { email: ' GUEST@example.test ', eventId: id.toString() };
    assert.deepEqual(await recordOptOut(request), { recorded: true, alreadySuppressed: false });
    assert.deepEqual(await recordOptOut(request), { recorded: true, alreadySuppressed: true });
    await assert.rejects(assertNotSuppressed(email, id), { code: 'EMAIL_SUPPRESSED' });
    await assertNotSuppressed(email, other);
    await EmailSuppression.create({ addressHash: hash(email), scope: '*', reason: 'complaint' });
    assert.deepEqual(await recordOptOut({ email, eventId: '*' }), { recorded: true, alreadySuppressed: true });
    assert.equal((await EmailSuppression.findOne({ addressHash: hash(email), scope: '*' })).reason, 'complaint');
    await assert.rejects(assertNotSuppressed(email, other), { code: 'EMAIL_SUPPRESSED' });
    assert.equal(await EmailSuppression.countDocuments(), 2);
    console.log('PASS manual opt-out: explicit target, idempotent event suppression, preserved complaint, no cross-event block until global');
  } finally {
    assert(mongoose.connection.name.startsWith('manual_optout_qa_'));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
