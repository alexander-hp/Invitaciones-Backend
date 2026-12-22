const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const Template = require('../src/models/VisualDesignTemplate');
const User = require('../src/models/User');
const Invitation = require('../src/models/Invitation');
const Usage = require('../src/models/VisualTemplateUsage');

// One-time migration of the verified beta seed rows, preserving their catalog IDs.
const seeds = [
  { id: '6b2acbb4af98f57911894129', name: 'Villa L’Orangerie · Atelier', key: 'villa-orangerie' },
  { id: '6b2acbb4af98f5791189412a', name: 'Mis XV Borgoña Real', key: 'xv-burgundy' },
  { id: '6b2acbb4af98f5791189412b', name: 'Bautizo & Baby Shower Celestial', key: 'baby-celestial' }
];

async function migrate(ownerId, entries, apply) {
  const owner = await User.findOne({ _id: ownerId, email: 'qa-beta-mxz2jonk@example.test' });
  assert(owner, 'Expected synthetic seed owner');
  const ids = entries.map(seed => seed.id);
  const original = await Template.find({ _id: { $in: ids } }).lean();
  assert.equal(original.length, entries.length);
  for (const seed of entries) {
    const row = original.find(t => String(t._id) === seed.id);
    assert.equal(row.name, seed.name);
    assert(row.status === 'featured' && row.isPublic);
    assert(String(row.owner) === String(ownerId) || (row.systemKey === seed.key && !row.owner));
    assert.equal(await Template.countDocuments({ systemKey: seed.key, _id: { $ne: row._id } }), 0);
  }
  assert.equal(await Invitation.countDocuments({ sourceVisualTemplate: { $in: ids }, owner: { $ne: ownerId } }), 0, 'Non-QA template use exists');
  assert.equal(await Usage.countDocuments({ template: { $in: ids } }), 0, 'Existing commission records require review');
  if (!apply) return { eligible: entries.length, modified: 0 };
  await Template.createIndexes();
  let modified = 0;
  for (const seed of entries) {
    const result = await Template.updateOne({ _id: seed.id, name: seed.name, owner: ownerId, status: 'featured', systemKey: { $exists: false } }, {
      $set: { systemKey: seed.key, authorName: 'Velisse Studio · Oficial', authorRewardPercent: 0, usageCount: 0 },
      $unset: { owner: 1 }
    });
    modified += result.modifiedCount;
  }
  assert.equal(await Template.countDocuments({ _id: { $in: ids }, systemKey: { $in: entries.map(seed => seed.key) }, owner: { $exists: false }, authorRewardPercent: 0 }), entries.length);
  return { eligible: entries.length, modified };
}

async function main() {
  const uri = process.env.MONGODB_URI;
  const target = new URL(uri);
  assert.equal(target.hostname, 'velisse-prod.4e5khpw.mongodb.net');
  assert.equal(target.pathname, '/velisse_prod');
  assert.equal(target.username, 'velisse_prod_app');
  await mongoose.connect(uri);
  try {
    console.log(JSON.stringify(await migrate('6b2ac8c6e7245866b31e1d51', seeds, process.argv.includes('--apply-exact-beta-seeds'))));
  } finally { await mongoose.disconnect(); }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { migrate };
