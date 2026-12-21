const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const env = require('../src/config/env');

// Run with RSVP writes paused. Every removed row is preserved in the archive.
async function migrate(db, { apply = false } = {}) {
  const rsvps = db.collection('rsvps');
  const archive = db.collection('rsvp_duplicate_archive');
  const activity = db.collection('rsvpactivities');
  const results = [];
  for (const [identity, type] of [['guest', 'objectId'], ['emailNormalized', 'string']]) {
    const cursor = rsvps.aggregate([
      { $match: { [identity]: { $type: type } } },
      { $sort: { updatedAt: -1, createdAt: -1, _id: -1 } },
      { $group: { _id: { event: '$event', invitation: { $ifNull: ['$invitation', null] },
        identity: '$' + identity }, ids: { $push: '$_id' }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } }
    ], { allowDiskUse: true });
    for await (const group of cursor) {
      const rows = await rsvps.find({ _id: { $in: group.ids } }).sort({ updatedAt: -1, createdAt: -1, _id: -1 }).toArray();
      if (rows.length < 2) continue;
      const [canonical, ...duplicates] = rows;
      // Do not merge responses that appear to belong to distinct guests.
      const guests = new Set(rows.filter(row => row.guest).map(row => String(row.guest)));
      const conflict = guests.size > 1;
      results.push({ identity, responses: rows.length, archived: apply && !conflict ? duplicates.length : 0, conflict });
      if (!apply || conflict) continue;
      for (const row of duplicates) {
        const archiveRecord = { canonicalId: canonical._id, archivedAt: new Date(), original: row, reason: identity };
        await archive.updateOne({ _id: row._id }, { $setOnInsert: archiveRecord }, { upsert: true });
        const saved = await archive.findOne({ _id: row._id });
        assert.equal(String(saved.canonicalId), String(canonical._id), 'Archive points to a different response; review manually');
        // Preserve historical activities, including an explicit link to their original response.
        await activity.updateMany({ rsvp: row._id }, { $set: { rsvp: canonical._id, 'metadata.originalRsvpId': row._id } });
        const removed = await rsvps.deleteOne({ _id: row._id, updatedAt: row.updatedAt });
        assert.equal(removed.deletedCount, 1, 'Response changed during maintenance; stop and review archive');
      }
    }
  }
  if (apply && !results.some(row => row.conflict)) {
    for (const [identity, type] of [['guest', 'objectId'], ['emailNormalized', 'string']]) {
      await rsvps.createIndex({ event: 1, invitation: 1, [identity]: 1 },
        { unique: true, partialFilterExpression: { [identity]: { $type: type } } });
    }
  }
  return results;
}

async function main() {
  const apply = process.argv.includes('--apply');
  await mongoose.connect(env.mongoUri, { autoIndex: false, autoCreate: false });
  if (apply && process.env.RSVP_MIGRATION_CONFIRM_DB !== mongoose.connection.name) {
    throw new Error('Set RSVP_MIGRATION_CONFIRM_DB to the exact target database after backup and pausing writes');
  }
  const results = await migrate(mongoose.connection.db, { apply });
  console.log(JSON.stringify({ apply, groups: results, archived: results.reduce((sum, row) => sum + row.archived, 0) }, null, 2));
  if (results.some(row => row.conflict) || (!apply && results.length)) process.exitCode = 1;
}

if (require.main === module) {
  main().catch(error => { console.error('RSVP migration failed:', error.code || error.message); process.exitCode = 1; })
    .finally(() => mongoose.disconnect());
}

module.exports = { migrate };
