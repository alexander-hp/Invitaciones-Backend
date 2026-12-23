const assert=require('node:assert/strict');
const {buildCandidate}=require('./preparePublicDistribution.cjs');
const cf='arn:aws:cloudfront::123456789012:function/';
const legalOrigin={Id:'legal',DomainName:'kyndrasoft-velisse-web.s3.us-east-1.amazonaws.com',OriginAccessControlId:'legal-oac'};
const front={Id:'frontend',DomainName:'kyndrasoft-velisse-prod-beta-web.s3.us-east-1.amazonaws.com',OriginAccessControlId:'front-oac'};
const api={Id:'api',DomainName:'api-velisse.kyndrasoft.com',CustomHeaders:{Items:[{HeaderName:'X-Fixture-Origin',HeaderValue:'fixture'}]},CustomOriginConfig:{OriginProtocolPolicy:'https-only'}};
const directMedia={Id:'media',DomainName:'kyndrasoft-velisse-prod-media.s3.us-east-1.amazonaws.com'};
const legal={Aliases:{Items:['velisse.kyndrasoft.com']},Origins:{Quantity:1,Items:[legalOrigin]},DefaultCacheBehavior:{TargetOriginId:'legal',FunctionAssociations:{Items:[{FunctionARN:cf+'legal',EventType:'viewer-request'}]}},ViewerCertificate:{ACMCertificateArn:'fixture-certificate'},CacheBehaviors:{Quantity:0}};
const beta={Origins:{Items:[front,api,directMedia]},DefaultCacheBehavior:{TargetOriginId:'frontend'},CacheBehaviors:{Items:[{PathPattern:'/api/*',TargetOriginId:'api',CachePolicyId:'4135ea2d-6df8-44a3-9df3-4b5a84be39ad',OriginRequestPolicyId:'b689b0a8-53d0-40ab-baf2-68738e2966ac'},{PathPattern:'/media/*',TargetOriginId:'media'}]}};
const input=JSON.stringify({legal,beta});
const options={staticFunction:cf+'velisse-final-private-spa',gateFunction:cf+'velisse-final-private-api'};
const candidate=buildCandidate(legal,beta,options);
assert.equal(JSON.stringify({legal,beta}),input);
assert.deepEqual(candidate.ViewerCertificate,legal.ViewerCertificate);
assert.deepEqual(candidate.Aliases,legal.Aliases);
assert.equal(candidate.Origins.Quantity,3);
assert(!candidate.Origins.Items.some(o=>o.Id==='media'));
assert(!candidate.CacheBehaviors.Items.some(b=>b.PathPattern==='/media/*'));
for(const path of ['/privacidad','/privacidad/*','/eliminacion-de-datos','/eliminacion-de-datos/*','/legal.css','/robots.txt']) assert.equal(candidate.CacheBehaviors.Items.find(b=>b.PathPattern===path).TargetOriginId,'legal');
for(const path of ['/api','/api/*','/webhook']){
 const b=candidate.CacheBehaviors.Items.find(b=>b.PathPattern===path);
 assert.equal(b.TargetOriginId,'api');assert.equal(b.CachePolicyId,'4135ea2d-6df8-44a3-9df3-4b5a84be39ad');assert.equal(b.FunctionAssociations.Items[0].FunctionARN,options.gateFunction);
}
assert.equal(candidate.DefaultCacheBehavior.FunctionAssociations.Items[0].FunctionARN,options.staticFunction);
assert.equal(candidate.DefaultCacheBehavior.TargetOriginId,'frontend');
assert.throws(()=>buildCandidate({...legal,Aliases:{Items:['wrong.example.org']}},beta,options));
assert.throws(()=>buildCandidate(legal,beta,{...options,gateFunction:cf+'beta-api'}));
console.log('PASS final-domain candidate: legal certificate, legal origin, gated SPA/API, no media origin, no input modification');
