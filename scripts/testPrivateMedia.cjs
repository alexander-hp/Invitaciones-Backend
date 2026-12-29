// Uses an isolated local Mongo database and dummy S3 credentials. Never contacts AWS.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

process.env.NODE_ENV = 'production';
process.env.JWT_SECRET = 'media-test-' + crypto.randomBytes(32).toString('hex');
process.env.PRIVATE_MEDIA_ENABLED = 'true';
process.env.API_PUBLIC_BASE_URL = 'https://velisse.example.org/api';
process.env.PRIVATE_MEDIA_API_BASE_URL = 'https://media-gateway.example.org/api';
process.env.MEDIA_PUBLIC_BASE_URL = 'https://beta.example.org/media';
process.env.MEDIA_LEGACY_BASE_URLS = 'https://previous.example.org/media,https://previous.example.org/api/assets/file';
process.env.AWS_REGION = 'us-east-1';
process.env.AWS_S3_BUCKET = 'velisse-fixture-private';
process.env.AWS_ACCESS_KEY_ID = 'AKIAFIXTUREONLY12345';
process.env.AWS_SECRET_ACCESS_KEY = 'fixture-not-a-real-credential';
process.env.AWS_SESSION_TOKEN = '';
process.env.SMTP_HOST = '';
process.env.SMTP_SERVICE = '';
process.env.RESEND_API_KEY = '';
process.env.WHATSAPP_PROVIDER = 'disabled';

const env = require('../src/config/env');
const media = require('../src/services/privateMedia');
const app = require('../src/app');
const User = require('../src/models/User');
const Event = require('../src/models/Event');
const Invitation = require('../src/models/Invitation');
const AlbumAsset = require('../src/models/AlbumAsset');
const Guest = require('../src/models/Guest');
const Member = require('../src/models/EventMember');
const Template = require('../src/models/VisualDesignTemplate');
const { signGuestSession } = require('../src/utils/guestSession');

const oid = () => new mongoose.Types.ObjectId();
const ticket = url => new URL(url).searchParams.get('ticket');
function assertSigned(url, key) { assert(media.verifyTicket(key, ticket(url)), 'Expected object-bound read ticket'); }
function assertUnsigned(url) { assert.equal(ticket(url), null); }

