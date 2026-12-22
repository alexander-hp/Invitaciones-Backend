const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const env = require('../src/config/env');
const User = require('../src/models/User');
const Event = require('../src/models/Event');
const Invitation = require('../src/models/Invitation');
const Guest = require('../src/models/Guest');
const Rsvp = require('../src/models/Rsvp');
const RsvpActivity = require('../src/models/RsvpActivity');
const EventLog = require('../src/models/EventLog');

const run = crypto.randomBytes(6).toString('hex');
const owners = [], events = [], invitations = [], fixtures = [];
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const percentile = (values, p) => values.length ? Math.round(values.slice().sort((a, b) => a - b)[Math.ceil(values.length * p) - 1]) : null;
const design = {
  version: 2, active: true, mode: 'advanced',
  sections: Array.from({ length: 10 }, (_, s) => ({
    id: 's' + s, type: 'custom', enabled: true, layout: 'canvas', height: 600,
    layers: Array.from({ length: 10 }, (_, l) => ({
      id: `s${s}-l${l}`, type: 'text', x: 10, y: 10 + l * 8, width: 80, height: 7,
      text: 'Texto de prueba de rendimiento de la invitacion visual.', style: { fontSize: 18, color: '#352b25' }
    }))
  }))
};
const content = { template: 'visual-builder', headline: 'Performance probe ' + run, visualDesign: design };
const mix = ['public', 'public', 'guests', 'dashboard', 'rsvp', 'public', 'save', 'guests', 'public', 'dashboard'];

async function seed() {
  for (let i = 0; i < 5; i++) {
    const owner = await User.create({ name: 'Perf probe', email: `perf-${run}-${i}@example.test` });
    owners.push(owner.id);
    const event = await Event.create({ owner: owner.id, title: 'Perf ' + run, date: new Date(Date.now() + 30 * 864e5),
      type: 'boda', status: 'published', plan: 'signature', planExpiresAt: new Date(Date.now() + 864e5) });
    events.push(event.id);
    const invitation = await Invitation.create({ owner: owner.id, event: event.id, slug: `perf-${run}-${i}`,
      accessMode: 'open', status: 'published', content, publishedContent: content });
    invitations.push(invitation.id);
    await Guest.insertMany(Array.from({ length: 150 }, (_, j) => ({ owner: owner.id, event: event.id,
      name: 'Guest ' + j, email: `perf-${run}-${i}-${j}@example.test` })));
    fixtures.push({ id: invitation.id, event: event.id, slug: invitation.slug,
      token: jwt.sign({ sub: owner.id }, env.jwtSecret, { expiresIn: '1h' }) });
  }
}

let seq = 0;
async function phase(parallel, seconds) {
  const samples = {}, errors = {};
  const start = performance.now();
  for (let batch = 0; batch < seconds; batch++) {
    const then = performance.now();
    const jobs = Array.from({ length: parallel }, (_, worker) => {
      const index = seq++;
      return { index, f: fixtures[(batch + worker) % fixtures.length], kind: mix[index % mix.length] };
    });
    await Promise.all(jobs.map(async ({ index, f, kind }) => {
      const path = kind === 'public' ? '/invitations/public/' + f.slug : kind === 'guests' ? '/guests/event/' + f.event :
        kind === 'dashboard' ? '/dashboard/event/' + f.event : kind === 'save' ? '/invitations/' + f.id : '/rsvps/public/' + f.slug;
      const opts = { headers: kind === 'public' ? {} : { Authorization: 'Bearer ' + f.token }, signal: AbortSignal.timeout(15000) };
      if (kind === 'save' || kind === 'rsvp') {
        opts.method = kind === 'save' ? 'PATCH' : 'POST';
        opts.headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(kind === 'save' ? { content: { ...content, visualDesignDraft: design } } :
          { name: 'Perf guest', email: `perf-rsvp-${run}-${index}@example.test`, response: 'confirmed', companions: 0 });
      }
      const t = performance.now();
      try {
        const response = await fetch('http://127.0.0.1:4000/api' + path, opts);
        await response.arrayBuffer();
        if (!response.ok) {
          const key = kind + ':' + response.status;
          errors[key] = (errors[key] || 0) + 1;
        } else (samples[kind] ??= []).push(performance.now() - t);
      } catch { errors[kind + ':network'] = (errors[kind + ':network'] || 0) + 1; }
    }));
    await delay(Math.max(0, 1000 - (performance.now() - then)));
    if ((batch + 1) % 60 === 0) console.log('PROGRESS', JSON.stringify({ parallel, seconds: batch + 1, requests: seq, errors }));
    if (Object.keys(errors).some(k => k.endsWith(':429') || k.endsWith(':503')) ||
      Object.values(errors).reduce((a, b) => a + b, 0) > 5) break;
  }
  const all = Object.values(samples).flat();
  const failed = Object.values(errors).reduce((a, b) => a + b, 0);
  console.log('PHASE', JSON.stringify({ parallel, requests: all.length + failed, seconds: Math.round((performance.now() - start) / 1000),
    p95: percentile(all, .95), p99: percentile(all, .99), errors,
    routes: Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, { n: v.length, p95: percentile(v, .95), p99: percentile(v, .99) }])) }));
  assert.equal(failed, 0, 'HTTP or network failures');
}

async function main() {
  const uri = new URL(process.env.MONGODB_URI);
  assert.equal(uri.hostname, 'velisse-staging.hhjajk0.mongodb.net');
  assert.equal(uri.pathname, '/velisse_staging');
  assert.equal(process.env.STRIPE_MODE, 'test');
  assert.equal(process.env.WHATSAPP_PROVIDER, 'disabled');
  assert.equal(process.env.SMTP_HOST, 'velisse-staging-mailpit');
  assert(!process.env.SMTP_SERVICE);
  await mongoose.connect(process.env.MONGODB_URI);
  assert.equal(mongoose.connection.name, 'velisse_staging');
  console.log('RUN', run, 'designBytes', Buffer.byteLength(JSON.stringify(design)));
  await seed();
  // The long run stays below the per-IP quota over each 15-minute window.
  const phases = process.argv.includes('--soak') ? [[1, 1800], [10, 20]] : [[2, 15], [5, 20], [10, 20], [1, 120]];
  for (const [parallel, seconds] of phases) await phase(parallel, seconds);
  const duplicates = await Rsvp.aggregate([{ $match: { event: { $in: events.map(id => new mongoose.Types.ObjectId(id)) } } },
    { $group: { _id: { event: '$event', email: '$emailNormalized' }, n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }]);
  assert.equal(duplicates.length, 0);
  console.log('RSVP_DUPLICATES', duplicates.length);
}

async function cleanup() {
  if (mongoose.connection.name === 'velisse_staging') {
    await RsvpActivity.deleteMany({ event: { $in: events } });
    await EventLog.deleteMany({ event: { $in: events } });
    await Rsvp.deleteMany({ event: { $in: events } });
    await Guest.deleteMany({ event: { $in: events }, owner: { $in: owners } });
    await Invitation.deleteMany({ _id: { $in: invitations }, owner: { $in: owners } });
    await Event.deleteMany({ _id: { $in: events }, owner: { $in: owners } });
    await User.deleteMany({ _id: { $in: owners } });
    console.log('FIXTURES_CLEANED', run);
  }
  await mongoose.disconnect();
}

main().catch(error => { console.error('LOAD_FAILED', error.name, error.code || ''); process.exitCode = 1; })
  .finally(cleanup).catch(error => { console.error('CLEANUP_FAILED', run, error.name); process.exitCode = 1; });
