const express = require('express');
const rateLimit = require('express-rate-limit');
const controller = require('../controllers/facebookDeletionController');
const { protect, requireRole } = require('../middleware/auth');
const { validate, z } = require('../utils/validate');

const router = express.Router();
const limiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 120, standardHeaders: true, legacyHeaders: false });
router.post('/facebook/delete', limiter, controller.receive);
router.get('/facebook/status/:code', limiter, controller.status);
router.get('/admin/facebook', protect, requireRole('admin'), controller.list);
router.patch('/admin/facebook/:code', protect, requireRole('admin'), validate(z.object({ body: z.object({ status: z.enum(['in_progress', 'completed']), resolution: z.string().trim().min(10).max(1000).optional() }).strict().refine(b => b.status !== 'completed' || !!b.resolution, 'Documenta la resolucion antes de cerrar') })), controller.update);

module.exports = router;
