'use strict';

const Payment = require('../models/Payment');
const Event = require('../models/Event');

const types = new Set(['charge.refunded', 'refund.created', 'refund.updated', 'refund.failed',
  'charge.dispute.created', 'charge.dispute.updated', 'charge.dispute.closed']);
const handles = type => types.has(type);
const id = value => typeof value === 'string' ? value : value?.id;
const fields = '+stripePaymentIntentId +stripeChargeId';
function retry() {
  throw Object.assign(new Error('Conciliación de prueba pendiente. Reintentar evento.'), {statusCode:503});
}

// Called only after the usual Checkout ownership, amount and payment checks.
async function bindCheckout(payment, session) {
  const intent = id(session.payment_intent);
  if (session.livemode !== false || !session.id?.startsWith('cs_test_') || !intent?.startsWith('pi_')) return false;
  const result = await Payment.updateOne({
    _id:payment._id, billingType:'one_time', status:{$ne:'refunded'},
    $and:[
      {$or:[{stripeSessionId:session.id},{stripeSessionId:{$exists:false}}]},
      {$or:[{stripePaymentIntentId:intent},{stripePaymentIntentId:{$exists:false}}]}
    ]
  }, {$set:{stripePaymentIntentId:intent,stripeSessionId:session.id}});
  return result.matchedCount === 1;
}

async function reconcile(stripe, event) {
  if (event.livemode !== false || !handles(event.type)) return;
  const object = event.data.object;
  const intent = id(object.payment_intent);
  const chargeId = event.type === 'charge.refunded' ? object.id : id(object.charge);
  if (!intent?.startsWith('pi_') || !chargeId?.startsWith('ch_')) return;
  const charge = await stripe.charges.retrieve(chargeId, {expand:['refunds']});
  if (charge.livemode !== false || charge.id !== chargeId || id(charge.payment_intent) !== intent ||
      !charge.paid || !charge.captured || charge.status !== 'succeeded') return;
  const meta = charge.metadata || {};
  const payment = await Payment.findOne({stripePaymentIntentId:intent}).select(fields);
  if (!payment) {
    // A refund can arrive before the paid session. Retry only our own pending checkouts.
    if (/^[a-f0-9]{24}$/.test(meta.paymentId || '') && await Payment.exists({
      _id:meta.paymentId, billingType:'one_time',status:{$in:['pending','failed']},
      stripePaymentIntentId:{$exists:false}
    })) retry();
    return;
  }
  if (payment.billingType !== 'one_time' || !payment.stripeSessionId?.startsWith('cs_test_') ||
      (payment.stripeChargeId && payment.stripeChargeId !== chargeId) ||
      charge.amount !== payment.amount || charge.currency !== payment.currency ||
      !Number.isSafeInteger(payment.amount) || payment.amount <= 0 ||
      (meta.paymentId && meta.paymentId !== payment.id) ||
      (meta.package && meta.package !== payment.package) ||
      (meta.userId && meta.userId !== String(payment.owner)) ||
      (meta.eventId && meta.eventId !== String(payment.event))) return;
  if (payment.status === 'refunded') {
    if (payment.reconciliation?.state === 'revoking') await finishRevocation(payment);
    return;
  }
  if (payment.status !== 'paid') retry();

  // Use the canonical charge snapshot instead of incrementing on notifications.
  const refunds = charge.refunds;
  let total = 0;
  let incomplete = !Array.isArray(refunds?.data) || refunds.has_more !== false;
  const ids = new Set();
  for (const refund of refunds?.data || []) {
    if (!refund.id || ids.has(refund.id) || id(refund.charge) !== chargeId ||
        id(refund.payment_intent) !== intent || refund.currency !== payment.currency ||
        !Number.isSafeInteger(refund.amount) || refund.amount <= 0) return;
    ids.add(refund.id);
    if (refund.status === 'succeeded') total += refund.amount;
    else if (!['failed','canceled'].includes(refund.status)) incomplete = true;
  }
  if (total > payment.amount || total !== charge.amount_refunded ||
      charge.refunded !== (total === payment.amount)) incomplete = true;
  const disputed = event.type.startsWith('charge.dispute.') || charge.disputed !== false ||
    payment.reconciliation?.state === 'dispute_review';
  let state = 'pending';
  if (disputed) state = 'dispute_review';
  else if (!incomplete && total > 0) {
    state = total < payment.amount ? 'partial_review' : 'full_review';
    // No automatic plan, service, album or subscription cancellation.
    if (state === 'full_review' && payment.package === 'addon_white_label' && payment.event &&
        await Event.exists({_id:payment.event,owner:payment.owner,appliedPaymentIds:payment._id,
          addons:{$elemMatch:{paymentId:payment._id,packageKey:payment.package}}})) state = 'revoking';
  }
  if (payment.reconciliation?.refundedAmount > total) return;
  const updated = await Payment.findOneAndUpdate({_id:payment._id, status:'paid',
    stripePaymentIntentId:intent, updatedAt:payment.updatedAt}, {$set:{
    stripeChargeId:chargeId, reconciliation:{state, refundedAmount:total,lastEventId:event.id},
    ...(state === 'revoking' ? {status:'refunded'} : {})
  }}, {returnDocument:'after'});
  if (!updated) retry();
  if (state === 'revoking') await finishRevocation(updated);
}

// A retry between the two writes completes the same operation. Keep the original
// appliedPaymentIds marker so that a late Checkout delivery cannot add it again.
async function finishRevocation(payment) {
  if (payment.package !== 'addon_white_label' || !payment.event) return;
  const result = await Event.updateOne({_id:payment.event,owner:payment.owner,appliedPaymentIds:payment._id},
    {$pull:{addons:{packageKey:payment.package,paymentId:payment._id}}});
  if (!result.matchedCount) retry();
  await Payment.updateOne({_id:payment._id,status:'refunded','reconciliation.state':'revoking'},
    {$set:{'reconciliation.state':'reconciled'}});
}

module.exports = { bindCheckout, reconcile, handles };
