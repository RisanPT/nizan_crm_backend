import { cloudinary } from '../config/cloudinary.js';
import { cloudinaryAssetFromUrl, signedMailDownloadUrl } from './mailMedia.js';

// Orientation plan PDFs on Cloudinary (2026-12-02), stored like mail documents:
// `raw` resources that keep their .pdf name. Opened through the server
// (lmsController.openOrientationDocument), never the plain link — Cloudinary may
// refuse plain PDF delivery (HTTP 401) on this account.

export const ORIENTATION_FOLDER = 'team_n_crm/orientation';

const safeName = (name) =>
  String(name || 'orientation.pdf')
    .replace(/[\/:*?"<>|\u0000-\u001f]+/g, '_')
    .slice(0, 150);

export const uploadOrientationPdf = async (file) => {
  const name = safeName(file.originalname);
  const result = await new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { resource_type: 'raw', folder: ORIENTATION_FOLDER, use_filename: true, unique_filename: true, filename_override: name },
      (err, r) => (err ? reject(err) : resolve(r)),
    );
    stream.end(file.buffer);
  });
  return { url: result.secure_url, name, size: file.size || result.bytes || 0 };
};

/// True for links this module created (our Cloudinary account, orientation folder).
export const isOurOrientationUrl = (url) => {
  const cloud = String(process.env.CLOUDINARY_CLOUD_NAME || '').trim();
  const u = String(url || '');
  if (!/^https:\/\/res\.cloudinary\.com\//.test(u)) return false;
  if (cloud && !u.startsWith(`https://res.cloudinary.com/${cloud}/`)) return false;
  return u.includes(`/${ORIENTATION_FOLDER}/`);
};

/// Removes a replaced / deleted PDF. Best effort: a failure only leaves an unused file.
export const destroyOrientationPdf = async (url) => {
  if (!isOurOrientationUrl(url)) return;
  const a = cloudinaryAssetFromUrl(url);
  if (!a) return;
  try {
    await cloudinary.uploader.destroy(a.publicId, { resource_type: a.resourceType, invalidate: true });
  } catch (err) {
    console.warn('[Orientation] old PDF not removed:', err?.message || err);
  }
};

/// Fetches the stored PDF, retrying through a signed link when plain delivery is refused.
export const fetchOrientationPdf = async (url) => {
  let upstream = await fetch(url);
  if (!upstream.ok && [401, 403, 404].includes(upstream.status)) {
    const signed = signedMailDownloadUrl(url);
    if (signed) {
      const retry = await fetch(signed);
      if (retry.ok) upstream = retry;
    }
  }
  return upstream;
};
