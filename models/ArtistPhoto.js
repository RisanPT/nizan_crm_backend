import mongoose from 'mongoose';

// The profile photo an ARTIST set herself (controllers/artistStoryController.js), kept in the company Dropbox. Her Employee.profileImage
// is then our own address for it — /api/artist-portfolio/photos/<token> (a fresh, unguessable token each time) — which every screen shows
// as before. A photo she replaced or took off is `current: false` until its file is removed from Dropbox (services/artistStories.js).
// A photo HR sets is not here: HR's stays as it always was.

const artistPhotoSchema = new mongoose.Schema(
  {
    employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', required: true, index: true },
    token: { type: String, required: true, unique: true },
    path: { type: String, required: true },
    bytes: { type: Number, default: 0 },
    current: { type: Boolean, default: true },
    setBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

artistPhotoSchema.index({ current: 1, updatedAt: 1 });

const ArtistPhoto = mongoose.model('ArtistPhoto', artistPhotoSchema);
export default ArtistPhoto;
