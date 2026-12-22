const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const env = require('../src/config/env');
Object.assign(env, { nodeEnv: 'development', smtpHost: '', smtpService: '', stripeSecretKey: '', whatsappProvider: 'disabled' });
const User = require('../src/models/User');
const Event = require('../src/models/Event');
const Invitation = require('../src/models/Invitation');
const Template = require('../src/models/VisualDesignTemplate');
const Usage = require('../src/models/VisualTemplateUsage');
const Setting = require('../src/models/SystemSetting');
const { recordPublishedTemplateUsage } = require('../src/controllers/visualDesignTemplateController');
const { migrate } = require('./migrateBetaOfficialTemplates.cjs');
const app = require('../src/app');

async function main() {
  await mongoose.connect('mongodb://127.0.0.1:27017', { dbName: 'visual_catalog_qa_' + crypto.randomBytes(8).toString('hex') });
  let server;
  try {
    await Promise.all([User.init(), Template.init(), Usage.init(), Setting.init()]);
    const first = await User.create({ name: 'First QA', email: 'first@example.test' });
    const second = await User.create({ name: 'Second QA', email: 'second@example.test' });
    const legacyOwner = await User.create({ name: 'Seed QA', email: 'qa-beta-mxz2jonk@example.test' });
    const legacy = await Template.create({ owner: legacyOwner.id, name: 'Legacy official QA', status: 'featured', isPublic: true, design: { sections: [] }, usageCount: 238 });
    const entries = [{ id: legacy.id, name: legacy.name, key: 'legacy-qa' }];
    assert.deepEqual(await migrate(legacyOwner.id, entries, false), {eligible:1,modified:0});
    assert.deepEqual(await migrate(legacyOwner.id, entries, true), {eligible:1,modified:1});
    assert.deepEqual(await migrate(legacyOwner.id, entries, true), {eligible:1,modified:0});
    await Template.deleteOne({_id:legacy.id,systemKey:'legacy-qa'});
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}/api/visual-design-templates`;
    const request = async (path, method='GET', user, body, status=200) => {
      const r = await fetch(base+path, { method, headers: { ...(user ? { Authorization: 'Bearer '+jwt.sign({ sub: user.id }, env.jwtSecret) } : {}), 'Content-Type':'application/json' }, ...(body ? {body: JSON.stringify(body)} : {}) });
      const data = await r.json();
      assert.equal(r.status, status, JSON.stringify(data).slice(0,300));
      return data;
    };
    const results = await Promise.all([request('/catalog'), request('/catalog','GET',first), request('/catalog','GET',second)]);
    assert(results.every(x=>x.templates.length===3));
    assert.equal(await Template.countDocuments({systemKey:{$exists:true}}),3);
    assert.equal(await Template.countDocuments({owner:{$exists:true}}),0);
    const official = results[0].templates[0];
    assert.equal(official.authorRewardPercent,0);
    assert.equal(official.usageCount,0);
    assert.equal((await request('/','GET',first)).templates.length,0);
    assert.equal((await request('/catalog?eventType=not-a-real-type')).templates.length,0);
    assert.equal((await request('/catalog?search=%5B')).templates.length,0);
    await request('/'+official._id,'DELETE',first,undefined,404);
    await request('/'+official._id,'PATCH',first,{name:'Stolen'},404);
    await request('/seed-tpl-999/use','POST',first,{},404);
    await request('/seed-tpl-1/use','POST',first,{});

    await Setting.create({key:'autoApproveTemplates',value:false});
    const hidden = (await request('/','POST',first,{name:'Private QA design',design:{sections:[]},isPublic:false,owner:second.id,systemKey:'fake',status:'featured',usageCount:999},201)).template;
    assert.equal(hidden.owner,first.id);
    assert.equal(hidden.status,'draft');
    assert(!hidden.systemKey);
    assert.equal(hidden.usageCount,0);
    await request('/'+hidden._id+'/use','POST',second,{},404);
    await request('/'+hidden._id+'/use','POST',undefined,{},404);
    await request('/'+hidden._id+'/use','POST',first,{});
    const edited=(await request('/'+hidden._id,'PATCH',first,{name:'Revised QA',isPublic:true,owner:second.id,status:'featured',authorRewardPercent:100,systemKey:'fake'})).template;
    assert.equal(edited.owner,first.id);
    assert.equal(edited.authorRewardPercent,5);
    assert.equal(edited.status,'pending');
    assert.equal(edited.isPublic,false);
    await request('/'+hidden._id+'/use','POST',second,{},404);
    await request('/'+hidden._id,'DELETE',second,undefined,404);
    const event=await Event.create({owner:second.id,title:'QA',type:'boda',date:new Date(),plan:'essential'});
    const invitation=await Invitation.create({owner:second.id,event:event.id,slug:'catalog-safety-test',status:'published',sourceVisualTemplate:official._id,sourceVisualTemplateMeta:{authorId:first.id,authorRewardPercent:5}});
    assert.equal(await recordPublishedTemplateUsage({invitation,event}),null);
    assert.equal(await Usage.countDocuments(),0);
    invitation.sourceVisualTemplate=hidden._id;
    const usage=await recordPublishedTemplateUsage({invitation,event});
    assert.equal(usage.rewardAmount,0);
    assert.equal(usage.eventPaidAmount,0);
    console.log('PASS catalog ownership, concurrent seeding, filter bounds, private template isolation, protected fields, moderation and official/unpaid commissions');
  } finally {
    if(server) await new Promise(resolve=>server.close(resolve));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
