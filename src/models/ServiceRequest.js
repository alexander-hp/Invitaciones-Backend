const mongoose = require('mongoose');

const serviceRequestSchema = new mongoose.Schema({
  owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
  event: { type: mongoose.Schema.Types.ObjectId, ref: 'Event', index: true },
  payment: { type: mongoose.Schema.Types.ObjectId, ref: 'Payment' },
  packageKey: { type: String, required: true, trim: true, index: true },
  category: {
    type: String,
    enum: ['addon', 'product', 'service', 'concierge', 'plan'],
    default: 'service',
    index: true
  },
  itemName: { type: String, required: true, trim: true },
  price: { type: Number, default: 0, min: 0 },
  unit: { type: String, trim: true },
  stripePriceId: { type: String, trim: true },
  paymentStatus: {
    type: String,
    enum: ['unpaid', 'checkout_started', 'paid', 'dev_simulated'],
    default: 'unpaid',
    index: true
  },
  status: {
    type: String,
    enum: ['pending', 'in_progress', 'completed', 'canceled'],
    default: 'pending',
    index: true
  },
  userName: { type: String, required: true, trim: true },
  userEmail: { type: String, required: true, trim: true, lowercase: true },
  eventId: { type: String, trim: true },
  eventTitle: { type: String, trim: true },
  notes: { type: String, trim: true, maxlength: 2000 },
  adminNotes: { type: String, trim: true, maxlength: 2000 }
}, { timestamps: true });

module.exports = mongoose.model('ServiceRequest', serviceRequestSchema);
