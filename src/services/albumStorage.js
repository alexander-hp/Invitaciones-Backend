const crypto = require('crypto');
const { DeleteObjectCommand, PutObjectCommand, S3Client } = require('@aws-sdk/client-s3');
const Event = require('../models/Event');
const User = require('../models/User');
const AlbumAsset = require('../models/AlbumAsset');
const env = require('../config/env');
const { getEffectivePlanLimits, assertEffectivePlanFeature } = require('../config/plans');
const { assertPublicEventAvailable } = require('../utils/publicEventValidity');
const privateMedia = require('./privateMedia');

const s3 = new S3Client({ region: env.awsRegion });
const MAX_IMAGE_SIZE = 8 * 1024 * 1024;
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

function failure(message, statusCode, code, feature) {
  return Object.assign(new Error(message), { statusCode, code, feature });
}

async function getAlbumUsage(eventId) {
  const [usage] = await AlbumAsset.aggregate([
    { $match: { event: eventId } },
    { $group: { _id: null, count: { $sum: 1 }, bytes: { $sum: { $ifNull: ['$size', MAX_IMAGE_SIZE] } } } }
  ]);
  return { count: usage?.count || 0, bytes: usage?.bytes || 0 };
}

async function createAlbumAsset(file, eventId, data) {
  if (!file || !Buffer.isBuffer(file.buffer) || !file.buffer.length) throw failure('Archivo requerido', 400);
  if (!IMAGE_TYPES.has(file.mimetype)) throw failure('Tipo de imagen no soportado', 400);
  const size = file.buffer.length;
  if (size > MAX_IMAGE_SIZE) throw failure('La imagen excede 8MB', 400);
  const token = crypto.randomUUID();
  // Serialize uploads across API instances before checking the stored usage.
  const event = await Event.findOneAndUpdate({
    _id: eventId,
    $or: [{ albumUploadLockUntil: { $exists: false } }, { albumUploadLockUntil: { $lte: new Date() } }]
  }, { albumUploadLockToken: token, albumUploadLockUntil: new Date(Date.now() + 120000) }, { new: true });
  if (!event) throw failure('Hay otra fotografia en proceso. Intenta de nuevo en unos segundos.', 409, 'ALBUM_UPLOAD_BUSY');
  let key;
  let uploaded = false;
  try {
    const owner = await User.findById(event.owner);
    await assertPublicEventAvailable(event, owner);
    assertEffectivePlanFeature(owner, event, 'collective_album', 'El album colectivo requiere un plan compatible');
    const limits = getEffectivePlanLimits(owner, event);
    const usage = await getAlbumUsage(event._id);
    if (usage.count >= limits.album_photos) {
      throw failure(`Alcanzaste el limite de ${limits.album_photos} fotografias. Elimina fotos o amplia tu plan.`, 402, 'PLAN_UPGRADE_REQUIRED', 'album_photos');
    }
    if (usage.bytes + size > limits.albumStorageBytes) {
      throw failure(`Alcanzaste el limite de almacenamiento de ${limits.album_storage}. Elimina fotos o amplia tu plan.`, 402, 'PLAN_UPGRADE_REQUIRED', 'album_storage');
    }
    if (!env.s3Bucket) throw failure('Almacenamiento no configurado', 503);
    const safeName = String(file.originalname || 'foto').replace(/[^a-zA-Z0-9._-]/g, '-').slice(-120);
    key = `album/${event.owner}/${event._id}/${crypto.randomUUID()}-${safeName}`;
    await s3.send(new PutObjectCommand({
      Bucket: env.s3Bucket, Key: key, ContentType: file.mimetype, Body: file.buffer
    }), { abortSignal: AbortSignal.timeout(60000) });
    uploaded = true;
    const base = env.mediaPublicBaseUrl || `https://${env.s3Bucket}.s3.${env.awsRegion}.amazonaws.com`;
    return await AlbumAsset.create({
      ...data, owner: event.owner, event: event._id, key, size, url: env.privateMediaEnabled ? privateMedia.reference(key) : `${base.replace(/\/$/, '')}/${key}`
    });
  } catch (error) {
    if (uploaded) {
      await s3.send(new DeleteObjectCommand({ Bucket: env.s3Bucket, Key: key }), { abortSignal: AbortSignal.timeout(15000) }).catch((cleanup) =>
        console.warn('Album upload cleanup failed:', cleanup.message));
    }
    throw error;
  } finally {
    await Event.updateOne({ _id: eventId, albumUploadLockToken: token }, {
      $unset: { albumUploadLockToken: '', albumUploadLockUntil: '' }
    });
  }
}

async function deleteAlbumAsset(asset) {
  if (!env.s3Bucket) throw failure('Almacenamiento no configurado', 503);
  await s3.send(new DeleteObjectCommand({ Bucket: env.s3Bucket, Key: asset.key }), { abortSignal: AbortSignal.timeout(60000) });
  await AlbumAsset.deleteOne({ _id: asset._id });
}

module.exports = { createAlbumAsset, deleteAlbumAsset, getAlbumUsage };
