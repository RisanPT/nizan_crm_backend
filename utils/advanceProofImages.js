import { cloudinary } from '../config/cloudinary.js';

// The payment screenshot a client uploads on her booking confirmation form
// lives on Cloudinary; the form and the booking keep only the link and public
// id (same trade-off as consultation photos: unguessable, not signed). Large
// screenshots are scaled down on upload.

const FOLDER = () =>
  String(process.env.ADVANCE_PROOF_FOLDER || '').trim() || 'team_n_crm/advance_proofs';

// Kept on an object so tests can swap them out and never reach Cloudinary.
export const advanceProofStore = {
  upload: (buffer) =>
    new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        {
          resource_type: 'image',
          folder: FOLDER(),
          transformation: [{ width: 2000, height: 2000, crop: 'limit' }],
        },
        (err, result) => (err ? reject(err) : resolve(result))
      );
      stream.end(buffer);
    }),
  destroy: (publicId) => cloudinary.uploader.destroy(publicId, { resource_type: 'image' }),
};

/// Uploads one screenshot. Returns { url, publicId }.
export const uploadAdvanceProof = async (buffer) => {
  const result = await advanceProofStore.upload(buffer);
  return { url: result.secure_url, publicId: result.public_id };
};

/// Deletes one screenshot. Never throws — a failed delete only leaves an
/// orphaned file behind.
export const deleteAdvanceProof = async (publicId) => {
  if (!publicId) return;
  try {
    await advanceProofStore.destroy(publicId);
  } catch (err) {
    console.error('advance proof delete failed:', err.message);
  }
};
