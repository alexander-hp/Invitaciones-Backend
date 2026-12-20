const express = require('express');
const rateLimit = require('express-rate-limit');
const controller = require('../controllers/rsvpController');
const { protect } = require('../middleware/auth');
const { validate, z } = require('../utils/validate');

const env = require('../config/env');

const router = express.Router();
const publicRsvpLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 1000, standardHeaders: true, legacyHeaders: false, skip: () => env.nodeEnv !== 'production' });
const publicRsvpBody = z.object({
  guest: z.string().min(12).optional(),
  name: z.string().min(2),
  email: z.union([z.string().email(), z.literal('')]).optional(),
  response: z.enum(['confirmed', 'declined', 'maybe']),
  companions: z.number().int().min(0).optional(),
  companionNames: z.array(z.string()).optional(),
  mealPreference: z.string().max(200).optional(),
  dietaryRestrictions: z.string().max(300).optional(),
  menuSelection: z.string().max(200).optional(),
  customAnswers: z.array(z.object({
    key: z.string().min(1),
    label: z.string().optional(),
    value: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional()
  }).strict()).optional(),
  message: z.string().optional(),
  declineConfirmed: z.boolean().optional(),
  phone: z.string().min(6).max(30).optional(),
  phoneCountryCode: z.string().regex(/^\+\d{1,4}$/, 'Codigo de pais invalido').optional(),
  phoneNationalNumber: z.string().regex(/^\d+$/, 'Numero de telefono invalido').min(6).max(15).optional()
}).strict();

const { requirePublicInvitationValidity, requireExternalEventValidity } = require('../utils/publicEventValidity');
router.post('/public/:slug', publicRsvpLimiter, requirePublicInvitationValidity, validate(z.object({ body: publicRsvpBody })), controller.submitPublic);
router.post('/public-event/:portalSlug', publicRsvpLimiter, requireExternalEventValidity, validate(z.object({ body: publicRsvpBody })), controller.submitPublicEvent);
router.get('/event/:eventId', protect, controller.listByEvent);
router.get('/event/:eventId/export', protect, controller.exportByEvent);

module.exports = router;
