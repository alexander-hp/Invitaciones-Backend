const manifest = JSON.parse(require('fs').readFileSync('/qa/manifest.json', 'utf8'));
const target = db.getSiblingDB('velisse_staging');
let checked = 0;
for (const [name, count] of Object.entries(manifest.counts)) {
  const actual = target.getCollection(name).countDocuments();
  if (name === 'backup_qa_markers') {
    if (actual !== count + 1) throw new Error('Marker count mismatch');
  } else if (actual !== count) throw new Error('Collection count mismatch: ' + name);
  checked++;
}
const marker = target.backup_qa_markers.findOne({ _id: new ObjectId(manifest.id), marker: manifest.marker });
if (!marker || marker.sample.join(',') !== 'event,invitation,guest') throw new Error('Restored marker mismatch');
print('RESTORE_PASS: ' + checked + ' collection counts and exact marker verified');
