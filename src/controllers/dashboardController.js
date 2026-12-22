const Event = require('../models/Event');
const Guest = require('../models/Guest');
const Rsvp = require('../models/Rsvp');
const Invitation = require('../models/Invitation');
const WhatsAppMessageLog = require('../models/WhatsAppMessageLog');
const asyncHandler = require('../utils/asyncHandler');
const { requireEventAccess } = require('../utils/eventAccess');
const { lastEmailFilter } = require('../services/emailQuota');
const { getEffectivePlanLimits } = require('../config/plans');

exports.summary = asyncHandler(async (req, res) => {
  const owner = req.user._id;
  const ownerEvents = await Event.find({ owner }).select('_id +emailAcceptedCount');
  const eventIds = ownerEvents.map((event) => event._id);
  const legacyEventIds = ownerEvents.filter(event => event.emailAcceptedCount == null).map(event => event._id);
  const acceptedEmails = ownerEvents.reduce((total, event) => total + (event.emailAcceptedCount || 0), 0);
  const [invitations, guests, confirmed, declined, pendingGuests, companions, emailSent, whatsappSent, opened, failed, checkedIn] = await Promise.all([
    Invitation.countDocuments({ owner }),
    Guest.countDocuments({ owner }),
    Rsvp.countDocuments({ event: { $in: eventIds }, response: 'confirmed' }),
    Rsvp.countDocuments({ event: { $in: eventIds }, response: 'declined' }),
    Guest.countDocuments({ owner, status: 'pending' }),
    Rsvp.aggregate([{ $match: { event: { $in: eventIds } } }, { $group: { _id: null, total: { $sum: '$companions' } } }]),
    Guest.countDocuments({ owner, event: { $in: legacyEventIds }, ...lastEmailFilter }),
    WhatsAppMessageLog.countDocuments({ owner, status: { $in: ['sent', 'delivered', 'read'] } }),
    Guest.countDocuments({ owner, communicationStatus: 'opened' }),
    Guest.countDocuments({ owner, communicationStatus: 'failed' }),
    Guest.countDocuments({ owner, checkedIn: true })
  ]);

  res.json({
    metrics: {
      events: ownerEvents.length,
      invitations,
      guests,
      confirmed,
      declined,
      pending: pendingGuests,
      companions: companions[0]?.total || 0,
      emailSent: acceptedEmails + emailSent,
      whatsappSent,
      opened,
      failed,
      checkedIn
    }
  });
});

exports.eventSummary = asyncHandler(async (req, res) => {
  const { event, ownerPlanUser } = await requireEventAccess({ eventId: req.params.eventId, user: req.user, permission: 'view_metrics', select: '_id +emailQuotaUsed +emailAcceptedCount' });
  const owner = event.owner;
  const [guests, confirmed, declined, pending, emailSent, whatsappSent, opened, failed, checkedIn] = await Promise.all([
    Guest.countDocuments({ owner, event: event._id }),
    Guest.countDocuments({ owner, event: event._id, status: 'confirmed' }),
    Guest.countDocuments({ owner, event: event._id, status: 'declined' }),
    Guest.countDocuments({ owner, event: event._id, status: 'pending' }),
    event.emailAcceptedCount == null ? Guest.countDocuments({ owner, event: event._id, ...lastEmailFilter }) : Promise.resolve(event.emailAcceptedCount),
    WhatsAppMessageLog.countDocuments({ owner, event: event._id, status: { $in: ['sent', 'delivered', 'read'] } }),
    Guest.countDocuments({ owner, event: event._id, communicationStatus: 'opened' }),
    Guest.countDocuments({ owner, event: event._id, communicationStatus: 'failed' }),
    Guest.countDocuments({ owner, event: event._id, checkedIn: true })
  ]);
  const emailQuotaLimit = getEffectivePlanLimits(ownerPlanUser, event).emails;
  res.json({ metrics: { guests, confirmed, declined, pending, emailSent, emailQuotaUsed: event.emailQuotaUsed ?? emailSent, emailQuotaLimit, whatsappSent, opened, failed, checkedIn } });
});
