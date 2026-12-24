import { cloudinary } from '../config/cloudinary.js';
import { baseMime, MAIL_IMAGE_MIME } from '../middleware/mailUpload.js';

// Stores one internal-mail attachment on Cloudinary.
//  - images        -> `image` resource (viewable inline)
//  - documents     -> `raw` resource (PDF/Office delivered as the original file)
// URLs are unguessable Cloudinary links (not signed), the same trade-off as the
// other CRM uploads.

export const MAIL_FOLDER = 'team_n_crm/mail';
// Files sent in Community groups (same storage rules, their own folder).
export const COMMUNITY_FOLDER = 'team_n_crm/community';

const streamUpload = (buffer, options) =>
  new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(options, (err, result) =>
      err ? reject(err) : resolve(result),
    );
    stream.end(buffer);
  });

const safeName = (name) =>
  String(name || 'file')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .slice(0, 150);

export const uploadMailFile = async (file, folder = MAIL_FOLDER) => {
  const mime = baseMime(file.mimetype);
  const isImage = MAIL_IMAGE_MIME.test(mime);
  const name = safeName(file.originalname);
  const result = await streamUpload(file.buffer, {
    resource_type: isImage ? 'image' : 'raw',
    folder,
    // raw files keep their extension so they download with the right type
    use_filename: true,
    unique_filename: true,
    filename_override: name,
  });
  return { url: result.secure_url, name, size: file.size || result.bytes || 0, mime };
};

/// Splits a stored Cloudinary delivery link into what the signed download API
/// needs. Raw files keep their extension in the public id; images don't.
///   https://res.cloudinary.com/<cloud>/raw/upload/v123/team_n_crm/mail/a_x1.pdf
///     → { resourceType: 'raw', publicId: 'team_n_crm/mail/a_x1.pdf', format: '' }
///   https://res.cloudinary.com/<cloud>/image/upload/v123/team_n_crm/mail/p_x2.jpg
///     → { resourceType: 'image', publicId: 'team_n_crm/mail/p_x2', format: 'jpg' }
export const cloudinaryAssetFromUrl = (url) => {
  const m = /^https:\/\/res\.cloudinary\.com\/[^/]+\/(image|raw|video)\/upload\/(?:v\d+\/)?(.+)$/.exec(String(url || '').split('?')[0]);
  if (!m) return null;
  const resourceType = m[1];
  const path = decodeURIComponent(m[2]);
  if (resourceType === 'raw') return { resourceType, publicId: path, format: '' };
  const dot = path.lastIndexOf('.');
  return dot > path.lastIndexOf('/')
    ? { resourceType, publicId: path.slice(0, dot), format: path.slice(dot + 1) }
    : { resourceType, publicId: path, format: '' };
};

/// A short-lived signed link through Cloudinary's download API. It works even
/// when the account blocks plain delivery of PDF / ZIP files (Cloudinary then
/// answers the normal link with HTTP 401).
export const signedMailDownloadUrl = (url) => {
  const a = cloudinaryAssetFromUrl(url);
  if (!a) return null;
  return cloudinary.utils.private_download_url(a.publicId, a.format, {
    resource_type: a.resourceType,
    type: 'upload',
    expires_at: Math.floor(Date.now() / 1000) + 300,
  });
};

/// True for links this module created (our Cloudinary account, mail folder).
/// Send/draft refuse any other attachment URL, so a mail can't carry a link
/// dressed up as an attachment.
export const isOurMailAttachmentUrl = (url, folder = MAIL_FOLDER) => {
  const cloud = String(process.env.CLOUDINARY_CLOUD_NAME || '').trim();
  const u = String(url || '');
  if (!/^https:\/\/res\.cloudinary\.com\//.test(u)) return false;
  if (cloud && !u.startsWith(`https://res.cloudinary.com/${cloud}/`)) return false;
  return u.includes(`/${folder}/`);
};
