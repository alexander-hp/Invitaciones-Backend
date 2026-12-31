const mongoose = require('mongoose');

const paymentSchema = new mongoose.Schema({
  owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  event: { type: mongoose.Schema.Types.ObjectId, ref: 'Event' },
  invitation: { type: mongoose.Schema.Types.ObjectId, ref: 'Invitation' },
  package: {
    type: String,
    enum: [
      'essential',
      'signature',
      'experience',
      'planner_studio_monthly',
      'planner_studio_yearly',
      'planner_pro_monthly',
      'planner_pro_yearly',
      'external_dashboard_12m',
      'addon_white_label',
      'addon_extra_guests',
      'addon_extra_photos',
      'addon_dj',
      'addon_premium_template',
      'addon_extra_collaborators',
      'addon_extension',
      'product_album_basic',
      'product_album_large',
      'product_renewal',
      'service_assistance',
      'service_custom_design',
      'service_concierge',
      'studio',
      'event',
      'pro',
      'basic',
      'premium',
      'organizer',
      'event_12m'
    ],
    required: true
  },
  billingType: { type: String, enum: ['one_time', 'subscription'], default: 'one_time' },
  scope: { type: String, enum: ['event', 'account'], default: 'event' },
  stripeSessionId: String,
  stripePaymentIntentId: { type: String, unique: true, sparse: true, select: false },
  stripeChargeId: { type: String, select: false },
  reconciliation: {
    state: { type: String, enum: ['pending', 'partial_review', 'full_review', 'dispute_review', 'revoking', 'reconciled'] },
    refundedAmount: Number,
    lastEventId: { type: String, select: false }
  },
  stripeEventId: String,
  stripeCustomerId: String,
  stripeSubscriptionId: String,
  status: { type: String, enum: ['pending', 'paid', 'failed', 'refunded'], default: 'pending' },
  paidAt: Date,
  activationStartedAt: Date,
  expiresAt: Date,
  amount: Number,
  currency: { type: String, default: 'mxn' }
}, { timestamps: true });

module.exports = mongoose.model('Payment', paymentSchema);
