const express = require('express');
const controller = require('../controllers/serviceRequestController');
const { protect, requireRole } = require('../middleware/auth');
const { validate, z } = require('../utils/validate');

const createBody = z.object({
  id: z.string().optional(),
  packageKey: z.string().min(2).max(80).optional(),
  category: z.enum(['addon', 'product', 'service', 'concierge', 'plan']).optional(),
  itemName: z.string().min(2).max(180),
  price: z.number().min(0).optional(),
  unit: z.string().max(120).optional(),
  stripePriceId: z.string().max(120).optional(),
  paymentStatus: z.enum(['unpaid', 'checkout_started', 'paid', 'dev_simulated']).optional(),
  status: z.enum(['pending', 'in_progress', 'completed', 'canceled']).optional(),
  userName: z.string().max(160).optional(),
  userEmail: z.string().email().optional(),
  eventId: z.string().max(80).optional(),
  eventTitle: z.string().max(200).optional(),
  notes: z.string().max(2000).optional(),
  source: z.string().optional(),
  createdAt: z.string().optional()
}).passthrough();

const adminUpdateBody = z.object({
  status: z.enum(['pending', 'in_progress', 'completed', 'canceled']).optional(),
  adminNotes: z.string().max(2000).optional(),
  paymentStatus: z.enum(['unpaid', 'checkout_started', 'paid', 'dev_simulated']).optional()
}).strict();

const userRouter = express.Router();
userRouter.post('/', protect, validate(z.object({ body: createBody })), controller.create);

const adminRouter = express.Router();
adminRouter.use(protect, requireRole('admin'));
adminRouter.get('/', controller.adminList);
adminRouter.patch('/:id', validate(z.object({ body: adminUpdateBody })), controller.adminUpdate);

module.exports = {
  userRouter,
  adminRouter
};
