const Event = require('../models/Event');
const Invitation = require('../models/Invitation');
const User = require('../models/User');
const { eventPublicAvailability } = require('../config/plans');
const asyncHandler = require('./asyncHandler');

async function assertPublicEventAvailable(event, owner) {
  if (!event) {
    const error = new Error('Evento no disponible');
    error.statusCode = 404;
    throw error;
  }
  const account = owner || await User.findById(event.owner).select('plan subscriptionPlan subscriptionStatus subscriptionCurrentPeriodEnd stripeSubscriptionId');
  const availability = eventPublicAvailability(account, event);
  if (availability === 'active') return;
  const error = new Error(availability === 'expired'
    ? 'La vigencia de este evento termino. Contacta al anfitrion para renovar su acceso.'
    : 'Evento no disponible');
  error.statusCode = availability === 'expired' ? 410 : 404;
  error.code = availability === 'expired' ? 'EVENT_PLAN_EXPIRED' : 'EVENT_UNAVAILABLE';
  throw error;
}

const requirePublicInvitationValidity = asyncHandler(async (req, res, next) => {
  const invitation = await Invitation.findOne({ slug: String(req.params.slug).toLowerCase().trim(), status: 'published' }).select('event');
  if (!invitation) return res.status(404).json({ message: 'Invitacion no publicada o no disponible' });
  await assertPublicEventAvailable(await Event.findById(invitation.event));
  next();
});

const requireExternalEventValidity = asyncHandler(async (req, _res, next) => {
  const event = await Event.findOne({
    externalPortalSlug: req.params.portalSlug,
    mode: { $in: ['external_dashboard', 'standalone_album'] },
    externalPortalEnabled: { $ne: false }
  });
  await assertPublicEventAvailable(event);
  next();
});

module.exports = { assertPublicEventAvailable, requirePublicInvitationValidity, requireExternalEventValidity };
