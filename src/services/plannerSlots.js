const crypto = require('node:crypto');
const Event = require('../models/Event');
const User = require('../models/User');
const { getPlanDefinition, isSubscriptionActive } = require('../config/plans');

async function getPlannerUsage(user) {
  if (!isSubscriptionActive(user)) return null;
  const definition = getPlanDefinition(user.subscriptionPlan || user.plan);
  const limits = definition.plannerLimits;
  if (!limits) return null;
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const [activeUsed, monthUsed] = await Promise.all([
    Event.countDocuments({ owner: user._id, plannerCovered: true, status: { $ne: 'archived' } }),
    Event.countDocuments({ owner: user._id, plannerAssignedAt: { $gte: monthStart } })
  ]);
  return { activeUsed, activeLimit: limits.activeEvents, monthUsed, monthLimit: limits.newEventsPerMonth, planName: definition.name };
}

function error(message, statusCode) {
  return Object.assign(new Error(message), { statusCode });
}

// Serialize both event creation and explicit slot assignment across API processes.
async function withPlannerSlotLock(userId, action, leaseMs = 60000) {
  const token = crypto.randomUUID();
  let user;
  for (let attempt = 0; attempt < 50 && !user; attempt++) {
    user = await User.findOneAndUpdate({
      _id: userId,
      $or: [{ plannerSlotLockUntil: { $exists: false } }, { plannerSlotLockUntil: { $lte: new Date() } }]
    }, { plannerSlotLockToken: token, plannerSlotLockUntil: new Date(Date.now() + leaseMs) }, { returnDocument: 'after' });
    if (!user) await new Promise(resolve => setTimeout(resolve, 40));
  }
  if (!user) throw error('Hay otra asignacion de cupos en proceso. Intenta de nuevo.', 409);
  try {
    return await action(user);
  } finally {
    await User.updateOne({ _id: userId, plannerSlotLockToken: token },
      { $unset: { plannerSlotLockToken: '', plannerSlotLockUntil: '' } });
  }
}

async function assignPlannerSlot(user, eventId, covered) {
  return withPlannerSlotLock(user._id, async freshUser => {
    if (covered && !isSubscriptionActive(freshUser)) throw error('Necesitas una suscripcion Wedding Planner activa para asignar cupos.', 402);
    const event = await Event.findOne({ _id: eventId, owner: freshUser._id });
    if (!event) throw error('Evento no encontrado', 404);
    if (covered && (event.mode !== 'invitation' || event.status === 'archived')) {
      throw error('Solo puedes asignar cupos a eventos de invitacion no archivados.', 400);
    }
    if (covered && !event.plannerCovered) {
      const usage = await getPlannerUsage(freshUser);
      if (!usage || usage.activeUsed >= usage.activeLimit) {
        throw error('Ya ocupaste tus cupos de eventos activos. Libera uno o contrata un plan individual.', 402);
      }
      const now = new Date();
      const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
      const counted = event.plannerAssignedAt && new Date(event.plannerAssignedAt) >= monthStart;
      if (!counted && usage.monthUsed >= usage.monthLimit) {
        throw error('Ya asignaste tus eventos nuevos de este mes. Puedes pagar este evento por separado.', 402);
      }
      event.plannerCovered = true;
      if (!counted) event.plannerAssignedAt = now;
      await event.save();
    } else if (!covered && event.plannerCovered) {
      event.plannerCovered = false;
      await event.save();
    }
    return { event, user: freshUser, plannerUsage: await getPlannerUsage(freshUser) };
  });
}

module.exports = { getPlannerUsage, withPlannerSlotLock, assignPlannerSlot };
