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

router.get('/plans', protect, controller.listPlans);
router.get('/status', protect, controller.status);
router.post('/checkout', protect, validate(z.object({ body: checkoutBody })), controller.createCheckout);
router.post('/dev-switch-plan', protect, validate(z.object({ body: devSwitchBody })), controller.devSwitchPlan);
// router.post('/webhook', controller.webhook);
module.exports = router;
