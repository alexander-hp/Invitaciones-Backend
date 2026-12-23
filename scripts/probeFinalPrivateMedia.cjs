const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const { Resvg } = require('@resvg/resvg-js');
const { S3Client, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const puppeteer = require('puppeteer-core');
const env = require('../src/config/env');
const User = require('../src/models/User');
const Event = require('../src/models/Event');
const Invitation = require('../src/models/Invitation');
const Revision = require('../src/models/VisualDesignRevision');
const Guest = require('../src/models/Guest');
const EmailSuppression = require('../src/models/EmailSuppression');
const consent = require('../src/services/emailConsent');

const run = crypto.randomBytes(6).toString('hex');
const owners = [], events = [], invitations = [], keys = [], suppressions = [], guests = [];
const bucket = 'kyndrasoft-velisse-prod-media';
const base = 'http://127.0.0.1:4000/api';
const origin = 'https://velisse.kyndrasoft.com';
const timings = [];
let s3;

async function request(kind, path, method, token, body) {
  const start = performance.now();
  const result = await fetch(base + path, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}),
    ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15000) });
  const json = await result.json();
  assert(result.ok, `${kind}: HTTP ${result.status}`);
  timings.push({ kind, ms: Math.round(performance.now() - start) });
  return json;
}

function image() {
  const blocks = Array.from({ length: 4800 }, (_, i) => `<rect x="${(i % 80) * 15}" y="${Math.floor(i / 80) * 15}" width="15" height="15" fill="#${crypto.randomBytes(3).toString('hex')}"/>`).join('');
  return new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900">${blocks}</svg>`).render().asPng();
}

async function upload(owner, event, token, index, png) {
  const name = `qa-publish-${run}-${index}.png`;
  const signed = await request('sign', '/assets/upload-url', 'POST', token, { fileName: name, contentType: 'image/png', folder: 'assets', event: event.id, size: png.length });
  assert(signed.key.startsWith(`assets/${owner.id}/${event.id}/`) && signed.key.endsWith('-' + name));
  const uri = new URL(signed.uploadUrl);
  assert.equal(uri.protocol, 'https:');
  assert([`${bucket}.s3.us-east-1.amazonaws.com`, `${bucket}.s3.amazonaws.com`].includes(uri.hostname));
  assert(signed.publicUrl.startsWith(origin + '/api/assets/file/' + signed.key + '?ticket='));
  keys.push(signed.key);
  const start = performance.now();
  const result = await fetch(signed.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png', Origin: origin }, body: png, signal: AbortSignal.timeout(30000) });
  assert(result.ok, `PUT HTTP ${result.status}`);
  timings.push({ kind: 'put', ms: Math.round(performance.now() - start) });
  const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: signed.key }));
  assert.deepEqual(Buffer.from(await object.Body.transformToByteArray()), png);
  const direct = await fetch(`https://${bucket}.s3.us-east-1.amazonaws.com/${signed.key}`, { signal: AbortSignal.timeout(10000) });
  assert.equal(direct.status, 403);
  await direct.arrayBuffer();
  await readImage(signed.publicUrl, png);
  return signed.publicUrl;
}

async function readImage(url, png) {
  const parsed = new URL(url);
  assert.equal(parsed.origin, origin);
  assert(parsed.searchParams.has('ticket'));
  const redirect = await fetch(base + parsed.pathname.slice(4) + parsed.search, { redirect: 'manual' });
  assert.equal(redirect.status, 302);
  assert.match(redirect.headers.get('cache-control'), /no-store/);
  const target = new URL(redirect.headers.get('location'));
  assert.equal(target.hostname, `${bucket}.s3.us-east-1.amazonaws.com`);
  const response = await fetch(target, { headers: { Origin: origin }, signal: AbortSignal.timeout(15000) });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), origin);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
  const denied = await fetch(base + parsed.pathname.slice(4));
  assert.equal(denied.status, 404);
}

