const mongoose = require('mongoose');

// Pending applicants must not have guest credentials, passes or an RSVP.
const schema = new mongoose.Schema({
  invitation: { type: mongoose.Schema.Types.ObjectId, ref: 'Invitation', required: true },
  name: { type: String, required: true },
  email: { type: String, required: true },
  phone: String,
  companions: { type: Number, default: 0 }
}, { timestamps: true });
schema.index({ invitation: 1, email: 1 }, { unique: true });
schema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 86400 });

module.exports = mongoose.model('InvitationAccessRequest', schema);
