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

const run = crypto.randomBytes(6).toString('hex');
const ownerIds = [], eventIds = [], invitationIds = [];
const base = 'http://127.0.0.1:4000/api';
function percentile(values, quantile) {
  return Math.round(values[Math.ceil(values.length * quantile) - 1] || 0);
}

async function main() {
  const uri = process.env.MONGODB_URI;
  assert(uri && new URL(uri).pathname === '/velisse_staging', 'Restricted to velisse_staging');
  assert.equal(process.env.WHATSAPP_PROVIDER, 'disabled');
  assert(!process.env.STRIPE_SECRET_KEY && !process.env.SMTP_HOST && !process.env.SMTP_SERVICE);
  await mongoose.connect(uri);
  assert.equal(mongoose.connection.name, 'velisse_staging');
  const fixtures = [];
  for (let i = 0; i < 3; i++) {
    const owner = await User.create({ name: 'Staging probe', email: `probe-${run}-${i}@example.test` });
    ownerIds.push(owner.id);
    const event = await Event.create({ owner: owner.id, title: `Staging probe ${run}`,
      date: new Date(Date.now() + 2592000000), type: 'boda', status: 'published',
      plan: 'signature', planExpiresAt: new Date(Date.now() + 86400000) });
    eventIds.push(event.id);
    const content = { headline: event.title, template: 'visual-builder',
      visualDesign: { active: true, sections: Array.from({ length: 10 }, (_, section) => ({
        id: `section-${section}`, type: 'custom', layers: Array.from({ length: 10 }, (_, layer) => ({
          id: `layer-${layer}`, type: 'text', text: 'Contenido de prueba de rendimiento.'
        }))
      })) } };
    const invitation = await Invitation.create({ owner: owner.id, event: event.id,
      slug: `probe-${run}-${i}`, accessMode: 'open', status: 'published', publishedContent: content, content });
    invitationIds.push(invitation.id);
    await Guest.insertMany(Array.from({ length: 150 }, (_, index) => ({ owner: owner.id, event: event.id,
      name: `Probe guest ${index}`, email: `probe-${run}-${i}-${index}@example.test`, status: 'pending' })));
    fixtures.push({ event: event.id, slug: invitation.slug, token: jwt.sign({ sub: owner.id }, env.jwtSecret, { expiresIn: '1h' }) });
  }
  // Bounded, paced probe respects the actual per-IP production limits.
  for (const [parallel, batches] of [[2, 20], [5, 30], [10, 20]]) {
    const samples = [], errors = {}, start = performance.now();
    for (let batch = 0; batch < batches; batch++) {
      const then = performance.now();
      await Promise.all(Array.from({ length: parallel }, async (_, worker) => {
        const f = fixtures[(batch + worker) % fixtures.length];
        const kind = (batch * parallel + worker) % 5;
        const endpoint = kind < 3 ? `/invitations/public/${f.slug}` : kind === 3 ? `/guests/event/${f.event}` : `/dashboard/event/${f.event}`;
        const requestStart = performance.now();
        try {
          const res = await fetch(base + endpoint, { headers: kind < 3 ? {} : { Authorization: `Bearer ${f.token}` }, signal: AbortSignal.timeout(15000) });
          await res.arrayBuffer();
          if (res.ok) samples.push(performance.now() - requestStart);
          else errors[res.status] = (errors[res.status] || 0) + 1;
        } catch { errors.network = (errors.network || 0) + 1; }
      }));
      await new Promise(resolve => setTimeout(resolve, Math.max(0, 1000 - (performance.now() - then))));
    }
    samples.sort((a, b) => a - b);
    console.log(JSON.stringify({ parallel, requests: batches * parallel, seconds: Math.round((performance.now() - start) / 1000), p95Ms: percentile(samples, .95), p99Ms: percentile(samples, .99), errors }));
    assert.equal(Object.keys(errors).length, 0, 'Unexpected API errors');
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(async () => {
  if (mongoose.connection.readyState === 1 && mongoose.connection.name === 'velisse_staging') {
    await Rsvp.deleteMany({ invitation: { $in: invitationIds } });
    await Guest.deleteMany({ event: { $in: eventIds }, owner: { $in: ownerIds } });
    await Invitation.deleteMany({ _id: { $in: invitationIds }, owner: { $in: ownerIds } });
    await Event.deleteMany({ _id: { $in: eventIds }, owner: { $in: ownerIds } });
    await User.deleteMany({ _id: { $in: ownerIds } });
    console.log('Temporary fixtures removed');
  }
  await mongoose.disconnect();
});
