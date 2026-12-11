const express = require('express');
const controller = require('../controllers/adminStorageController');
const { protect, requireRole } = require('../middleware/auth');
const { validate, z } = require('../utils/validate');

const router = express.Router();

const extendBody = z.object({
  days: z.number().int().min(1).max(730)
}).strict();

router.use(protect, requireRole('admin'));

router.get('/overview', controller.getStorageOverview);
router.delete('/events/:eventId/media', controller.purgeEventMedia);
router.delete('/events/:eventId', controller.deleteEventCompletely);
router.post('/events/:eventId/extend', validate(z.object({ body: extendBody })), controller.extendEventValidity);

module.exports = router;
