const express = require('express');
const multer = require('multer');
const controller = require('../controllers/eventAccessController');
const { validate, z } = require('../utils/validate');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });

router.get('/:token', controller.session);
router.post('/:token/check-in', validate(z.object({ body: z.object({ code: z.string().min(4) }).strict() })), controller.checkIn);
router.post('/:token/album', upload.single('file'), validate(z.object({
  body: z.object({
    uploaderName: z.string().max(120).optional(),
    uploaderEmail: z.string().email().optional(),
    status: z.enum(['pending', 'approved']).optional()
  }).strict()
})), controller.uploadAlbum);
router.patch('/:token/album/:assetId', validate(z.object({ body: z.object({ status: z.enum(['pending', 'approved', 'rejected']).optional(), tags: z.array(z.string().trim().min(1).max(50)).optional() }).strict().refine((b) => Object.keys(b).length > 0, 'Se requiere al menos un campo') })), controller.updateAlbum);
router.patch('/:token/song-requests/:songRequestId', validate(z.object({
  body: z.object({
    status: z.enum(['pending', 'approved', 'rejected', 'played']).optional(),
    sortOrder: z.number().int().optional(),
    priority: z.enum(['high', 'normal']).optional()
  }).strict().refine((body) => body.status || body.sortOrder !== undefined || body.priority, 'Se requiere status, prioridad u orden')
})), controller.updateSong);
router.post('/:token/song-requests', validate(z.object({
  body: z.object({
    title: z.string().optional(),
    artist: z.string().optional(),
    query: z.string().optional(),
    sourceUrl: z.string().optional(),
    url: z.string().optional(),
    dedication: z.string().optional(),
    requesterName: z.string().optional()
  }).strict()
})), controller.addSong);

// Rutas del Portal de Invitado (guest_portal)
router.post('/:token/guest/identify', validate(z.object({
  body: z.object({
    identifier: z.string().max(160).optional().or(z.literal('')),
    pin: z.string().max(40).optional().or(z.literal('')),
    guestToken: z.string().max(160).optional().or(z.literal('')),
    deviceToken: z.string().max(120).optional().or(z.literal(''))
  }).strict().refine((b) => Boolean((b.identifier || '').trim() || (b.guestToken || '').trim()), 'Ingresa tu correo, teléfono, código QR o enlace personal')
})), controller.identifyGuest);

router.get('/:token/guest/me', controller.guestMe);

router.post('/:token/guest/album', upload.single('file'), validate(z.object({
  body: z.object({
    uploaderName: z.string().max(120).optional().or(z.literal('')),
    uploaderEmail: z.string().email().optional().or(z.literal('')),
    deviceToken: z.string().max(120).optional().or(z.literal(''))
  }).strict()
})), controller.guestUploadAlbum);

router.delete('/:token/guest/album/:assetId', controller.guestRemoveAlbum);

router.post('/:token/guest/song-lookup', validate(z.object({
  body: z.object({
    query: z.string().min(1).max(300)
  }).strict()
})), controller.guestLookupSong);

router.post('/:token/guest/song-requests', validate(z.object({
  body: z.object({
    title: z.string().max(180).optional().or(z.literal('')),
    artist: z.string().max(180).optional().or(z.literal('')),
    query: z.string().max(300).optional().or(z.literal('')),
    sourceUrl: z.string().max(1000).optional().or(z.literal('')),
    url: z.string().max(1000).optional().or(z.literal('')),
    thumbnailUrl: z.string().max(1000).optional().or(z.literal('')),
    dedication: z.string().max(500).optional().or(z.literal('')),
    requesterName: z.string().max(120).optional().or(z.literal('')),
    requesterEmail: z.string().email().optional().or(z.literal('')),
    deviceToken: z.string().max(120).optional().or(z.literal(''))
  }).strict().refine((b) => Boolean((b.title || '').trim() || (b.query || '').trim() || (b.sourceUrl || '').trim() || (b.url || '').trim()), 'Ingresa una canción o búsqueda')
})), controller.guestCreateSong);

router.delete('/:token/guest/song-requests/:songRequestId', controller.guestRemoveSong);

router.post('/:token/guest/dedications', validate(z.object({
  body: z.object({
    publicName: z.string().max(120).optional().or(z.literal('')),
    email: z.string().email().optional().or(z.literal('')),
    message: z.string().min(2).max(1200),
    type: z.enum(['dedication', 'wish', 'memory', 'toast']).optional(),
    visibility: z.enum(['public', 'hosts_only']).optional(),
    deviceToken: z.string().max(120).optional().or(z.literal(''))
  }).strict()
})), controller.guestCreateDedication);

router.patch('/:token/guest/dedications/:dedicationId', validate(z.object({
  body: z.object({
    publicName: z.string().max(120).optional().or(z.literal('')),
    message: z.string().min(2).max(1200),
    visibility: z.enum(['public', 'hosts_only']).optional()
  }).strict()
})), controller.guestUpdateDedication);

router.delete('/:token/guest/dedications/:dedicationId', controller.guestRemoveDedication);

module.exports = router;
