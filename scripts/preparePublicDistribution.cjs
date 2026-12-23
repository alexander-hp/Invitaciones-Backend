// Offline candidate only. Does not call AWS or change a live distribution.
const assert = require('node:assert/strict');
const fs = require('node:fs');

const FINAL_HOST = 'velisse.kyndrasoft.com';
const LEGAL_BUCKET = 'kyndrasoft-velisse-web.s3.us-east-1.amazonaws.com';
const FRONT_BUCKET = 'kyndrasoft-velisse-prod-beta-web.s3.us-east-1.amazonaws.com';
const API_HOST = 'api-velisse.kyndrasoft.com';
const DISABLED_CACHE = '4135ea2d-6df8-44a3-9df3-4b5a84be39ad';
const ALL_VIEWER_EXCEPT_HOST = 'b689b0a8-53d0-40ab-baf2-68738e2966ac';
const clone = value => JSON.parse(JSON.stringify(value));
const collection = Items => ({ Quantity: Items.length, ...(Items.length ? { Items } : {}) });

function buildCandidate(legal, beta, { staticFunction, gateFunction, releasePrefix }) {
  assert(legal.Aliases?.Items?.includes(FINAL_HOST));
  assert.equal(legal.Origins.Quantity, 1);
  assert.equal(legal.Origins.Items[0].DomainName, LEGAL_BUCKET);
  assert.equal(legal.CacheBehaviors.Quantity, 0);
  assert(/^arn:aws:cloudfront::\d{12}:function\/velisse-final-private-spa$/.test(staticFunction));
  assert(/^arn:aws:cloudfront::\d{12}:function\/velisse-final-private-api$/.test(gateFunction));
  assert.notEqual(staticFunction,gateFunction);
  assert(/^\/public-app\/[a-f0-9]{7,40}$/.test(releasePrefix), 'Use a dedicated immutable frontend release prefix');
  const front=beta.Origins.Items.find(o=>o.DomainName===FRONT_BUCKET);
  const api=beta.Origins.Items.find(o=>o.DomainName===API_HOST);
  assert(front?.OriginAccessControlId && api?.CustomOriginConfig?.OriginProtocolPolicy==='https-only');
  assert.notEqual(front.Id,legal.Origins.Items[0].Id);
  assert(api.CustomHeaders?.Items?.length,'Keep the existing protected production API origin headers');
  const sourceApi=beta.CacheBehaviors.Items.find(behavior=>behavior.PathPattern==='/api/*');
  assert.equal(sourceApi?.TargetOriginId,api.Id);
  assert.equal(sourceApi.CachePolicyId,DISABLED_CACHE);
  assert.equal(sourceApi.OriginRequestPolicyId,ALL_VIEWER_EXCEPT_HOST);
  const gated=(behavior,arn)=>({...clone(behavior),FunctionAssociations:collection([{FunctionARN:arn,EventType:'viewer-request'}]),LambdaFunctionAssociations:collection([])});
  const result=clone(legal);
  result.Comment='Velisse final hostname - restricted acceptance candidate';
  result.Origins=collection([clone(legal.Origins.Items[0]),{...clone(front),OriginPath:releasePrefix},clone(api)]);
  result.DefaultCacheBehavior=gated(beta.DefaultCacheBehavior,staticFunction);
  result.DefaultCacheBehavior.TargetOriginId=front.Id;
  result.DefaultCacheBehavior.CachePolicyId=DISABLED_CACHE;
  // Keep the legal homepage available to OAuth review and visitors during restricted acceptance.
  // Free CloudFront plan permits five behaviors including the default. Copy legal.css into the static release prefix.
  const legalPaths=['/','/privacidad*','/eliminacion-de-datos*'];
  const legalBehaviors=legalPaths.map(PathPattern=>({...clone(legal.DefaultCacheBehavior),PathPattern}));
  // The API edge function validates the actual /api path. Stripe webhooks remain disabled during acceptance.
  const apiPaths=['/api*'];
  result.CacheBehaviors=collection([...legalBehaviors,...apiPaths.map(PathPattern=>({...gated(sourceApi,gateFunction),PathPattern}))]);
  // Never copy the beta's raw /media/* S3 origin or behavior to the customer domain.
  assert(!result.Origins.Items.some(o=>o.Id==='media'));
  result.CustomErrorResponses=collection([]);
  return result;
}

if(require.main===module){
  const [legalFile,betaFile,staticFunction,gateFunction,releasePrefix,out]=process.argv.slice(2);
  if(!out) throw new Error('Usage: node preparePublicDistribution.cjs LEGAL_CONFIG BETA_CONFIG STATIC_FUNCTION GATE_FUNCTION RELEASE_PREFIX OUTPUT');
  const legal=JSON.parse(fs.readFileSync(legalFile,'utf8'));
  const beta=JSON.parse(fs.readFileSync(betaFile,'utf8'));
  const candidate=buildCandidate(legal.DistributionConfig||legal,beta.DistributionConfig||beta,{staticFunction,gateFunction,releasePrefix});
  fs.writeFileSync(out,JSON.stringify(candidate,null,2),{flag:'wx',mode:0o600});
  console.log('CANDIDATE_ONLY: no AWS mutations, no media origin, legal paths preserved');
}
module.exports={buildCandidate};
