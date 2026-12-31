// Use a disposable local database; no provider or production credentials.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
Object.assign(process.env, {
  NODE_ENV:'development', JWT_SECRET:crypto.randomBytes(48).toString('hex'),
  SMTP_HOST:'', SMTP_SERVICE:'', RESEND_API_KEY:'', WHATSAPP_PROVIDER:'disabled', PRIVATE_MEDIA_ENABLED:'true'
});
const app = require('../src/app');
const env = require('../src/config/env');
const User = require('../src/models/User');
const Event = require('../src/models/Event');
const Invitation = require('../src/models/Invitation');
const Guest = require('../src/models/Guest');
const dbName = 'access_qa_' + crypto.randomBytes(10).toString('hex');
async function run() {
  await mongoose.connect('mongodb://127.0.0.1:27017', {dbName});
  const server = app.listen(0,'127.0.0.1');
  try {
    await new Promise(resolve => server.once('listening', resolve));
    const base = 'http://127.0.0.1:'+server.address().port;
    const alice = await User.create({name:'QA', email:'host@example.test'});
    const bob = await User.create({name:'Other', email:'other@example.test'});
    const event = await Event.create({owner:alice.id,title:'QA',type:'boda',plan:'essential',
      date:new Date(Date.now()+86400000),planActivatedAt:new Date(),planExpiresAt:new Date(Date.now()+86400000)});
    const guest = await Guest.create({owner:alice.id,event:event.id,name:'Invitado',email:'guest@example.test'});
    const auth = user => jwt.sign({sub:user.id},env.jwtSecret,{expiresIn:'10m'});
    async function call(path,{method='GET',token,body,status=200}={}) {
      const headers = {'Content-Type':'application/json'};
      if (token) headers.Authorization='Bearer '+token;
      const response = await fetch(base+path,{method,headers,body:JSON.stringify(body)});
      assert.equal(response.status,status,method+' '+path+': '+response.status);
      return response;
    }
    const gate = {allowSelfRegistration:true,selfRegRequireApproval:true,selfRegMaxGuests:2,
      selfRegGroup:'Familia',requirePin:true,pinMode:'event',eventPin:'2468'};
    const closed = await Invitation.create({owner:alice._id,event:event._id,slug:'access-qa',status:'published',
      accessMode:'guest_list',publishedContent:{headline:'QA',accessScreen:gate}});
    const queue = '/api/invitations/'+closed.id+'/access-requests';
    const entry = '/api/invitations/public/access-qa';
    const submit = async (email,status,companions=1) => (await call(entry+'/self-register-guest',{method:'POST',status,
      body:{email,name:'Solicitud QA',companions}})).json();
    const pendingList = async () => (await (await call(queue,{token:auth(alice)})).json()).requests;
    const review = (id,approve,status=200) => call(queue+'/'+id,{method:'POST',token:auth(alice),body:{approve},status});
    const enter = async (email,pin,status=200) => (await call(entry+'/guest-access',{method:'POST',body:{email,pin},status})).json();
    await call(queue,{token:auth(bob),status:404});
    const applicant = 'pending@example.test';
    assert.ok((await enter(guest.email,gate.eventPin)).guestSessionToken);
    await submit(applicant,400,2);
    assert.equal((await submit(applicant,202)).guestSessionToken,undefined);
    await submit(applicant,202);
    assert.equal(await Guest.countDocuments({event:event.id,email:applicant}),0);
    assert.equal((await enter(applicant,gate.eventPin)).guestSessionToken,undefined);
    const list = await pendingList();
    assert.equal(list.length,1);
    await call(queue+'/'+list[0]._id,{method:'POST',token:auth(bob),body:{approve:true},status:404});
    await review(list[0]._id,true);
    await review(list[0]._id,true,404);
    const approvedGuest = await Guest.findOne({event:event.id,email:applicant});
    assert.equal(approvedGuest.group,'Familia');
    assert.equal(approvedGuest.status,'pending');
    assert.equal(approvedGuest.allowedCompanions,1);
    await enter(applicant,undefined,401);
    const access = await enter(applicant,gate.eventPin);
    assert.ok(access.guestSessionToken);
    const session = {token:access.guestSessionToken};
    const features = {qrCheckIn:true, vipPasses:true};
    const publicView = await (await call(entry,session)).json();
    assert.deepEqual(publicView.invitation.planFeatures, features);
    const preview = '/api/invitations/'+closed.id+'/preview';
    await call(preview+'?mode=visual',{token:auth(alice),status:409});
    const draft = await call(preview,{token:auth(alice)});
    assert.match(draft.headers.get('cache-control'),/private, no-store/);
    assert.deepEqual((await draft.json()).invitation.planFeatures, features);
    const menu = {mealPreference:'Vegetariano',dietaryRestrictions:'Sin nueces',menuSelection:'Opción B'};
    await call('/api/rsvps/public/access-qa',{...session,method:'POST',status:201,
      body:{guest:approvedGuest.id,email:applicant,name:approvedGuest.name,response:'confirmed',...menu}});
    const activity = await (await call(entry+'/my-status',session)).json();
    for (const [key,value] of Object.entries(menu)) assert.equal(activity.rsvp[key],value);
    const other = await enter(guest.email,gate.eventPin);
    assert.equal((await (await call(entry+'/my-status',{token:other.guestSessionToken})).json()).rsvp,null);
    console.log('PASS QR/VIP in public and private views, menu round-trip and guest isolation');
    assert.equal((await submit(applicant,200)).guest,undefined);
    await submit('not-approved@example.test',202);
    await review((await pendingList())[0]._id,false);
    assert.equal((await pendingList()).length,0);
    assert.equal(await Guest.countDocuments({email:'not-approved@example.test'}),0);
    await Invitation.updateOne({_id:closed.id},{$set:{'publishedContent.accessScreen.selfRegRequireApproval':false}});
    assert.equal((await submit('pin-required@example.test',200)).guestSessionToken,undefined);
    await Invitation.updateOne({_id:closed.id},{$set:{'publishedContent.accessScreen.requirePin':false}});
    assert.ok((await submit('instant@example.test',201)).guestSessionToken);
    await Invitation.updateOne({_id:closed.id},{$set:{'publishedContent.accessScreen.allowSelfRegistration':false}});
    await submit('disabled@example.test',403);
    await Invitation.deleteOne({_id:closed.id});
    console.log('PASS access list, requests, approval, rejection, PIN, duplicate and immediate registration');
  } finally {
    server.close();
    if (mongoose.connection.name === dbName) await mongoose.connection.dropDatabase();
  }
}
run().catch(e=>{ console.error(e); process.exitCode=1; }).finally(()=>mongoose.disconnect());
