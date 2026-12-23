// Run inside the isolated pilot API container. Never connect this test to Atlas.
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const crypto = require('node:crypto');
const env = require('../src/config/env');
const User = require('../src/models/User');
const Event = require('../src/models/Event');
const Guest = require('../src/models/Guest');
const Invitation = require('../src/models/Invitation');
const Log = require('../src/models/WhatsAppMessageLog');
const Guard = require('../src/models/WhatsAppSendGuard');
const app = require('../src/app');

async function main() {
  const uri = new URL(env.mongoUri);
  assert.equal(uri.hostname, 'velisse-whatsapp-pilot-mongo');
  assert.equal(uri.pathname, '/velisse_whatsapp_pilot');
  assert.equal(env.nodeEnv, 'production');
  assert.equal(env.whatsappProvider, 'openwa');
  assert.equal(env.whatsappPilotDailyLimit, 1);
  assert.equal(env.whatsappPilotRecipients.length, 1);
  assert.equal(env.openWaBaseUrl, 'http://openwa:2785');
  assert.equal(env.openWaMediaBaseUrl, 'http://velisse-whatsapp-pilot-api.internal:4000/api');
  assert(!env.stripeSecretKey && !env.smtpHost && !env.smtpService && !env.s3Bucket && !env.whatsappFallbackProvider);
  const phone = env.whatsappPilotRecipients[0];
  const suffix = crypto.randomBytes(6).toString('hex');
  await mongoose.connect(env.mongoUri, {serverSelectionTimeoutMS: 10000});
  let server;
  try {
    await Promise.all([User.init(), Event.init(), Guest.init(), Invitation.init(), Log.init(), Guard.init()]);
    assert.equal(await Guard.countDocuments(), 0, 'Pilot database must be empty');
    const owner = await User.create({name:'Velisse pilot QA',email:`whatsapp-pilot-${suffix}@example.test`});
    const event = await Event.create({owner:owner._id,title:'Velisse - evento de prueba',type:'otro',date:new Date(Date.now()+86400000),plan:'essential',planActivatedAt:new Date(),planExpiresAt:new Date(Date.now()+86400000),status:'draft'});
    const invitation = await Invitation.create({owner:owner._id,event:event._id,slug:`test-not-published-${suffix}`,status:'draft',content:{headline:'Pase de prueba',subheadline:'No valido para acceso'}});
    const guest = await Guest.create({owner:owner._id,event:event._id,name:'Invitado de prueba',phone,allowedCompanions:1,tableName:'Mesa de prueba'});
    const denied = await Guest.create({owner:owner._id,event:event._id,name:'QA bloqueado',phone:'15550101011'});
    const token = jwt.sign({sub:String(owner._id)},env.jwtSecret,{expiresIn:'10m'});
    server = app.listen(4000,'0.0.0.0');
    await new Promise(resolve => server.once('listening',resolve));
    async function send(g) {
      return fetch(`http://127.0.0.1:4000/api/guests/${g._id}/whatsapp`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({messageType:'invitation',attachPass:true,messageBody:'Velisse: prueba tecnica del pase personalizado. No es una invitacion real ni permite acceso.'}),signal:AbortSignal.timeout(90000)});
    }
    const blocked = await send(denied);
    assert.equal(blocked.status,403);
    assert.equal(await Guard.countDocuments(),0);
    console.log('PASS_RECIPIENT_DENIED');
    const image = await fetch(`http://127.0.0.1:4000/api/guests/${guest._id}/pass-image`,{headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(40000)});
    assert.equal(image.status,200);
    const png=Buffer.from(await image.arrayBuffer());
    assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
    console.log('PASS_DOWNLOAD_PNG_BYTES='+png.length);
    const result = await send(guest);
    if (result.status !== 200) {
      const log = await Log.findOne({guest:guest._id}).sort({createdAt:-1});
      // Report only the phase and bounded status, never the signed URL, number or response body.
      console.error(`PILOT_SEND_HTTP=${result.status} ATTEMPT_RESERVED=${Boolean(await Guard.findOne())} LOG_STATUS=${['pending','failed','sent','skipped'].includes(log?.status)?log.status:'none'}`);
    }
    assert.equal(result.status,200,`Pilot send HTTP ${result.status}`);
    const body=await result.json();
    assert.equal(body.status,'sent');
    const log=await Log.findOne({guest:guest._id,status:'sent'});
    assert(log?.messageId && log.payload?.media?.type==='image');
    assert.equal((await Guest.findById(guest._id)).communicationStatus,'sent');
    console.log('PASS_SIGNED_PASS_SENT_WITH_MESSAGE_ID');
    const repeated=await send(guest);
    assert.equal(repeated.status,429);
    assert.equal(await Log.countDocuments({guest:guest._id,status:'sent'}),1);
    assert.equal((await Guard.findOne()).count,1);
    console.log('PASS_DAILY_LIMIT_NO_SECOND_SEND');
  } finally {
    if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
    await mongoose.disconnect();
  }
}
main().then(()=>process.exit(0)).catch(e=>{console.error('PASS_PILOT_FAILED: '+(e.code||e.name||'error'));process.exit(1);});
