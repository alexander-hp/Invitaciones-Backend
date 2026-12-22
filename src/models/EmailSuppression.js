const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  addressHash: { type: String, required: true },
  scope: { type: String, required: true },
  reason: { type: String, enum: ['unsubscribe', 'bounce', 'complaint'], required: true }
}, { timestamps: true });
schema.index({ addressHash: 1, scope: 1 }, { unique: true });
module.exports = mongoose.model('EmailSuppression', schema);
