// Read-only inventory; emits counts only, never user IDs, URLs, keys or credentials.
const mongoose = require('mongoose');
const env = require('../src/config/env');
const media = require('../src/services/privateMedia');

async function main() {
  if (!process.env.MONGODB_URI || !env.privateMediaEnabled) throw new Error('Explicit Mongo URI and private media configuration required');
  const models = [
    ['invitations',require('../src/models/Invitation'),'content publishedContent status owner event'],
    ['events',require('../src/models/Event'),'externalContent owner'],
    ['albumAssets',require('../src/models/AlbumAsset'),'url key owner event status'],
    ['whatsappMedia',require('../src/models/WhatsAppMediaAsset'),'url key owner event active'],
    ['visualTemplates',require('../src/models/VisualDesignTemplate'),'design passDesign accessScreen previewImageUrl thumbnailUrl owner isPublic status'],
    ['revisions',require('../src/models/VisualDesignRevision'),'design owner event']
  ];
  await mongoose.connect(env.mongoUri,{serverSelectionTimeoutMS:10000,autoIndex:false,autoCreate:false});
  try {
    for (const [name,model,select] of models) {
      const result={collection:name,rows:0,managed:0,legacyUnscoped:0,foreignOwner:0,foreignEvent:0,missingPublishedSnapshot:0};
      for await (const row of model.find({}).select(select).lean().cursor()) {
        result.rows++;
        if(name==='invitations' && row.status==='published' && !row.publishedContent) result.missingPublishedSnapshot++;
        const urls=JSON.stringify(row).match(/https:\/\/[^\s"'<>`(),;\\]+/gi)||[];
        const keys=new Map();
        for(const url of urls){const ref=media.parseReference(url); if(ref)keys.set(ref.key,ref);}
        for(const ref of keys.values()){
          result.managed++;
          if(!ref.event) result.legacyUnscoped++;
          if(row.owner && String(row.owner)!==ref.owner) result.foreignOwner++;
          if(row.event && ref.event && String(row.event)!==ref.event) result.foreignEvent++;
        }
      }
      console.log(JSON.stringify(result));
    }
  } finally { await mongoose.disconnect(); }
}
main().catch(()=>{console.error('MEDIA_REFERENCE_AUDIT_FAILED');process.exitCode=1;});