async function browserProbe(slug, urls) {
  const browser = await puppeteer.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/usr/bin/chromium', headless: true, args: ['--no-sandbox','--disable-dev-shm-usage','--disable-gpu'] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 844 });
    const navigation = await page.goto(`${origin}/i/${slug}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
    assert.equal(navigation.status(), 200);
    await page.waitForFunction(() => Array.from(document.images).some(img => img.src.includes('/api/assets/file/') && img.complete && img.naturalWidth > 0), { timeout: 45000 });
    for (const width of [390, 768, 1280]) {
      await page.setViewport({ width, height: 844 });
      const dimensions = await page.evaluate(async urls => {
        const output = [];
        for (const url of urls) {
          const image = new Image();
          image.crossOrigin = 'anonymous';
          image.src = url;
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 1;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(image, 0, 0, 1, 1);
          output.push({ width: image.naturalWidth, height: image.naturalHeight, alpha: ctx.getImageData(0,0,1,1).data[3] });
        }
        return output;
      }, urls);
      assert(dimensions.every(d => d.width === 1200 && d.height === 900 && d.alpha === 255));
      console.log('PASS_BROWSER_MEDIA', width);
    }
  } finally { await browser.close(); }
}

async function flow(i, png) {
  const owner = await User.create({ name: 'QA publish', email: `qa-final-${run}-${i}@example.test` });
  owners.push(owner.id);
  const event = await Event.create({ owner: owner.id, title: `QA publish ${run}`, type: 'boda', status: 'published',
    date: new Date(Date.now() + 30 * 864e5), plan: 'signature', planExpiresAt: new Date(Date.now() + 864e5) });
  events.push(event.id);
  // Block the synthetic recipient before any publish notification can reach SES.
  const suppression = await EmailSuppression.create({ addressHash: consent.hash(owner.email), scope: '*', reason: 'unsubscribe' });
  suppressions.push(suppression.id);
  const invitation = await Invitation.create({ owner: owner.id, event: event.id, slug: `qa-publish-${run}-${i}`,
    status: 'published', accessMode: 'open', content: { headline: 'Original', template: 'visual-builder' }, publishedContent: { headline: 'Original', template: 'visual-builder' } });
  invitations.push(invitation.id);
  const token = jwt.sign({ sub: owner.id }, env.jwtSecret, { expiresIn: '10m' });
  const plans = await request('plans','/payments/plans','GET',token);
  assert.equal(plans.stripeCheckoutEnabled,false);
  assert(plans.checkoutItems.every(item => item.priceSource === 'disabled'));
  const guest = await Guest.create({owner:owner.id,event:event.id,name:'QA guest',tableName:'Mesa de prueba'});
  guests.push(guest.id);
  const uploads = await Promise.allSettled([upload(owner, event, token, `${i}-0`, png), upload(owner, event, token, `${i}-1`, png)]);
  const failure = uploads.find(result => result.status === 'rejected');
  if (failure) throw failure.reason;
  const urls = uploads.map(result => result.value);
  const design = { version: 2, active: true, mode: 'advanced', sections: [{ id: 'hero', type: 'custom', enabled: true, layout: 'canvas', height: 600,
    layers: urls.map((url, index) => ({ id: `photo-${index}`, type: 'image', url, x: 5 + index * 50, y: 10, width: 40, height: 50, style: { objectFit: 'contain' } })) }] };
  const draft = { template: 'visual-builder', headline: 'Updated', visualDesignDraft: design, gallery: urls };
  await request('save', '/invitations/' + invitation.id, 'PATCH', token, { content: draft });
  const current = await request('public', '/invitations/public/' + invitation.slug, 'GET');
  assert.equal(current.invitation.content.headline, 'Original');
  assert(!current.invitation.content.visualDesignDraft);
  const release = await request('publish', '/invitations/' + invitation.id + '/publish', 'POST', token, { source: 'visual' });
  assert.equal(release.publicUrl, `${origin}/i/${invitation.slug}`);
  const published = await request('public', '/invitations/public/' + invitation.slug, 'GET');
  assert.equal(published.invitation.content.headline, 'Updated');
  const publishedUrls = published.invitation.content.visualDesign.sections[0].layers.map(layer => layer.url);
  assert.deepEqual(publishedUrls.map(url => url.split('?')[0]), urls.map(url => url.split('?')[0]));
  for (const url of publishedUrls) await readImage(url, png);
  const saved = await Invitation.findById(invitation.id).lean();
  assert(!JSON.stringify(saved.content).includes('?ticket='));
  assert(!JSON.stringify(saved.publishedContent).includes('?ticket='));
  assert(!published.invitation.content.visualDesignDraft);
  await browserProbe(invitation.slug, publishedUrls);
  const pass = await fetch(base+`/guests/${guest.id}/pass-image`,{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(45000)});
  assert.equal(pass.status,200);
  const passBytes = Buffer.from(await pass.arrayBuffer());
  assert.equal(passBytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  console.log('PASS_FINAL_GUEST_PNG',passBytes.length);
}

async function main() {
  const uri = new URL(process.env.MONGODB_URI);
  assert.equal(process.env.VELISSE_FINAL_QA,'approved-synthetic-only');
  assert.equal(uri.hostname, 'velisse-prod.4e5khpw.mongodb.net');
  assert.equal(uri.pathname, '/velisse_prod');
  assert(!env.stripeSecretKey);
  assert.equal(process.env.WHATSAPP_PROVIDER, 'disabled');
  assert.equal(env.emailConsentRequired,true);
  assert(!process.env.SMTP_SERVICE);
  assert.equal(env.s3Bucket, bucket);
  assert.equal(env.privateMediaEnabled, true);
  await mongoose.connect(process.env.MONGODB_URI);
  assert.equal(env.privateMediaApiBaseUrl,origin+'/api');
  assert.equal(mongoose.connection.name, 'velisse_prod');
  s3 = new S3Client({ region: env.awsRegion });
  const png = Buffer.from(image());
  console.log('RUN', run, 'imageBytes', png.length);
  const results = await Promise.allSettled([flow(0,png)]);
  const failure = results.find(r => r.status === 'rejected');
  console.log('PUBLISH_MEDIA', JSON.stringify({ passed: results.filter(r => r.status === 'fulfilled').length, timings }));
  if (failure) throw failure.reason;
}

async function cleanup() {
  try {
    if (mongoose.connection.name === 'velisse_prod') {
      await Guest.deleteMany({ _id: { $in: guests }, owner: { $in: owners } });
      await Revision.deleteMany({ invitation: { $in: invitations }, owner: { $in: owners } });
      await Invitation.deleteMany({ _id: { $in: invitations }, owner: { $in: owners } });
      await Event.deleteMany({ _id: { $in: events }, owner: { $in: owners } });
      await User.deleteMany({ _id: { $in: owners } });
      await EmailSuppression.deleteMany({ _id: { $in: suppressions } });
      const deleted = await Promise.allSettled(keys.map(Key => s3.send(new DeleteObjectCommand({ Bucket: bucket, Key }))));
      assert(deleted.every(r => r.status === 'fulfilled'), 'Media cleanup failed');
      console.log('FIXTURES_CLEANED', run, 'objects', keys.length);
    }
  } finally { await mongoose.disconnect(); s3?.destroy(); }
}

main().catch(error => { console.error('PUBLISH_MEDIA_FAILED', error.name, error.message); process.exitCode = 1; })
  .finally(cleanup).catch(error => { console.error('CLEANUP_FAILED', run, error.name); process.exitCode = 1; });
