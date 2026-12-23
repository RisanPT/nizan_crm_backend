import { cloudinary } from '../config/cloudinary.js';
import { uploadChatFiles } from './chatMedia.js';

// The bride's photos (from her booking page) on Cloudinary, scaled down and stored as JPEG so an iPhone's HEIC opens everywhere. The
// CRM's voice notes go through the chat's voice path (always delivered as MP3). Kept on an object so tests never reach Cloudinary.
const destroy = async (publicId, resourceType) => {
  if (!publicId) return;
  try {
    await cloudinary.uploader.destroy(publicId, { resource_type: resourceType, invalidate: true });
  } catch (e) {
    console.warn('bridal file not removed:', publicId, e?.message || e);
  }
};

export const bridalStore = {
  uploadPhoto: (buffer) =>
    new Promise((resolve, reject) => {
      const s = cloudinary.uploader.upload_stream(
        { resource_type: 'image', folder: 'team_n_crm/bridal_details', format: 'jpg', transformation: [{ width: 2000, height: 2000, crop: 'limit' }] },
        (e, r) => (e ? reject(e) : resolve({ url: r.secure_url, publicId: r.public_id }))
      );
      s.end(buffer);
    }),
  uploadVoice: async (file, durationMs) => (await uploadChatFiles([file], { durationMs }))[0],
  destroyPhoto: (publicId) => destroy(publicId, 'image'),
  destroyVoice: (publicId) => destroy(publicId, 'video'), // Cloudinary keeps audio under 'video'
};
