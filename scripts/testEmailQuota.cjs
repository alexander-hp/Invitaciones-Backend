const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const nodemailer = require('nodemailer');
const env = require('../src/config/env');

Object.assign(env, { nodeEnv: 'development', smtpHost: 'smtp.example.test', smtpService: '', emailFrom: 'qa@example.test', emailConsentRequired: true, apiPublicBaseUrl: 'https://example.test/api', emailDailyOwnerLimit: 100, emailSendRateLimit: 100 });
const attempts = [];
nodemailer.createTransport = () => ({ sendMail: async message => {
  attempts.push(message.to);
  if (message.to.startsWith('reject')) throw Object.assign(Error('SMTP refused'), { responseCode: 550 });
  if (message.to.startsWith('timeout')) throw Error('SMTP outcome unknown');
  return { accepted: [message.to] };
} });

const Event = require('../src/models/Event');
const User = require('../src/models/User');
const Guest = require('../src/models/Guest');
const Guard = require('../src/models/EmailSendGuard');
const EventMember = require('../src/models/EventMember');
const email = require('../src/services/emailService');
const quota = require('../src/services/emailQuota');
const consent = require('../src/services/emailConsent');
const app = require('../src/app');

async function main() {
  await mongoose.connect('mongodb://127.0.0.1:27017', { dbName: `email_quota_qa_${crypto.randomBytes(8).toString('hex')}` });
  let server;
  try {
    await Promise.all([Event.init(), User.init(), Guest.init(), Guard.init(), EventMember.init()]);
    const owner = await User.create({ name: 'Owner QA', email: 'owner@example.test' });
    const collaborator = await User.create({ name: 'Collaborator QA', email: 'collaborator@example.test' });
    const makeEvent = (extra = {}) => Event.create({ owner: owner._id, title: 'Quota QA', type: 'boda', date: new Date(), ...extra });
    const event = await makeEvent();
    const other = await makeEvent();
    const makeGuest = (e, address, extra = {}) => Guest.create({ owner: owner._id, event: e._id, name: address, email: address, emailConsentAddress: address, emailConsentAt: new Date(), ...extra });
    const prior = await makeGuest(event, 'prior@example.test', { lastMessageChannel: 'email', lastMessageSentAt: new Date(), communicationStatus: 'sent' });
    const guests = await Promise.all(Array.from({ length: 30 }, (_, i) => makeGuest(event, `test${i}@example.test`)));
    const send = (e, g, kind = 'invitation') => email.sendMail({ to: g.email, subject: 'QA email', eventId: e._id, guestConsent: true, deliveryKind: kind });
    const counters = async e => {
      const fresh = await Event.findById(e._id).select('+emailQuotaUsed +emailAcceptedCount');
      return [fresh.emailQuotaUsed, fresh.emailAcceptedCount];
    };
    const concurrent = await Promise.allSettled(guests.map(g => send(event, g)));
    assert.equal(concurrent.filter(r => r.status === 'fulfilled').length, 24);
    assert(concurrent.filter(r => r.status === 'rejected').every(r => r.reason.code === 'EMAIL_QUOTA_EXCEEDED'));
    assert.deepEqual(await counters(event), [25, 25]);
    await Guest.deleteOne({ _id: prior._id });
    await assert.rejects(send(event, guests[0], 'reminder'), { code: 'EMAIL_QUOTA_EXCEEDED' });

    const g = await makeGuest(other, 'resend@example.test');
    const duplicates = await Promise.allSettled(Array.from({ length: 5 }, () => send(other, g)));
    assert.equal(duplicates.filter(r => r.status === 'fulfilled').length, 1);
    assert(duplicates.filter(r => r.status === 'rejected').every(r => r.reason.code === 'EMAIL_DUPLICATE'));
    await send(other, g, 'reminder');
    assert.deepEqual(await counters(other), [2, 2]);
    const rejected = await makeGuest(other, 'reject@example.test');
    await assert.rejects(send(other, rejected), { responseCode: 550 });
    assert.deepEqual(await counters(other), [2, 2]);
    const timeout = await makeGuest(other, 'timeout@example.test');
    await assert.rejects(send(other, timeout), /outcome unknown/);
    assert.deepEqual(await counters(other), [3, 2]);
    const blocked = await makeGuest(other, 'blocked@example.test', { emailConsentAt: null });
    await assert.rejects(send(other, blocked), { code: 'EMAIL_CONSENT_REQUIRED' });
    await consent.unsubscribe(consent.tokenFor(g.email, other._id));
    await assert.rejects(send(other, g, 'thanks'), { code: 'EMAIL_SUPPRESSED' });
    assert.deepEqual(await counters(other), [3, 2]);

    // The individual and bulk HTTP endpoints share the same persistent quota.
    await EventMember.create({ owner: owner._id, event: event._id, user: collaborator._id, email: collaborator.email, role: 'client', permissions: ['manage_guests', 'view_metrics'], status: 'active' });
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}/api`;
    const request = async (path, user, body, expected = 200) => {
      const response = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + jwt.sign({ sub: user.id }, env.jwtSecret), 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
      const result = await response.json();
      assert.equal(response.status, expected, JSON.stringify(result));
      return result;
    };
    const external = { messageType: 'external_link', externalUrl: 'https://example.test/invitation' };
    const full = await request(`/guests/${guests[0].id}/send-email`, collaborator, external, 402);
    assert.equal(full.code, 'EMAIL_QUOTA_EXCEEDED');
    const bulk = await request(`/events/${event.id}/send-email`, owner, { ...external, confirm: true, guestIds: guests.slice(0, 3).map(g => g.id) });
    assert.deepEqual([bulk.sent, bulk.skipped, bulk.failed], [0, 3, 0]);
    const empty = await request(`/events/${other.id}/send-email`, owner, { ...external, confirm: true, guestIds: [] });
    assert.equal(empty.requested, 0);
    const metrics = (await request(`/dashboard/event/${event.id}`, collaborator)).metrics;
    assert.deepEqual([metrics.emailSent, metrics.emailQuotaUsed, metrics.emailQuotaLimit], [25, 25, 25]);
    const summary = (await request('/dashboard/summary', owner)).metrics;
    assert.equal(summary.emailSent, 27);

    // A paid upgrade increases the limit without resetting prior consumption.
    await Event.updateOne({ _id: event._id }, { $set: { plan: 'essential', planExpiresAt: new Date(Date.now() + 86400000) } });
    await request(`/guests/${guests[0].id}/send-email`, collaborator, external);
    assert.deepEqual(await counters(event), [26, 26]);
    env.emailDailyOwnerLimit = 1;
    await assert.rejects(send(other, rejected, 'thanks'), { code: 'EMAIL_DAILY_LIMIT' });
    assert.deepEqual(await counters(other), [3, 2]);
    env.emailDailyOwnerLimit = 100;
    env.emailDailyGlobalLimit = 1;
    await assert.rejects(send(other, rejected, 'thanks'), { code: 'EMAIL_GLOBAL_DAILY_LIMIT' });
    assert.deepEqual(await counters(other), [3, 2]);
    env.emailDailyGlobalLimit = 10000;
    const expired = await makeEvent({ planExpiresAt: new Date(Date.now() - 86400000) });
    await assert.rejects(send(expired, await makeGuest(expired, 'expired@example.test')), { code: 'EMAIL_EVENT_UNAVAILABLE' });
    env.emailSendRateLimit = 1;
    const rateResults = await Promise.allSettled(Array.from({ length: 8 }, () => quota.reserveGlobalRate()));
    assert(rateResults.some(r => r.status === 'rejected' && r.reason.code === 'EMAIL_RATE_LIMIT'));
    assert.equal(attempts.length, 29);
    console.log('PASS: concurrent event cap, legacy migration, repeat/duplicate, SMTP failure and timeout, consent, owner/collaborator HTTP routes, metrics, upgrade, daily and global throttles. No real SMTP.');
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
