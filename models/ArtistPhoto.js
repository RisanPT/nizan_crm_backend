import mongoose from 'mongoose';

// The profile photo an ARTIST set herself (controllers/artistStoryController.js). From 2026-12-21 it is kept in Cloudinary
// (services/profilePhotos.js — [cloudinaryId], [url]) and her Employee.profileImage is that Cloudinary address. The older ones (2026-12-11
// to 12-21) are in the company Dropbox ([path]) and her profileImage is our own address for them — /api/artist-portfolio/photos/<token>.
// [token] is set on every record (unique). A photo she replaced or took off is `current: false` until its file is removed (Dropbox or
// Cloudinary — services/artistStories.js). A photo HR sets is not here: HR's stays as it always was.

const artistPhotoSchema = new mongoose.Schema(
  {
    employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', required: true, index: true },
    token: { type: String, required: true, unique: true },
    path: { type: String, default: '' }, // Dropbox (the older ones)
    cloudinaryId: { type: String, default: '' }, // Cloudinary's public_id (2026-12-21 on)
    url: { type: String, default: '' }, // the Cloudinary address (= her profileImage while current)
    bytes: { type: Number, default: 0 },
    current: { type: Boolean, default: true },
    setBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

artistPhotoSchema.index({ current: 1, updatedAt: 1 });

const ArtistPhoto = mongoose.model('ArtistPhoto', artistPhotoSchema);
export default ArtistPhoto;
