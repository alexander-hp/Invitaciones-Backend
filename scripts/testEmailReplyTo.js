const assert = require('node:assert/strict');
const nodemailer = require('nodemailer');
const env = require('../src/config/env');
const service = require('../src/services/emailService');
const quota = require('../src/services/emailQuota');

async function main() {
  const original = nodemailer.createTransport;
  const originalRate = quota.reserveGlobalRate;
  const sent = [];
  const options = [];
  try {
    Object.assign(env, { smtpService: '', smtpHost: 'smtp.example.test', smtpPort: 587, smtpSecure: false, smtpRequireTls: true, emailConsentRequired: false, emailFrom: 'Velisse <invitaciones@mail.example.test>', emailReplyTo: 'soporte@example.test' });
    quota.reserveGlobalRate = async () => {};
    nodemailer.createTransport = config => {
      options.push(config);
      return { sendMail: async message => { sent.push(message); return { accepted: [message.to] }; } };
    };
    await service.sendMail({ to: 'guest@example.test', subject: 'QA' });
    await service.sendMail({ to: 'soporte@example.test', subject: 'Contacto', replyTo: 'visitor@example.test' });
    env.emailReplyTo = '';
    await service.sendMail({ to: 'guest@example.test', subject: 'QA without default' });
    assert.equal(options[0].requireTLS, true);
    assert.equal(sent[0].replyTo, 'soporte@example.test');
    assert.equal(sent[1].replyTo, 'visitor@example.test');
    assert.equal(sent[2].replyTo, undefined);
    console.log('PASS: SMTP TLS configuration and default/explicit Reply-To');
  } finally { nodemailer.createTransport = original; quota.reserveGlobalRate = originalRate; }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
