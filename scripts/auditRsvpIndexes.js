const mongoose = require('mongoose');
const env = require('../src/config/env');

async function main() {
  await mongoose.connect(env.mongoUri, { autoIndex: false, autoCreate: false });
  const collection = mongoose.connection.collection('rsvps');
  const indexes = await collection.indexes();
  const duplicateGroups = {};
  const requiredIndexes = [];
  for (const [identity, type] of [['guest', 'objectId'], ['emailNormalized', 'string']]) {
    const rows = await collection.aggregate([
      { $match: { [identity]: { $type: type } } },
      { $group: { _id: { event: '$event', invitation: { $ifNull: ['$invitation', null] },
        identity: '$' + identity }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $group: { _id: null, groups: { $sum: 1 }, responses: { $sum: '$count' } } }
    ]).toArray();
    duplicateGroups[identity] = { groups: rows[0]?.groups || 0, responses: rows[0]?.responses || 0 };
    const expected = { event: 1, invitation: 1, [identity]: 1 };
    const exists = indexes.some(index => index.unique === true &&
      JSON.stringify(index.key) === JSON.stringify(expected) &&
      index.partialFilterExpression?.[identity]?.$type === type);
    requiredIndexes.push({ identity, exists });
  }
  console.log(JSON.stringify({ duplicateGroups, requiredIndexes, indexes: indexes.map(index => ({
    name: index.name, key: index.key, unique: !!index.unique
  })) }, null, 2));
  if (requiredIndexes.some(index => !index.exists) || Object.values(duplicateGroups).some(value => value.groups)) {
    process.exitCode = 1;
  }
}

main().catch(error => { console.error('RSVP index audit failed:', error.code || error.name); process.exitCode = 1; })
  .finally(() => mongoose.disconnect());
