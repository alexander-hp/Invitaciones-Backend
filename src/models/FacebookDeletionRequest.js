const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  subjectHash: { type: String, required: true, unique: true },
  confirmationCode: { type: String, required: true, unique: true },
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  status: { type: String, enum: ['pending', 'in_progress', 'completed'], default: 'pending', index: true },
  completedAt: Date,
  resolvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  resolution: { type: String, maxlength: 1000, select: false }
}, { timestamps: true });

module.exports = mongoose.model('FacebookDeletionRequest', schema);
