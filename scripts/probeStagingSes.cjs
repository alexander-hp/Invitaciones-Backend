const assert = require('node:assert/strict');
const fs = require('node:fs');
const nodemailer = require('nodemailer');

async function main() {
  assert.equal(new URL(process.env.MONGODB_URI).pathname, '/velisse_staging');
  assert.equal(process.env.STRIPE_MODE, 'test');
  const [user, pass] = fs.readFileSync(0, 'utf8').trim().split('\n');
  const transport = nodemailer.createTransport({ host: 'email-smtp.us-east-1.amazonaws.com', port: 465, secure: true, auth: { user, pass }, connectionTimeout: 15000, socketTimeout: 20000 });
  await transport.verify();
  console.log('SES_SMTP_TLS_AUTH_OK');
  const result = await transport.sendMail({ from: 'Velisse <invitaciones@mail.velisse.kyndrasoft.com>', to: 'success@simulator.amazonses.com', replyTo: 'soporte@kyndrasoft.com', subject: 'Velisse SMTP staging QA', text: 'Prueba del transporte SMTP sin destinatarios reales.' });
  assert.equal(result.accepted.length, 1);
  console.log('SES_SIMULATOR_ACCEPTED');
  transport.close();
}

main().catch(e => { console.error(e.code || e.message, e.responseCode || ''); process.exitCode = 1; });
