const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const base = 'http://127.0.0.1:4000/api';
const inbox = 'http://velisse-staging-mailpit:8025/api/v1';
const email = `reset-${crypto.randomUUID()}@example.test`;
const before = crypto.randomBytes(24).toString('base64url');
const after = crypto.randomBytes(24).toString('base64url');
async function api(path, body, expected) {
  const response = await fetch(base + path, { method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body) });
  assert.equal(response.status,expected,`${path}: HTTP ${response.status}`);
  return response.json();
}
async function main() {
  assert.equal(new URL(process.env.MONGODB_URI).pathname,'/velisse_staging');
  assert.equal(process.env.SMTP_HOST,'velisse-staging-mailpit');
  assert.equal(process.env.STRIPE_MODE,'test');
  assert.equal(process.env.WHATSAPP_PROVIDER,'disabled');
  await api('/auth/register',{name:'Reset Probe',email,password:before,role:'organizer'},201);
  await api('/auth/password-reset',{email},200);
  let message;
  for(let i=0;i<10;i++) {
    const box=await (await fetch(inbox+'/messages')).json();
    message=box.messages.find(m=>m.To?.some(t=>t.Address===email));
    if(message)break;
    await new Promise(r=>setTimeout(r,500));
  }
  assert(message,'Reset email not received');
  const details=await (await fetch(inbox+'/message/'+message.ID)).json();
  const match=(details.Text+' '+details.HTML).match(/https:\/\/d3rcpqu85e5dwp\.cloudfront\.net\/new\/password-reset\/confirm\?token=([a-f0-9]{64})/);
  assert(match,'No correct reset link');
  await api('/auth/password-reset/confirm',{token:match[1],password:after},200);
  await api('/auth/login',{email,password:after},200);
  await api('/auth/password-reset/confirm',{token:match[1],password:before},400);
  await api('/auth/login',{email,password:before},401);
  console.log('PASS: SMTP captured actual reset email, valid staging link, single-use token, new password accepted, old password rejected');
}
main().catch(e=>{console.error(e.message);process.exitCode=1}).finally(async()=>{
  if(new URL(process.env.MONGODB_URI).pathname !== '/velisse_staging' || process.env.SMTP_HOST !== 'velisse-staging-mailpit' || process.env.STRIPE_MODE !== 'test') return;
  const mongoose = require('mongoose');
  try {
    await mongoose.connect(process.env.MONGODB_URI);
    assert.equal(mongoose.connection.name,'velisse_staging');
    await require('../src/models/User').deleteOne({email});
  } finally { await mongoose.disconnect(); }
});
