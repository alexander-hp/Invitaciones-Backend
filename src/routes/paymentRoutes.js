const express = require('express');
const controller = require('../controllers/paymentController');
const { protect } = require('../middleware/auth');
const { validate, z } = require('../utils/validate');

const router = express.Router();

const checkoutBody = z.object({
  package: z.enum([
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
  ]),
  stripePriceId: z.string().trim().min(5).max(120).optional(),
  event: z.string().min(12).optional(),
  billingCycle: z.enum(['monthly', 'yearly']).optional(),
  invitation: z.string().min(12).optional()
}).strict();

const devSwitchBody = z.object({
  package: z.enum([
    'free',
    'essential',
    'signature',
    'experience',
    'planner_studio_monthly',
    'planner_studio_yearly',
    'planner_pro_monthly',
    'planner_pro_yearly',
    'external_dashboard_12m',
    'studio',
    'event',
    'pro',
    'basic',
    'premium',
    'organizer',
    'event_12m'
  ]),
  event: z.string().min(12).optional(),
  billingCycle: z.enum(['monthly', 'yearly']).optional(),
  invitation: z.string().min(12).optional()
}).strict();

const plannerSlotBody = z.object({
  eventId: z.string().min(12),
  covered: z.boolean()
}).strict();

router.get('/plans', protect, controller.listPlans);
router.get('/status', protect, controller.status);
router.post('/checkout', protect, validate(z.object({ body: checkoutBody })), controller.createCheckout);
router.post('/confirm-session', protect, controller.confirmSession);
router.post('/billing-portal', protect, controller.billingPortal);
router.post('/planner-slots', protect, validate(z.object({ body: plannerSlotBody })), controller.updatePlannerSlot);
router.post('/dev-switch-plan', protect, validate(z.object({ body: devSwitchBody })), controller.devSwitchPlan);
// router.post('/webhook', controller.webhook);
module.exports = router;
