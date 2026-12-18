import { dropboxEnabled, dropboxRpc, temporaryLink, uploadFile } from './dropbox.js';
import { fetchSource, streamDropboxFile } from './mediaStream.js';
import { grabFrame, isDropboxSource } from './videoThumbs.js';
import { fromPhoneApp } from '../utils/mediaProxy.js';
import { pictureTypeOf } from '../utils/dropboxFolder.js';
import { MAX_PROFILE_PHOTO_BYTES, PROFILE_PHOTO_ROUTE, posterPathOf, signStoryFileToken } from '../utils/storyRules.js';

// THE FILES OF THE ARTISTS' STORIES AND THE PROFILE PHOTOS THEY SET, in the company Dropbox (utils/storyRules.js; the user, 2026-12-11:
// "no need store cloudinary it's store the drop box"). The phone sends a file in pieces through our server, as the raw videos go
// (controllers/portfolioUploadController.js) — nothing is kept on Cloudinary.
//   - a story opens only through an address our server makes for each viewer (2–3 hours, and only while that login is on): the phone
//     app is sent on to a 4-hour Dropbox link (the video never passes through our server); a browser gets it through our server
//     (services/mediaStream.js — a browser cannot read Dropbox's links itself). A video's picture is a frame of it (ffmpeg), saved next
//     to it in Dropbox.
//   - a profile photo is shown everywhere (lists, chats, …) as before: our own address /api/artist-portfolio/photos/<token>, which hands
//     the photo on (kept in memory a while; the token changes with the photo, so browsers keep it as long as they like).
// Dropbox must be connected (services/dropbox.js) — until it is, "Add story" / "Change photo" say so.

const idOf = (v) => (v == null ? '' : String(v._id ?? v));

/** Can stories and profile photos be sent on this server? (Dropbox connected) */
export const mediaReady = () => dropboxEnabled();
export const fileSecret = () => process.env.MEDIA_STREAM_SECRET || process.env.JWT_SECRET || '';

let warnedNoBase = false;
/**
 * This server's own address as the app reaches it (behind nginx the request says https in X-Forwarded-Proto). Set PUBLIC_API_URL on the
 * server: without it the address comes from the request's Host, which the caller chooses — and a profile photo's address is stored and
 * shown to everyone (audit 2026-12-17). Without it a Host that is not a plain host name is never used.
 */
export const publicBase = (req) => {
  const env = String(process.env.PUBLIC_API_URL ?? '').trim().replace(/\/+$/, '');
  if (env) return env.replace(/\/api$/, '');
  if (!warnedNoBase) {
    warnedNoBase = true;
    console.warn('[media] PUBLIC_API_URL is not set — links are built from the request\'s Host. Set it to this server\'s https address.');
  }
  const p = String(req.get?.('x-forwarded-proto') ?? '').split(',')[0].trim() || req.protocol || 'http';
  const proto = p === 'https' ? 'https' : 'http';
  const h = String(req.get?.('host') ?? '').trim();
  const host = /^[A-Za-z0-9.-]{1,253}(:\d{1,5})?$/.test(h) ? h : 'localhost';
  return `${proto}://${host}`;
};

/** The addresses of stories' files for the viewer of [req] → (story, part 'file' | 'poster') → an address ('' when it cannot be made). */
export const storyLinker = (req, now = Date.now()) => {
  const secret = fileSecret();
  const base = publicBase(req);
  const viewer = idOf(req.user?._id);
  const app = fromPhoneApp(req);
  return (story, part = 'file') =>
    secret && viewer ? `${base}/api/artist-portfolio/story-file/${signStoryFileToken({ storyId: idOf(story), part, viewer, app }, { secret, now })}` : '';
};

// ── Dropbox's short-lived links (kept 3.5 hours: Dropbox's last 4) ──────────

const LINK_KEEP_MS = 3.5 * 3600 * 1000;
const MAX_LINKS = 500;
const links = new Map(); // path → { until, url }

