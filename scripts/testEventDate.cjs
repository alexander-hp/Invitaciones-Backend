const assert = require('node:assert/strict');
const { formatEventDay } = require('../src/utils/eventDate');
for (const timezone of ['America/Mexico_City', 'UTC', 'Asia/Tokyo']) {
  process.env.TZ = timezone;
  assert.equal(formatEventDay('2027-02-14T00:00:00.000Z', 'en-US'), 'Sunday, February 14, 2027');
  assert.equal(formatEventDay('2027-02-14', 'en-US'), 'Sunday, February 14, 2027');
  const timed = new Date('2027-02-14T18:00:00.000Z');
  assert.equal(formatEventDay(timed, 'en-US'), timed.toLocaleDateString('en-US', { dateStyle: 'full' }));
}
assert.equal(formatEventDay('invalid'), '');
console.log('PASS event date formatting in three timezones');
