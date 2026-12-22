// An artist's OWN profile photo is kept in Cloudinary (folder [PROFILE_PHOTO_FOLDER]) — the user, 2026-12-21: "the profile picture
// need save to the cloudinary not in the dropbox". From 2026-12-11 to then it went to the company Dropbox and was shown through our
// own address (/api/artist-portfolio/photos/<token>); those older ones still show (and go when she replaces or removes them).
// HR's photos go to the folder team_n_crm (/api/upload), so a photo in this folder is one she set herself.
//
// Cloudinary's settings are loaded only when a photo is really saved or removed (config/cloudinary.js reads .env); tests put their own
// store in its place ([_setProfilePhotoStore]) — so a test never reaches Cloudinary.
import crypto from 'node:crypto';
import ArtistPhoto from '../models/ArtistPhoto.js';
import { isOwnProfilePhoto } from '../utils/storyRules.js';
import { temporaryLink } from './dropbox.js';
import { deleteDropboxFile } from './storyMedia.js';

export const PROFILE_PHOTO_FOLDER = 'team_n_profile_photos';
const MAX_SIDE = 800;

let store = null;
/** Tests: { save(source, { name }) → { url, publicId }, remove(publicId) → bool } in place of Cloudinary (null = Cloudinary again). */
export const _setProfilePhotoStore = (s) => {
  store = s ?? null;
};
const cloud = async () => (await import('../config/cloudinary.js')).cloudinary;

/** The file's name in Cloudinary: "artist_<employee id>_<yyyymmddhhmmss>_<6 random hex>" — never her name, never the same twice. */
export const profilePhotoName = (employeeId, at = new Date()) =>
  `artist_${String(employeeId).replace(/[^A-Za-z0-9]/g, '')}_${at.toISOString().replace(/[^0-9]/g, '').slice(0, 14)}_${crypto.randomBytes(3).toString('hex')}`;

/** Saves [source] (the photo's bytes, or an https link to it) as [name] → { url, publicId }. Throws when Cloudinary refuses. */
export const saveProfilePhotoFile = async (source, { name }) => {
  if (store) return store.save(source, { name });
  const c = await cloud();
  const options = {
    folder: PROFILE_PHOTO_FOLDER,
    public_id: name,
    overwrite: false,
    resource_type: 'image',
    transformation: [{ width: MAX_SIDE, height: MAX_SIDE, crop: 'limit' }],
  };
  const r = Buffer.isBuffer(source)
    ? await new Promise((resolve, reject) => {
        const up = c.uploader.upload_stream(options, (err, out) => (err ? reject(err) : resolve(out)));
        up.end(source);
      })
    : await c.uploader.upload(String(source), options);
  const url = String(r?.secure_url ?? '');
  if (!url) throw new Error('Cloudinary did not keep the photo.');
  return { url, publicId: String(r?.public_id ?? '') };
};

/** A Dropbox file's short-lived link (Cloudinary fetches the photo from it) — throws when Dropbox gives none (the file is gone). */
export const dropboxPhotoLink = async (path) => {
  const link = await temporaryLink(path);
  if (!link) throw new Error('Dropbox has no such file.');
  return link;
};

/** Removes a kept photo's files — in Cloudinary and, for an older one, in Dropbox → true when both are gone (or were never there);
 * false = try again later (the clean-up does). */
export const deleteKeptPhoto = async (p) => {
  try {
    let gone = true;
    if (p?.cloudinaryId) {
      if (store) gone = !!(await store.remove(p.cloudinaryId));
      else {
        const r = await (await cloud()).uploader.destroy(p.cloudinaryId, { resource_type: 'image', invalidate: true });
        gone = r?.result === 'ok' || r?.result === 'not found';
      }
    }
    if (p?.path) gone = (await deleteDropboxFile(p.path)) && gone;
    return gone;
  } catch {
    return false;
  }
};

/** HR changed or took off (employee form / page) a photo she had set herself: her photo record is let go, and its file is removed
 * by the stories clean-up (services/artistStories.js) → how many were let go. A photo HR set, or no change: nothing. */
export const releaseOwnPhoto = async (employeeId, oldUrl, newUrl) => {
  if (!oldUrl || oldUrl === newUrl || !isOwnProfilePhoto(oldUrl)) return 0;
  const r = await ArtistPhoto.updateMany({ employeeId, current: true }, { $set: { current: false } });
  return r.modifiedCount ?? 0;
};