/** A direct link to the file at [path] ('' when Dropbox has none). */
export const linkFor = async (path, now = Date.now()) => {
  const hit = links.get(path);
  if (hit && hit.until > now) return hit.url;
  const url = await temporaryLink(path);
  links.delete(path);
  if (url) {
    links.set(path, { until: now + LINK_KEEP_MS, url });
    if (links.size > MAX_LINKS) links.delete(links.keys().next().value);
  }
  return url;
};
export const _resetStoryLinks = () => {
  links.clear();
  photos.clear();
  photoBytes = 0;
};

/**
 * Sends a story's file ([path], named [fileName]) to its viewer: the phone app ([app]) on to Dropbox's own link; a browser through our
 * server (with byte ranges — a video player asks for pieces).
 */
export const sendStoryFile = async (req, res, { path, fileName, app }) => {
  const url = await linkFor(path).catch(() => '');
  if (!url) return res.status(404).json({ message: 'That story is no longer there.' });
  if (app) {
    res.set('Cache-Control', 'private, max-age=600');
    return res.redirect(302, url);
  }
  return streamDropboxFile(req, res, url, fileName);
};

/** Removes the file at [path] from Dropbox → true when it is gone (or was never there). */
export const deleteDropboxFile = async (path) => {
  if (!path) return true;
  links.delete(path);
  try {
    const r = await dropboxRpc('files/delete_v2', { path });
    return !r.error || /not_found/.test(r.error_summary ?? '');
  } catch {
    return false; // tried again by the clean-up
  }
};

// ── a video story's picture ─────────────────────────────────────────────────

let posterMaker = async (url) => {
  if (!isDropboxSource(url)) throw new Error('Not a Dropbox address.');
  return grabFrame([url]);
};
/** Tests: what makes a video's picture (url → JPEG bytes). */
export const _setStoryPosterMaker = (fn) => {
  posterMaker =
    fn ??
    (async (url) => {
      if (!isDropboxSource(url)) throw new Error('Not a Dropbox address.');
      return grabFrame([url]);
    });
};

/** A frame of the video at [path], saved next to it → the picture's path. Throws when it cannot be made. */
export const makePoster = async (path) => {
  const url = await linkFor(path);
  if (!url) throw new Error('Dropbox has no link for the video.');
  const jpg = await posterMaker(url);
  if (!jpg?.length) throw new Error('The video gave no picture.');
  return (await uploadFile(posterPathOf(path), jpg)).path;
};

// ── the profile photos ──────────────────────────────────────────────────────

/** Her photo's address everywhere in the app. */
export const profilePhotoUrl = (req, token) => `${publicBase(req)}${PROFILE_PHOTO_ROUTE}${token}`;

const PHOTO_KEEP_MS = 60 * 60 * 1000;
const PHOTO_CACHE_BYTES = 24 * 1024 * 1024;
const photos = new Map(); // token → { until, type, body }
let photoBytes = 0;
const forget = (token) => {
  const hit = photos.get(token);
  if (!hit) return;
  photos.delete(token);
  photoBytes -= hit.body.length;
};

/** The photo [photo] ({ token, path }) → { type, body } (from memory when it was fetched lately), or null. */
export const profilePhotoBytes = async (photo, now = Date.now()) => {
  const hit = photos.get(photo.token);
  if (hit && hit.until > now) return hit;
  forget(photo.token);
  const url = await linkFor(photo.path, now);
  if (!url) return null;
  const { res: up, problem } = await fetchSource(url);
  if (problem || !up.ok) {
    await up?.body?.cancel().catch(() => {});
    return null;
  }
  const body = Buffer.from(await up.arrayBuffer());
  if (!body.length || body.length > MAX_PROFILE_PHOTO_BYTES) return null;
  const type = pictureTypeOf(photo.path) ?? 'image/jpeg';
  const kept = { until: now + PHOTO_KEEP_MS, type, body };
  photos.set(photo.token, kept);
  photoBytes += body.length;
  // the oldest go first while the memory kept is over its cap
  while (photoBytes > PHOTO_CACHE_BYTES && photos.size > 1) forget(photos.keys().next().value);
  return kept;
};
export const forgetProfilePhoto = forget;
