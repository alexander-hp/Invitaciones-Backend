const mongoose = require('mongoose');

const rsvpSchema = new mongoose.Schema({
  invitation: { type: mongoose.Schema.Types.ObjectId, ref: 'Invitation', index: true },
  event: { type: mongoose.Schema.Types.ObjectId, ref: 'Event', required: true, index: true },
  guest: { type: mongoose.Schema.Types.ObjectId, ref: 'Guest' },
  name: { type: String, required: true, trim: true },
  email: { type: String, lowercase: true, trim: true },
  emailNormalized: { type: String, lowercase: true, trim: true, index: true },
  response: { type: String, enum: ['confirmed', 'declined', 'maybe'], required: true },
  companions: { type: Number, default: 0 },
  companionNames: [{ type: String, trim: true }],
  attendingCount: { type: Number, default: 1 },
  customAnswers: [{
    key: { type: String, trim: true },
    label: { type: String, trim: true },
    value: mongoose.Schema.Types.Mixed
  }],
  message: String,
  phoneCountryCode: { type: String, trim: true },
  phoneNationalNumber: { type: String, trim: true },
  phoneE164: { type: String, trim: true, index: true },
  phoneVerified: { type: Boolean, default: false },
  phoneVerificationStatus: { type: String, enum: ['not_started', 'pending', 'verified', 'failed'], default: 'not_started' }
}, { timestamps: true });

// The event and invitation (null for an external portal) define the response scope.
rsvpSchema.index(
  { event: 1, invitation: 1, guest: 1 },
  { unique: true, partialFilterExpression: { guest: { $type: 'objectId' } } }
);
rsvpSchema.index(
  { event: 1, invitation: 1, emailNormalized: 1 },
  { unique: true, partialFilterExpression: { emailNormalized: { $type: 'string' } } }
);

module.exports = mongoose.model('Rsvp', rsvpSchema);
