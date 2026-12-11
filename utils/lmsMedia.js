import { cloudinary } from '../config/cloudinary.js';
import { cloudinaryAssetFromUrl, signedMailDownloadUrl } from './mailMedia.js';

// Training & LMS files on Cloudinary (2026-12-04): photos as image resources
// (shown directly), presentations as raw files opened through the server.
export const LMS_FOLDER = 'team_n_crm/lms';

const safeName = (n) => String(n || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').slice(0, 150);
const stream = (buffer, options) =>
  new Promise((resolve, reject) => {
    const s = cloudinary.uploader.upload_stream(options, (err, r) => (err ? reject(err) : resolve(r)));
    s.end(buffer);
  });

export const uploadLmsImage = async (file, sub) => {
  const r = await stream(file.buffer, { resource_type: 'image', folder: `${LMS_FOLDER}/${sub}` });
  return r.secure_url;
};

export const uploadLmsPresentation = async (file) => {
  const name = safeName(file.originalname);
  const r = await stream(file.buffer, {
    resource_type: 'raw',
    folder: `${LMS_FOLDER}/presentations`,
    use_filename: true,
    unique_filename: true,
    filename_override: name,
  });
  return { url: r.secure_url, name };
};

export const isOurLmsUrl = (url) => {
  const cloud = String(process.env.CLOUDINARY_CLOUD_NAME || '').trim();
  const u = String(url || '');
  if (!/^https:\/\/res\.cloudinary\.com\//.test(u)) return false;
  if (cloud && !u.startsWith(`https://res.cloudinary.com/${cloud}/`)) return false;
  return u.includes(`/${LMS_FOLDER}/`);
};

/// Best effort: a failure only leaves an unused file.
export const destroyLmsFile = async (url) => {
  if (!isOurLmsUrl(url)) return;
  const a = cloudinaryAssetFromUrl(url);
  if (!a) return;
  try {
    await cloudinary.uploader.destroy(a.publicId, { resource_type: a.resourceType, invalidate: true });
  } catch (err) {
    console.warn('[LMS] old file not removed:', err?.message || err);
  }
};

/// Fetches a stored file, retrying through a signed link when plain delivery is refused.
export const fetchLmsFile = async (url) => {
  let r = await fetch(url);
  if (!r.ok && [401, 403, 404].includes(r.status)) {
    const signed = signedMailDownloadUrl(url);
    if (signed) {
      const retry = await fetch(signed);
      if (retry.ok) r = retry;
    }
  }
  return r;
};
