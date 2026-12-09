const mongoose = require('mongoose');

const eventAccessTokenSchema = new mongoose.Schema({
  owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  event: { type: mongoose.Schema.Types.ObjectId, ref: 'Event', required: true, index: true },
  token: { type: String, required: true, unique: true, index: true },
  role: { type: String, enum: ['check_in', 'album_review', 'photographer', 'album_view', 'client_view', 'guest_ops', 'dj', 'integration_api', 'guest_portal'], required: true, index: true },
  label: { type: String, trim: true },
  sections: {
    album: { type: Boolean },
    songs: { type: Boolean },
    dedications: { type: Boolean },
    pass: { type: Boolean },
    checkIn: { type: Boolean },
    dj: { type: Boolean },
    clientView: { type: Boolean },
    integrationApi: { type: Boolean }
  },
  expiresAt: { type: Date, required: true, index: true },
  revokedAt: Date,
  lastUsedAt: Date
}, { timestamps: true });

module.exports = mongoose.model('EventAccessToken', eventAccessTokenSchema);
