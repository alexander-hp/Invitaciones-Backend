const mongoose = require('mongoose');
const Invitation = require('../models/Invitation');
const Rsvp = require('../models/Rsvp');
const env = require('../config/env');

const topologyChecks = new WeakMap();
const localQueues = new Map();

async function transactionSupported() {
  const client = mongoose.connection.getClient();
  if (!topologyChecks.has(client)) {
    const check = mongoose.connection.db.admin().command({ hello: 1 })
      .then(hello => Boolean(hello.setName || hello.msg === 'isdbgrid'));
    topologyChecks.set(client, check);
    check.catch(() => topologyChecks.delete(client));
  }
  return topologyChecks.get(client);
}

function unavailable() {
  return Object.assign(new Error('Invitacion no disponible'), { statusCode: 404 });
}

// Writing the same invitation document forces competing transactions to retry
// against the latest RSVP snapshot, even when they modify different guests.
async function withInvitationRsvpWrite(invitationId, action) {
  if (await transactionSupported()) {
    return mongoose.connection.transaction(async session => {
      const invitation = await Invitation.findOneAndUpdate({ _id: invitationId, status: 'published' },
        { $inc: { rsvpWriteVersion: 1 } }, { session, returnDocument: 'after', timestamps: false });
      if (!invitation) throw unavailable();
      return action(invitation, session);
    });
  }

  if (env.nodeEnv === 'production') {
    throw Object.assign(new Error('La base de datos no admite confirmaciones seguras'), { statusCode: 503 });
  }
  // Local standalone Mongo is supported only for a single development process.
  const key = String(invitationId);
  const previous = localQueues.get(key) || Promise.resolve();
  let release;
  const next = new Promise(resolve => { release = resolve; });
  localQueues.set(key, next);
  await previous;
  try {
    const invitation = await Invitation.findOne({ _id: invitationId, status: 'published' });
    if (!invitation) throw unavailable();
    return await action(invitation, null);
  } finally {
    release();
    if (localQueues.get(key) === next) localQueues.delete(key);
  }
}

async function assertInvitationCapacity(invitation, existingRsvp, nextAttendingCount, session) {
  const max = Number(invitation.rsvpSettings?.maxAttendees || 0);
  if (!max || nextAttendingCount <= 0) return;
  const confirmed = await Rsvp.find({ invitation: invitation._id, response: 'confirmed',
    ...(existingRsvp?._id ? { _id: { $ne: existingRsvp._id } } : {}) }).select('attendingCount companions').session(session).lean();
  const currentTotal = confirmed.reduce((sum, rsvp) => sum + Number(rsvp.attendingCount || (1 + Number(rsvp.companions || 0))), 0);
  if (currentTotal + nextAttendingCount > max) {
    throw Object.assign(new Error(`El cupo maximo de ${max} asistentes ya fue alcanzado`), { statusCode: 409 });
  }
}

module.exports = { withInvitationRsvpWrite, assertInvitationCapacity };
