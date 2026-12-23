const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const crypto = require('node:crypto');
const env = require('../src/config/env');
const Guard = require('../src/models/WhatsAppSendGuard');
const pilot = require('../src/services/whatsappPilot');
const whatsapp = require('../src/services/whatsappService');

async function main() {
  const name = `whatsapp_pilot_qa_${crypto.randomBytes(8).toString('hex')}`;
  await mongoose.connect('mongodb://127.0.0.1:27028', {dbName: name, serverSelectionTimeoutMS: 10000});
  try {
    assert.equal(mongoose.connection.name, name);
    await Guard.init();
    Object.assign(env, {nodeEnv:'production', whatsappFallbackProvider:'', whatsappPilotRecipients:['15550101010'], whatsappPilotDailyLimit:5});
    const reserve = (phone, now) => pilot.reserve({phone, now, normalizePhone:whatsapp.normalizePhone});
    const day = new Date('2030-01-01T12:00:00Z');
    await assert.rejects(reserve('15550101011', day), {code:'WHATSAPP_PILOT_RECIPIENT'});
    const results = await Promise.allSettled(Array.from({length:30}, () => reserve('15550101010', day)));
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 5);
    assert(results.filter(r => r.status === 'rejected').every(r => r.reason.code === 'WHATSAPP_PILOT_DAILY_LIMIT'));
    assert.equal((await Guard.findById('pilot:2030-01-01')).count, 5);
    await reserve('15550101010', new Date('2030-01-02T00:00:00Z'));
    assert.equal((await Guard.findById('pilot:2030-01-02')).count, 1);
    console.log('PASS MongoDB atomic pilot quota: 30 concurrent requests, 5 reserved, 25 denied; daily reset');
  } finally {
    if (mongoose.connection.name === name) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
}
main().catch(e => {console.error(e); process.exitCode = 1;});