async function main() {
  const local = new URL(process.env.MEDIA_TEST_MONGO_URI || 'mongodb://127.0.0.1:27271/media_qa');
  assert.equal(local.protocol, 'mongodb:');
  assert.equal(local.hostname, '127.0.0.1');
  assert(['27271','27017'].includes(local.port));
  assert.equal(local.pathname, '/media_qa');
  assert(!local.username && !local.password);
  const database = 'media_qa_' + crypto.randomBytes(8).toString('hex');
  await mongoose.connect(`mongodb://127.0.0.1:${local.port}/${database}`, { serverSelectionTimeoutMS: 5000 });
  let server;
  try {
    await Promise.all([User.init(), Event.init(), Invitation.init(), AlbumAsset.init(), Guest.init(), Member.init(), Template.init()]);
    const alice = await User.create({ name: 'Media owner', email: 'owner@example.test' });
    const bob = await User.create({ name: 'Other account', email: 'other@example.test' });
    const event = await Event.create({ owner: alice._id, title: 'Media QA', type: 'otro', date: new Date(Date.now()+86400000), plan: 'essential', planActivatedAt: new Date(), planExpiresAt: new Date(Date.now()+86400000) });
    const otherEvent = oid();
    const key = (folder, owner, scope, name) => `${folder}/${owner}/${scope}/${name}`;
    const published = key('covers',alice.id,event.id,'published.png');
    const draft = key('covers',alice.id,event.id,'draft.png');
    const unused = key('assets',alice.id,event.id,'unused.png');
    const cross = key('assets',bob.id,otherEvent,'cross.png');
    const otherScope = key('assets',alice.id,otherEvent,'other-event.png');
    const pending = key('album',alice.id,event.id,'pending.png');
    const approved = key('album',alice.id,event.id,'approved.png');
    const attachment = key('whatsapp-media',alice.id,event.id,'private.pdf');
    const ref = media.reference;
    assert(ref(published).startsWith('https://media-gateway.example.org/api/assets/file/'));
    assert.equal(env.apiPublicBaseUrl, 'https://velisse.example.org/api');
    const content = { coverImageUrl: ref(published), gallery: [ref(cross),ref(otherScope),ref(attachment)], privateAlbumEnabled:true,
      privateAlbum:[ref(unused)], visualDesign:{ active:true,assets:[{url:ref(unused)}],sections:[] }, accessScreen:{eventPin:'4321'} };
    const invitation = await Invitation.create({ owner:alice._id,event:event._id,slug:'media-qa',status:'published',accessMode:'open',content:{coverImageUrl:ref(draft), privateAlbumEnabled:true},publishedContent:content });
    const guest = await Guest.create({ owner:alice._id,event:event._id,name:'Guest QA',email:'guest@example.test' });
    await AlbumAsset.create([{ owner:alice._id,event:event._id,invitation:invitation._id,guest:guest._id,key:pending,url:ref(pending),status:'pending' },{ owner:alice._id,event:event._id,invitation:invitation._id,key:approved,url:ref(approved),status:'approved' }]);
    server = app.listen(0,'127.0.0.1');
    await new Promise(resolve=>server.once('listening',resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const auth = user => jwt.sign({sub:user.id},env.jwtSecret,{expiresIn:'10m'});
    async function call(path,{method='GET',token,body,status=200}={}) {
      const response=await fetch(base+path,{method,redirect:'manual',headers:{...(token?{Authorization:`Bearer ${token}`} : {}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
      assert.equal(response.status,status,`${method} ${path}: ${response.status}`);
      return response;
    }
    const publicPath='/api/invitations/public/media-qa';
    const getView = async token => (await (await call(publicPath,{token})).json()).invitation;
    const view=await getView();
    assert.equal(view.content.coverImageUrl.split('?')[0],ref(published));
    assertSigned(view.content.coverImageUrl,published);
    for (const url of view.content.gallery) assertUnsigned(url);
    assert.equal(view.content.privateAlbum,undefined);
    assert.equal(view.content.accessScreen.eventPin,undefined);
    assert.equal(view.content.visualDesign.assets.length,0);
    const editor=(await (await call('/api/invitations',{token:auth(alice)})).json()).invitations[0];
    assertSigned(editor.content.coverImageUrl,draft);
    const unrelated=(await (await call('/api/invitations',{token:auth(bob)})).json()).invitations;
    assert.equal(unrelated.length,0);
    await call('/api/invitations/preview/media-qa',{token:auth(bob),status:404});
    const previewPath = '/api/invitations/'+invitation.id+'/preview';
    await call(previewPath,{status:401});
    await call(previewPath,{token:auth(bob),status:404});
    await call('/api/invitations/invalid/preview',{token:auth(alice),status:400});
    await call(previewPath+'?mode=visual',{token:auth(alice),status:409});
    const previewResponse = await call(previewPath,{token:auth(alice)});
    assert.equal(previewResponse.headers.get('cache-control'),'private, no-store');
    assertSigned((await previewResponse.json()).invitation.content.coverImageUrl,draft);
    const unsent = await Invitation.create({
      owner:alice._id,event:event._id,slug:'draft-qa',status:'draft',accessMode:'open',
      content:{template:'boda-jardin-imperial',headline:'',visualDesignDraft:{sections:[{title:'Preview QA'}]}}
    });
    const byId = '/api/invitations/'+unsent.id+'/preview';
    const visual = (await (await call(byId+'?mode=visual',{token:auth(alice)})).json()).invitation;
    assert.equal(visual.content.template,'visual-builder');
    assert.equal(visual.content.visualDesign.active,true);
    assert.equal(visual.content.visualDesign.sections[0].title,'Preview QA');
    const original = (await (await call(byId,{token:auth(alice)})).json()).invitation;
    assert.equal(original.content.template,'boda-jardin-imperial');
    assert.equal(original.content.headline,'');
    const keyTitle = 'div.ji-hero-inner-content__h1__ji-hero-headline__1';
    const texts = '/api/invitations/'+unsent.id+'/text-drafts';
    const textSave = await call(texts,{method:'PUT',token:auth(alice),body:{
      template:original.content.template,revision:unsent.updatedAt,entries:[[keyTitle,'Nora y Alex']]
    }});
    const textState = await textSave.json();
    assert.equal(textState.shared.headline,'Nora y Alex');
    const formSave = await call('/api/invitations/'+unsent.id+'/draft',{method:'PATCH',token:auth(alice),body:{
      revision:textState.revision,fields:{},content:{headline:'Ada y Luis'},rsvpSettings:{},clear:['content.musicUrl','rsvpSettings.deadline']
    }});
    const savedForm = (await formSave.json()).invitation;
    assert.equal(savedForm.textDrafts,undefined);
    assert.deepEqual(savedForm.editedSections,['content']);
    const redundant = {revision:savedForm.updatedAt,fields:{},content:{},rsvpSettings:{},clear:['content.musicUrl','rsvpSettings.deadline']};
    const retry = await call('/api/invitations/'+unsent.id+'/draft',{method:'PATCH',token:auth(alice),body:redundant});
    const unchanged = (await retry.json()).invitation;
    assert.equal(unchanged.updatedAt,savedForm.updatedAt);
    assert.deepEqual(unchanged.editedSections,['content']);
    assert.equal(unchanged.textDrafts,undefined);
    await call('/api/invitations/'+unsent.id+'/draft',{method:'PATCH',token:auth(alice),status:409,body:{...redundant,revision:textState.revision}});
    const afterForm = (await (await call(byId,{token:auth(alice)})).json()).invitation;
    assert.equal(afterForm.content.headline,'Ada y Luis');
    assert.deepEqual(afterForm.content.textLayer.entries,[[keyTitle,'Ada y Luis']]);
    assert.equal((await Invitation.findById(unsent.id)).status,'draft');
    await Invitation.deleteOne({_id:unsent.id});
    const signed = new URL(view.content.coverImageUrl);
    const read = await call(signed.pathname+signed.search,{status:302});
    assert.equal(read.headers.get('cache-control'),'private, no-store');
    const s3 = new URL(read.headers.get('location'));
    assert.equal(s3.hostname,'velisse-fixture-private.s3.us-east-1.amazonaws.com');
    assert.equal(s3.pathname,'/'+published);
    assert.equal(s3.searchParams.get('X-Amz-Expires'),'300');
    await call(signed.pathname,{status:404});
    await call('/api/assets/file/'+draft+signed.search,{status:404});
    await call(signed.pathname+'?ticket='+jwt.sign({key:published},env.jwtSecret,{audience:'velisse-media-read',expiresIn:-1}),{status:404});
    await call(signed.pathname+'?ticket='+auth(alice),{status:404});
    await call(signed.pathname+signed.search,{method:'HEAD',status:302});
    assert.equal(media.parseReference('https://evil.example.org/media/'+published),null);
    assert.equal(media.parseReference('https://beta.example.org/media/'+published.replace('/published.png','/%2e%2e/published.png')),null);
    assert.equal(media.parseReference('https://beta.example.org/media/'+published.replace('/published.png','%2fpublished.png')),null);
    assert.equal(media.canonicalize(view.content.coverImageUrl),ref(published));
    assert.equal(media.canonicalize('https://previous.example.org/media/'+published),ref(published));
    assert.equal(media.canonicalize(`background:url('${view.content.coverImageUrl}')`),`background:url('${ref(published)}')`);
    const save = await call('/api/invitations/'+invitation.id,{method:'PATCH',token:auth(alice),body:{content:{coverImageUrl:editor.content.coverImageUrl}}});
    assertSigned((await save.json()).invitation.content.coverImageUrl,draft);
    assert.equal((await Invitation.findById(invitation.id)).content.coverImageUrl,ref(draft));
    assertSigned((await getView()).content.coverImageUrl,published);
    const album = (await (await call(publicPath+'/album')).json()).assets;
    assert.equal(album.length,1);
    assertSigned(album[0].url,approved);
    const guestToken=signGuestSession(event,guest,invitation.slug);
    const own=(await (await call(publicPath+'/my-status',{token:guestToken})).json()).albumUploads;
    assert.equal(own.length,1);
    assertSigned(own[0].url,pending);
    await Invitation.updateOne({_id:invitation._id},{$set:{accessMode:'guest_list'}});
    const denied=await (await call(publicPath,{status:401})).json();
    assert(!JSON.stringify(denied).includes(ref(draft)));
    assertSigned((await getView(guestToken)).content.coverImageUrl,published);
    const templateAsset = key('assets',bob.id,otherEvent,'template.png');
    const template = await Template.create({ owner:bob._id,name:'Shared fixture',isPublic:true,status:'published',design:{active:true,sections:[{layers:[{url:ref(templateAsset)}]}]} });
    await Invitation.updateOne({_id:invitation._id},{$set:{sourceVisualTemplate:template._id,'publishedContent.gallery':[ref(templateAsset),ref(cross)]}});
    const applied = await getView(guestToken);
    assertSigned(applied.content.gallery[0],templateAsset);
    assertUnsigned(applied.content.gallery[1]);
    await Template.updateOne({_id:template._id},{$set:{isPublic:false,status:'draft'}});
    assertUnsigned((await getView(guestToken)).content.gallery[0]);
    await Invitation.updateOne({_id:invitation._id},{$set:{status:'unpublished'}});
    await call(publicPath,{status:404});
    await call('/api/assets/export-image?url='+encodeURIComponent(ref(draft)),{token:auth(bob),status:404});
    const upload = await (await call('/api/assets/upload-url',{method:'POST',token:auth(alice),body:{folder:'covers',event:event.id,fileName:'photo.png',contentType:'image/png',size:100}})).json();
    assert(upload.key.startsWith(`covers/${alice.id}/${event.id}/`));
    assertSigned(upload.publicUrl,upload.key);
    assert(new URL(upload.uploadUrl).searchParams.get('X-Amz-SignedHeaders').includes('content-length'));
    await call('/api/assets/upload-url',{method:'POST',token:auth(bob),body:{folder:'covers',event:event.id,fileName:'photo.png',contentType:'image/png',size:100},status:404});
    const collaborator = await Member.create({owner:alice._id,event:event._id,user:bob._id,email:bob.email,role:'organizer',status:'active'});
    const preview=(await (await call('/api/invitations/preview/media-qa',{token:auth(bob)})).json()).invitation;
    assertSigned(preview.content.coverImageUrl,draft);
    await Invitation.updateOne({_id:invitation._id},{$set:{'content.coverImageUrl':ref(otherScope)}});
    assertUnsigned((await (await call('/api/invitations/preview/media-qa',{token:auth(bob)})).json()).invitation.content.coverImageUrl);
    const wa = await (await call('/api/assets/upload-url',{method:'POST',token:auth(alice),body:{folder:'whatsapp-media',event:event.id,fileName:'attachment.pdf',contentType:'application/pdf',size:100}})).json();
    const asset = (await (await call(`/api/assets/events/${event.id}/whatsapp-media`,{method:'POST',token:auth(alice),body:{key:wa.key,url:wa.publicUrl,type:'document',fileName:'attachment.pdf',mimetype:'application/pdf',size:100},status:201})).json()).asset;
    assertSigned(asset.url,wa.key);
    assertSigned((await media.whatsappAttachment({url:wa.publicUrl},alice._id,event._id)).url,wa.key);
    await assert.rejects(media.whatsappAttachment({url:wa.publicUrl},alice._id,otherEvent), {statusCode:404});
    await assert.rejects(media.whatsappAttachment({url:ref(cross)},alice._id,event._id), {statusCode:404});
    const resolved = await media.resolveRenderMedia({coverImageUrl:preview.content.coverImageUrl});
    assert.equal(new URL(resolved.coverImageUrl).hostname,'velisse-fixture-private.s3.us-east-1.amazonaws.com');
    assert(collaborator);
    console.log('PASS private media HTTP: ownership, event scope, snapshots, gallery moderation, guest gate, upload signing, replay/expiry, no persisted tickets');
  } finally {
    if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
