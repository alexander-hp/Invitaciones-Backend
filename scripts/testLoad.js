const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { performance, monitorEventLoopDelay } = require('node:perf_hooks');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const env = require('../src/config/env');

// This benchmark never targets a deployed API or writes to the application database.
env.nodeEnv = 'development';
env.stripeSecretKey = '';
env.whatsappProvider = 'disabled';
env.smtpHost = '';
env.smtpService = '';
const app = require('../src/app');
const User = require('../src/models/User');
const Event = require('../src/models/Event');
const Invitation = require('../src/models/Invitation');
const Guest = require('../src/models/Guest');
const Rsvp = require('../src/models/Rsvp');
const WhatsAppMessageLog = require('../src/models/WhatsAppMessageLog');
let server;

function numberSetting(name, fallback, max) {
  const value = Number(process.env[name] || fallback);
  assert(Number.isInteger(value) && value > 0 && value <= max, name + ' out of range');
  return value;
}

const seconds = numberSetting('LOAD_SECONDS', 8, 120);
const eventCount = numberSetting('LOAD_EVENTS', 20, 100);
const guestCount = numberSetting('LOAD_GUESTS', 150, 500);
const concurrency = (process.env.LOAD_CONCURRENCY || '5,20,50').split(',').map(Number);
assert(concurrency.every(n => Number.isInteger(n) && n > 0 && n <= 100), 'Invalid LOAD_CONCURRENCY');
const includeWrites = process.env.LOAD_WRITES === 'true';
const emailService = require('../src/services/emailService');
emailService.sendRsvpNotification = async () => {};

function percentile(values, p) {
  if (!values.length) return null;
  return Math.round(values[Math.ceil(values.length * p) - 1] * 10) / 10;
}

async function main() {
  await mongoose.connect('mongodb://127.0.0.1:27017', {
    dbName: 'load_test_' + crypto.randomBytes(8).toString('hex')
  });
  await Promise.all([User, Event, Invitation, Guest, Rsvp, WhatsAppMessageLog].map(model => model.init()));
  const fixtures = [];
  for (let i = 0; i < eventCount; i++) {
    const owner = await User.create({ name: 'Load owner', email: `load-${i}@example.test` });
    const event = await Event.create({ owner: owner.id, title: `Load event ${i}`, date: new Date(),
      type: 'boda', status: 'published', plan: 'signature', planExpiresAt: new Date(Date.now() + 86400000) });
    const content = { headline: event.title, storyBody: 'Texto de prueba', template: 'visual-builder',
      visualDesign: { active: true, sections: Array.from({ length: 10 }, (_, index) => ({
        id: 'section-' + index, type: 'custom', layers: Array.from({ length: 10 }, (_, layer) => ({
          id: 'layer-' + layer, type: 'text', text: 'Contenido de prueba para medir el renderizado de invitaciones.'
        }))
      })) } };
    const invitation = await Invitation.create({ owner: owner.id, event: event.id, slug: 'load-event-' + i,
      status: 'published', publishedContent: content, content: { headline: event.title } });
    await Guest.insertMany(Array.from({ length: guestCount }, (_, j) => ({
      owner: owner.id, event: event.id, name: 'Guest ' + j, email: `guest-${i}-${j}@example.test`,
      status: j % 3 === 0 ? 'confirmed' : 'pending'
    })));
    fixtures.push({ event: event.id, slug: invitation.slug, token: jwt.sign({ sub: owner.id }, env.jwtSecret, { expiresIn: '1h' }) });
  }
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  // Suppress per-request terminal logging: it would dominate the benchmark.
  const write = process.stdout.write;
  let totalErrors = 0;
  console.log(JSON.stringify({ node: process.version, events: eventCount, guests: eventCount * guestCount, seconds, concurrency, includeWrites }));
  for (const parallel of concurrency) {
    const samples = { public: [], guests: [], dashboard: [] };
    if (includeWrites) samples.rsvp = [];
    const errors = {};
    const delay = monitorEventLoopDelay({ resolution: 20 });
    let requests = 0;
    delay.enable();
    const start = performance.now();
    try {
      process.stdout.write = () => true;
      await Promise.all(Array.from({ length: parallel }, async (_, worker) => {
        let iteration = 0;
        while (performance.now() - start < seconds * 1000) {
          const fixture = fixtures[(worker + iteration) % fixtures.length];
          const mix = includeWrites ? ['public', 'public', 'guests', 'dashboard', 'rsvp'] : ['public', 'public', 'public', 'guests', 'dashboard'];
          const kind = mix[(worker + iteration++) % mix.length];
          const path = kind === 'public' ? '/invitations/public/' + fixture.slug
            : kind === 'guests' ? '/guests/event/' + fixture.event
              : kind === 'rsvp' ? '/rsvps/public/' + fixture.slug : '/dashboard/event/' + fixture.event;
          const then = performance.now();
          try {
            const response = await fetch(base + path, {
              method: kind === 'rsvp' ? 'POST' : 'GET',
              headers: kind === 'rsvp' ? { 'Content-Type': 'application/json' } : kind === 'public' ? {} : { Authorization: 'Bearer ' + fixture.token },
              ...(kind === 'rsvp' ? { body: JSON.stringify({
                name: 'Load participant ' + worker, email: 'load-rsvp-' + worker + '@example.test',
                response: 'confirmed', companions: 0
              }) } : {}),
              signal: AbortSignal.timeout(15000)
            });
            await response.arrayBuffer();
            if (response.ok) samples[kind].push(performance.now() - then);
            else errors[response.status] = (errors[response.status] || 0) + 1;
          } catch {
            errors.network = (errors.network || 0) + 1;
          }
          requests++;
        }
      }));
    } finally {
      process.stdout.write = write;
      delay.disable();
    }
    const failures = Object.values(errors).reduce((a, b) => a + b, 0);
    totalErrors += failures;
    const all = Object.values(samples).flat().sort((a, b) => a - b);
    console.log(JSON.stringify({ parallel, requests, rps: Math.round(requests / ((performance.now() - start) / 1000)),
      errors, p95Ms: percentile(all, .95), p99Ms: percentile(all, .99),
      eventLoopP99Ms: Math.round(delay.percentile(99) / 1e6), rssMB: Math.round(process.memoryUsage().rss / 1048576),
      routes: Object.fromEntries(Object.entries(samples).map(([key, values]) => {
        values.sort((a, b) => a - b);
        return [key, { count: values.length, p95Ms: percentile(values, .95), p99Ms: percentile(values, .99) }];
      })) }));
  }
  if (includeWrites) {
    const duplicates = await Rsvp.aggregate([
      { $group: { _id: { invitation: '$invitation', email: '$emailNormalized' }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } }, { $count: 'duplicates' }
    ]);
    assert.equal(duplicates.length, 0, 'Duplicate RSVP after concurrent writes');
    console.log(JSON.stringify({ savedRsvps: await Rsvp.countDocuments(), duplicateGroups: 0 }));
  }
  assert.equal(totalErrors, 0, 'Unexpected request errors');
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  if (mongoose.connection.readyState === 1) {
    assert(mongoose.connection.name.startsWith('load_test_'));
    await mongoose.connection.dropDatabase();
  }
  await mongoose.disconnect();
});
