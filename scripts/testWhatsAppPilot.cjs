const assert = require('node:assert/strict');
const env = require('../src/config/env');
const Guard = require('../src/models/WhatsAppSendGuard');
const Log = require('../src/models/WhatsAppMessageLog');
const whatsapp = require('../src/services/whatsappService');
const pilot = require('../src/services/whatsappPilot');

async function main() {
  Object.assign(env, {nodeEnv: 'production', whatsappProvider: 'openwa', whatsappPilotRecipients: ['15550101010'], whatsappPilotDailyLimit: 2,
    openWaBaseUrl: 'http://openwa.invalid', openWaApiKey: 'fixture', openWaSessionId: 'fixture'});
  let count = 0;
  let providerCalls = 0;
  let ack = 'fixture-id';
  Guard.updateOne = async (filter, update, options) => {
    assert.equal(update.$inc.count, 1);
    if (count < filter.count.$lt) { count++; return {matchedCount: 1}; }
    if (options?.upsert) throw Object.assign(Error('duplicate'), {code: 11000});
    return {matchedCount: 0};
  };
  Log.create = async p => ({...p, save: async () => {}});
  global.fetch = async url => {
    providerCalls++;
    const body = url.endsWith('/fixture') ? {status: 'ready', phone: '15550101999'} : url.includes('/contacts/check/') ? {exists: true, whatsappId: '15550101010@c.us'} : {messageId: ack};
    return {ok: true, json: async () => body};
  };
  const guest = {_id: 'guest', name: 'QA', phone: '15550101010'};
  const send = (phone = guest.phone) => whatsapp.sendMessage({owner: 'owner', guest: {...guest, phone}, event: {_id: 'event', title: 'QA'}, invitation: {slug:'qa'}, text: 'QA'});
  await assert.rejects(send('15550101011'), {code: 'WHATSAPP_PILOT_RECIPIENT'});
  assert.equal(providerCalls, 0);
  env.whatsappPilotRecipients = [];
  await assert.rejects(send(), {code: 'WHATSAPP_PILOT_NOT_CONFIGURED'});
  env.whatsappPilotRecipients = ['15550101010'];
  env.whatsappFallbackProvider = 'meta';
  await assert.rejects(send(), {code: 'WHATSAPP_PILOT_FALLBACK_DISABLED'});
  env.whatsappFallbackProvider = '';
  assert.equal((await send()).status, 'sent');
  ack = undefined;
  await assert.rejects(send(), {statusCode: 502});
  const calls = providerCalls;
  await assert.rejects(send(), {code: 'WHATSAPP_PILOT_DAILY_LIMIT'});
  assert.equal(providerCalls, calls);
  assert.equal(count, 2);
  env.whatsappPilotDailyLimit = 3;
  count = 0;
  const concurrent = await Promise.allSettled(Array.from({length: 10}, () => pilot.reserve({phone: guest.phone, normalizePhone: whatsapp.normalizePhone})));
  assert.equal(concurrent.filter(r => r.status === 'fulfilled').length, 3);
  assert(concurrent.filter(r => r.status === 'rejected').every(r => r.reason.code === 'WHATSAPP_PILOT_DAILY_LIMIT'));
  env.whatsappProvider = 'disabled';
  assert.equal((await send('15550101011')).status, 'skipped');
  assert(!pilot.validLimit(NaN));
  assert(!pilot.validRecipients(['not-a-number']));
  console.log('PASS pilot allowlist, fail-closed config, daily attempt cap, missing ACK, manual fallback');
}
main().catch(e => {console.error(e); process.exitCode = 1;});
