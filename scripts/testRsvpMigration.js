const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const { migrate } = require('./migrateRsvpDuplicates');

async function main() {
  const connection = await mongoose.createConnection('mongodb://127.0.0.1:27017', {
    dbName: 'rsvp_migration_test_' + crypto.randomBytes(8).toString('hex'), autoIndex: false
  }).asPromise();
  try {
    const db = connection.db;
    const c = db.collection('rsvps');
    const event = new mongoose.Types.ObjectId();
    const guest = new mongoose.Types.ObjectId();
    const old = { _id: new mongoose.Types.ObjectId(), event, guest, response: 'declined', updatedAt: new Date(1000) };
    const current = { _id: new mongoose.Types.ObjectId(), event, guest, invitation: null,
      response: 'confirmed', companions: 2, customAnswers: [{ key: 'menu', value: 'fish' }], updatedAt: new Date(2000) };
    await c.insertMany([old, current]);
    await db.collection('rsvpactivities').insertOne({ event, rsvp: old._id, metadata: { test: true } });
    assert.equal((await migrate(db)).length, 1);
    assert.equal(await c.countDocuments(), 2);
    const result = await migrate(db, { apply: true });
    assert.equal(result[0].archived, 1);
    assert.deepEqual(await c.findOne({ _id: current._id }), current);
    assert.deepEqual((await db.collection('rsvp_duplicate_archive').findOne({ _id: old._id })).original, old);
    const activity = await db.collection('rsvpactivities').findOne({ event });
    assert.equal(String(activity.rsvp), String(current._id));
    assert.equal(String(activity.metadata.originalRsvpId), String(old._id));
    assert.equal(activity.metadata.test, true);
    await assert.rejects(c.insertOne({ ...old, _id: new mongoose.Types.ObjectId() }), { code: 11000 });
    assert.equal((await migrate(db, { apply: true })).length, 0);
    console.log('RSVP archive, activity references, idempotency and unique indexes: OK');
  } finally {
    assert(connection.name.startsWith('rsvp_migration_test_'));
    await connection.dropDatabase();
    await connection.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
