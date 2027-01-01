// Local HTTP contract, using the actual Express middleware and an isolated model double.
const assert = require('node:assert/strict');
const express = require('express');
const { routes, withTexts, nextHistory } = require('../src/services/textDrafts');
const id='a'.repeat(24), owner='b'.repeat(24);
const template='boda-jardin-imperial', key='sec:hero/div.hero__span__intro__1';
const model={ _id:id,owner,updatedAt:new Date(0),content:{template,headline:'Original',location:'Hotel'},
  publishedContent:{template,headline:'Original'},status:'published' };
const match = filter => filter._id===id && filter.owner===owner &&
  (!filter.updatedAt || +filter.updatedAt===+model.updatedAt) &&
  (!filter['content.template'] || filter['content.template']===model.content.template);
let race=false;
function query(run){return {select(){return this;},async lean(){return structuredClone(run());}};}
const fake={
  findOne:filter=>query(()=>match(filter) ? model : null),
  findOneAndUpdate:(filter,op)=>query(()=>{
    if (race) {race=false;model.updatedAt=new Date(+model.updatedAt+1);}
    if (!match(filter)) return null;
    for (const [key,value] of Object.entries(op.$set)) {
      if (key.startsWith('content.')) model.content[key.slice(8)] = value;
      else model[key] = value;
    }
    return model;
  })
};
const app=express();
app.use(express.json());
app.use((req,res,next)=>{req.user={_id:req.get('x-owner')||owner};next();});
routes(app,fake);
app.use((err,req,res,next)=>res.status(err.statusCode||500).json({message:err.message}));
async function run(){
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  try {
    const path='http://127.0.0.1:'+server.address().port+'/'+id+'/text-drafts';
    const send=async (body,code=200,user=owner)=>{
      const response=await fetch(path+(body?'':'/'+template),{
        method:body?'PUT':'GET',headers:{'Content-Type':'application/json','x-owner':user},
        body:body?JSON.stringify(body):undefined
      });
      const data=await response.json();
      assert.equal(response.status,code,JSON.stringify(data).slice(0,120));
      return data;
    };
    const initial=await send();
    const edit={revision:initial.revision,template,entries:[[key,'Recepción'],['p__2','']]};
    await send(undefined,404,'c'.repeat(24));
    await send(edit,404,'c'.repeat(24));
    await send({...edit,template:'otro'},409);
    await send({...edit,entries:[['p__1','un'],['p__1','dos']]},400);
    await send({...edit,entries:[['no es un campo','X']]},400);
    await send({...edit,entries:[[key,'x'.repeat(4001)]]},400);
    await send({...edit,status:'published'},400);
    let state=await send({...edit,checkpoint:true,label:'Listo'});
    assert.deepEqual((await send()).entries,edit.entries);
    assert.equal(state.versions[0].label,'Listo');
    assert.equal(state.versions[1].entries.length,0);
    assert.equal(model.publishedContent.textLayer,undefined);
    assert.equal(model.content.location,'Hotel');
    const published=withTexts({...model.content},model.textDrafts);
    assert.deepEqual(published.textLayer.entries,edit.entries);
    assert.equal(published.textLayer.versions,undefined);
    assert.equal(withTexts({template:'otra'},model.textDrafts).textLayer,undefined);
    await send(edit,409);
    race=true;
    await send({...edit,revision:state.revision,entries:[]},409);
    state=await send();
    assert.deepEqual(state.entries,edit.entries);
    const second=await send({...edit,revision:state.revision,entries:[[key,'Nuevo']]});
    assert.deepEqual(published.textLayer.entries,edit.entries);
    const restored=await send({...edit,revision:second.revision,entries:second.versions[0].entries,checkpoint:true});
    assert.deepEqual(restored.entries,edit.entries);
    assert.deepEqual(restored.versions[1].entries,second.entries);
    let current=model;
    for(let n=0;n<22;n++)current={textDrafts:nextHistory(current,{...edit,checkpoint:true},new Date())};
    assert.equal(current.textDrafts[0].versions.length,12);
    const title='div.ji-hero-inner-content__h1__ji-hero-headline__1';
    const synced=await send({...edit,revision:restored.revision,entries:[[title,'Dos'],[key,'Leyenda']],checkpoint:true});
    assert.equal(synced.shared.headline,'Dos');
    assert.equal(model.content.headline,'Dos');
    assert.equal(model.publishedContent.headline,'Original');
    assert.equal(new Map(synced.versions[1].entries).get(title),'Original');
    model.content.headline='Tres';
    assert.deepEqual((await send()).entries,[[title,'Tres'],[key,'Leyenda']]);
    assert.equal(withTexts({...model.content},model.textDrafts).textLayer.entries[0][1],'Tres');
    const empty=await send({...edit,revision:synced.revision,entries:[[title,''],[key,'Leyenda']]});
    assert.equal(empty.shared.headline,'');
    assert.equal(model.content.headline,'');
    for (const slot of ['sec:hero/div.eleganza-hero-content__h1__eleganza-hero-title__1',
      'div.bcl-card-scroll-wrap/div.bcl-card-content.center-content__h1__bcl-title-hero__1']) {
      model.textDrafts=[];
      model.content.headline='Título inicial';
      model.content.storyBody='No tocar';
      const base=await send({template,revision:model.updatedAt,entries:[],checkpoint:true,label:'Base'});
      assert.deepEqual(base.entries,[]);
      assert.deepEqual(base.versions[0].entries,[]);
      // A form edit can precede the first inline edit. Each version owns its value.
      model.content.headline='Desde Datos';
      const middle=await send({template,revision:base.revision,entries:[],checkpoint:true,label:'Intermedia'});
      const changed=await send({template,revision:middle.revision,entries:[[slot,'Edición directa']]});
      const initialVersion=changed.versions.find(v=>v.label==='Base');
      assert.deepEqual(initialVersion.entries,[[slot,'Título inicial']]);
      assert.deepEqual(changed.versions.find(v=>v.label==='Intermedia').entries,[[slot,'Desde Datos']]);
      assert.deepEqual(Object.keys(initialVersion).sort(),['entries','label','time']);
      model.content.storyBody='Otra historia';
      const back=await send({template,revision:changed.revision,entries:initialVersion.entries,checkpoint:true});
      assert.equal(back.shared.headline,'Título inicial');
      assert.equal(model.content.headline,'Título inicial');
      assert.equal(model.content.storyBody,'Otra historia');
      assert.equal(model.publishedContent.headline,'Original');
      assert.deepEqual((await send()).entries,[[slot,'Título inicial']]);
    }
    console.log('PASS initial text versions before the first inline edit on Eleganza and Cards');
    console.log('PASS text drafts: owner, schema, stale/racing writes, history, reload, restore, public isolation');
  } finally { server.close(); }
}
run().catch(err=>{console.error(err);process.exitCode=1;});
