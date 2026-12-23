const Invitation = require('../models/Invitation');
const Event = require('../models/Event');
const VisualDesignRevision = require('../models/VisualDesignRevision');
const { getEffectivePlanLimits } = require('../config/plans');
const asyncHandler = require('../utils/asyncHandler');
const privateMedia = require('../services/privateMedia');

async function ownedInvitation(id, owner) {
  const invitation = await Invitation.findOne({ _id: id, owner });
  if (!invitation) {
    const error = new Error('Invitación no encontrada');
    error.statusCode = 404;
    throw error;
  }
  return invitation;
}

async function maxRevisionsForInvitation(invitation, user) {
  const event = invitation?.event ? await Event.findById(invitation.event).select('_id mode status createdAt plan planActivatedAt planExpiresAt plannerCovered addons') : null;
  const limits = getEffectivePlanLimits(user, event);
  return Math.max(1, Number(limits?.design_history || 20));
}

exports.list = asyncHandler(async (req, res) => {
  const invitation = await ownedInvitation(req.params.id, req.user._id);
  const maxRevisions = await maxRevisionsForInvitation(invitation, req.user);
  const revisions = await VisualDesignRevision.find({ invitation: req.params.id, owner: req.user._id })
    .select('label design createdAt updatedAt')
    .sort('-createdAt')
    .limit(maxRevisions);
  res.json({ revisions: await privateMedia.invitationView(revisions, invitation, privateMedia.PRIVATE_SECONDS), maxRevisions });
});

exports.create = asyncHandler(async (req, res) => {
  const invitation = await ownedInvitation(req.params.id, req.user._id);
  const maxRevisions = await maxRevisionsForInvitation(invitation, req.user);
  const revision = await VisualDesignRevision.create({
    owner: req.user._id,
    event: invitation.event,
    invitation: invitation._id,
    label: req.validated.body.label,
    design: req.validated.body.design
  });
  const stale = await VisualDesignRevision.find({ invitation: invitation._id, owner: req.user._id })
    .sort('-createdAt')
    .skip(maxRevisions)
    .select('_id');
  if (stale.length) await VisualDesignRevision.deleteMany({ _id: { $in: stale.map((item) => item._id) } });
  res.status(201).json({ revision: await privateMedia.invitationView(revision, invitation, privateMedia.PRIVATE_SECONDS), maxRevisions });
});

exports.restore = asyncHandler(async (req, res) => {
  const invitation = await ownedInvitation(req.params.id, req.user._id);
  const revision = await VisualDesignRevision.findOne({
    _id: req.params.revisionId,
    invitation: invitation._id,
    owner: req.user._id
  });
  if (!revision) {
    const error = new Error('Versión visual no encontrada');
    error.statusCode = 404;
    throw error;
  }
  invitation.content = invitation.content || {};
  invitation.content.visualDesignDraft = revision.design;
  invitation.markModified('content.visualDesignDraft');
  await invitation.save();
  res.json(await privateMedia.invitationView({ invitation, revision }, invitation, privateMedia.PRIVATE_SECONDS));
});

exports.remove = asyncHandler(async (req, res) => {
  await ownedInvitation(req.params.id, req.user._id);
  const revision = await VisualDesignRevision.findOneAndDelete({
    _id: req.params.revisionId,
    invitation: req.params.id,
    owner: req.user._id
  });
  if (!revision) {
    const error = new Error('Versión visual no encontrada');
    error.statusCode = 404;
    throw error;
  }
  res.json({ message: 'Versión eliminada' });
});
