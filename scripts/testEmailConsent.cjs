const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const nodemailer = require('nodemailer');
const env = require('../src/config/env');
env.emailConsentRequired = true;
env.smtpHost = 'smtp.example.test';
env.emailFrom = 'invitaciones@example.test';
env.apiPublicBaseUrl = 'https://api.example.test/api';
const sent = [];
nodemailer.createTransport = () => ({ sendMail: async message => { sent.push(message); return { accepted: [message.to] }; } });
const Guest = require('../src/models/Guest');
const Event = require('../src/models/Event');
const User = require('../src/models/User');
const EmailSuppression = require('../src/models/EmailSuppression');
const consent = require('../src/services/emailConsent');
const email = require('../src/services/emailService');
const { processBatch } = require('./processSesFeedback.cjs');

async function main() {
  await mongoose.connect('mongodb://127.0.0.1:27017', { dbName: 'email_consent_qa_' + crypto.randomBytes(8).toString('hex') });
  let server;
  try {
    await Promise.all([Guest.init(), EmailSuppression.init()]);
    const eventId = new mongoose.Types.ObjectId();
    const otherEvent = new mongoose.Types.ObjectId();
    const owner = (await User.create({ name: 'QA owner', email: 'owner@example.test' }))._id;
    await Event.create([{ _id: eventId, owner, title: 'Consent QA', type: 'boda', date: new Date() }, { _id: otherEvent, owner, title: 'Other QA', type: 'boda', date: new Date() }]);
    const to = 'guest@example.test';
    const guest = await Guest.create({ owner, event: eventId, name: 'Guest', email: to });
    const mail = { to, subject: 'Invitation', text: 'Example', html: '<p>Example</p>', eventId, guestConsent: true };
    await assert.rejects(email.sendMail(mail), { code: 'EMAIL_CONSENT_REQUIRED' });
    guest.emailConsentAddress = to;
    guest.emailConsentAt = new Date();
    await guest.save();
    await email.sendMail(mail);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
    const unsubscribe = new URL(sent[0].headers['List-Unsubscribe'].slice(1, -1));
    assert.equal(unsubscribe.searchParams.get('ngsw-bypass'), 'true');
    assert.equal(consent.verifyToken(unsubscribe.pathname.split('/').pop()).scope, eventId.toString());
    assert(sent[0].text.includes(unsubscribe.href));
    assert(sent[0].html.includes(unsubscribe.href));
    assert.match(sent[0].html, /Dejar de recibir/);
    await assert.rejects(email.sendMail({ ...mail, to: 'changed@example.test' }), { code: 'EMAIL_CONSENT_REQUIRED' });
    await assert.rejects(email.sendMail({ ...mail, to: 'guest@example.test,other@example.test' }), { code: 'EMAIL_RECIPIENT_INVALID' });
    await assert.rejects(email.sendMail({ ...mail, eventId: otherEvent }), { code: 'EMAIL_CONSENT_REQUIRED' });

    const app = require('../src/app');
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const token = consent.tokenFor(to, eventId);
    const url = `http://127.0.0.1:${server.address().port}/api/email-preferences/unsubscribe/${token}`;
    const confirmation = await fetch(url);
    assert.equal(confirmation.status, 200);
    assert.equal(confirmation.headers.get('referrer-policy'), 'same-origin');
    assert.equal(await EmailSuppression.countDocuments(), 0);
    assert.equal((await fetch(url, { method: 'POST', headers: { Origin: 'https://api.example.test' }, body: 'List-Unsubscribe=One-Click' })).status, 200);
    await assert.rejects(email.sendMail(mail), { code: 'EMAIL_SUPPRESSED' });
    await Guest.deleteOne({ _id: guest._id });
    await Guest.create({ owner, event: eventId, name: 'Reimported', email: to, emailConsentAddress: to, emailConsentAt: new Date() });
    await assert.rejects(email.sendMail(mail), { code: 'EMAIL_SUPPRESSED' });
    await email.sendMail({ ...mail, eventId: otherEvent, requested: true });
    const topicArn = 'arn:aws:sns:us-east-1:123456789012:test-feedback';
    const source = 'invitaciones@example.test';
    const message = data => JSON.stringify({ Type: 'Notification', TopicArn: topicArn, Message: JSON.stringify({ mail: { source }, ...data }) });
    const items = [
      { ReceiptHandle: 'permanent', Body: message({ eventType: 'Bounce', bounce: { bounceType: 'Permanent', bouncedRecipients: [{ emailAddress: to }] } }) },
      { ReceiptHandle: 'complaint', Body: message({ eventType: 'Complaint', complaint: { complainedRecipients: [{ emailAddress: 'complaint@example.test' }] } }) },
      { ReceiptHandle: 'temporary', Body: message({ eventType: 'Bounce', bounce: { bounceType: 'Transient', bouncedRecipients: [{ emailAddress: 'temporary@example.test' }] } }) },
      { ReceiptHandle: 'validation', Body: JSON.stringify({ Type: 'Notification', TopicArn: topicArn, Message: 'Successfully validated SNS topic for Amazon SES event publishing.' }) },
      { ReceiptHandle: 'invalid', Body: '{}' }
    ];
    const deleted = [];
    const client = { send: async command => {
      if (command.constructor.name === 'ReceiveMessageCommand') return { Messages: items };
      deleted.push(command.input.ReceiptHandle);
      return {};
    }};
    const result = await processBatch(client, { queueUrl: 'https://example.test/queue', topicArn, source, wait: 0 });
    assert.deepEqual(result, { processed: 4, failed: 1 });
    assert.deepEqual(deleted, ['permanent', 'complaint', 'temporary', 'validation']);
    await assert.rejects(email.sendMail({ ...mail, eventId: otherEvent, requested: true }), { code: 'EMAIL_SUPPRESSED' });
    await assert.rejects(email.sendMail({ ...mail, to: 'complaint@example.test', requested: true }), { code: 'EMAIL_SUPPRESSED' });
    await email.sendMail({ ...mail, to: 'temporary@example.test', requested: true });
    assert.equal(await EmailSuppression.countDocuments({ scope: '*' }), 2);
    console.log('PASS consent, address change, opt-out, reimport, scoped/global suppression, SES feedback acknowledgment');
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
