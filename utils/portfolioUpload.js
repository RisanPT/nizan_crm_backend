// Files sent from the app into the company Dropbox in pieces (pure; tests/portfolioUpload.test.js) — services/portfolioUploads.js,
// controllers/portfolioUploadController.js:
//   - raw: an ARTIST's raw videos of her work day (her photos keep their own upload) → that day's footage folder, as her photos are.
//   - edited: the CREATIVE DIRECTOR's (admin's) finished photo or video of a work → the work's "Edited" folder, then straight into the
//     gallery — or, marked Rejected, kept out of it for training (utils/portfolioRejection.js cleanOutcome).
// A file is taken in pieces of CHUNK_BYTES, each starting where the last ended; what it really is comes from its first bytes.
import { photoTypeOf } from '../middleware/portfolioPhotoUpload.js';
import { PLAYABLE_EXTENSIONS } from './mediaProxy.js';

export const CHUNK_BYTES = 4 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 2 * 1024 * 1024 * 1024;
export const MAX_EDITED_PHOTO_BYTES = 40 * 1024 * 1024;
/** Uploads one person may have going at once (each holds a Dropbox session). */
export const MAX_OPEN_UPLOADS = 6;
/** An upload not finished in this long is dropped (Dropbox keeps a session about a week). */
export const UPLOAD_TTL_MS = 2 * 24 * 3600e3;

// submission = an ARTIST's edited video for the Creative Director to review (a film the app plays, like an edited one)
export const UPLOAD_KINDS = ['raw', 'edited', 'submission', 'work_edit']; // work_edit = a Marketing editor's file for an edit job (controllers/workEditController.js)
// a phone's raw clips (kept, not played in the app); a finished film must be one the app can play
export const RAW_VIDEO_EXTENSIONS = ['mp4', 'mov', 'm4v', '3gp', 'webm', 'mkv'];
export const PHOTO_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif'];
export const EDITED_VIDEO_EXTENSIONS = PLAYABLE_EXTENSIONS;

const fail = (message, status = 400) => ({ ok: false, message, status });
const mb = (n) => `${Math.round(n / 1024 / 1024)} MB`;
const gb = (n) => `${Math.round((n / 1024 / 1024 / 1024) * 10) / 10} GB`;

export const extOf = (name) => {
  const n = String(name ?? '').trim();
  return n.includes('.') ? n.split('.').pop().toLowerCase() : '';
};

/** A name Dropbox takes: no path or odd characters, at most 80 characters, the extension kept. */
export const safeFileName = (name, fallback = 'File') => {
  const ext = extOf(name);
  const base = String(name ?? '')
    .replace(/\.[^.]*$/, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .replace(/[.\s]+$/, '');
  return `${base || fallback}${ext ? `.${ext}` : ''}`;
};

/**
 * The file one asks to send ({ fileName, size }) for [kind] → { ok, value: { name, ext, mediaType, size } } or a refusal in plain words.
 * raw = videos only (her photos have their own button); edited = a photo or a film the app plays.
 */
export const cleanUploadFile = (kind, body) => {
  const b = body && typeof body === 'object' ? body : {};
  if (!UPLOAD_KINDS.includes(kind)) return fail('Not an upload this takes.');
  const name = String(b.fileName ?? '').trim();
  if (!name) return fail('Choose the file.');
  const ext = extOf(name);
  const size = Number(b.size);
  if (!Number.isSafeInteger(size) || size <= 0) return fail('That file is empty.');
  let mediaType = '';
  if (kind === 'raw') {
    if (!RAW_VIDEO_EXTENSIONS.includes(ext)) return fail(`Only videos go here (${RAW_VIDEO_EXTENSIONS.join(', ')}). Photos go through "Add photos".`, 415);
    mediaType = 'video';
  } else if (kind === 'submission') {
    if (!EDITED_VIDEO_EXTENSIONS.includes(ext)) return fail(`Send the edited video as ${EDITED_VIDEO_EXTENSIONS.join(', ')} — a film the app plays.`, 415);
    mediaType = 'video';
  } else if (PHOTO_EXTENSIONS.includes(ext)) mediaType = 'image';
  else if (EDITED_VIDEO_EXTENSIONS.includes(ext)) mediaType = 'video';
  else return fail(`That file (${name}) is not a photo or a video the gallery shows (${[...PHOTO_EXTENSIONS, ...EDITED_VIDEO_EXTENSIONS].join(', ')}).`, 415);
  const max = mediaType === 'video' ? MAX_VIDEO_BYTES : MAX_EDITED_PHOTO_BYTES;
  if (size > max) return fail(`That file is too big (${mediaType === 'video' ? gb(size) : mb(size)}). Up to ${mediaType === 'video' ? gb(max) : mb(max)} here — put bigger ones in Dropbox and paste the link.`, 413);
  return { ok: true, value: { name: safeFileName(name, mediaType === 'video' ? 'Video' : 'Photo'), ext, mediaType, size } };
};

/** What a file really is, from its first bytes → 'video' | 'image' | null. */
export const mediaKindOfBytes = (buf) => {
  if (!buf || buf.length < 12) return null;
  if (photoTypeOf(buf)) return 'image'; // JPEG, PNG, WebP, HEIC (a HEIC is "ftyp" with a picture's brand — read first)
  if (buf.toString('latin1', 4, 8) === 'ftyp') return 'video'; // MP4 / MOV / M4V / 3GP
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'video'; // WebM / MKV
  if (buf.toString('latin1', 0, 4) === 'OggS') return 'video'; // OGV
  return null;
};

/**
 * May the piece of [length] bytes at [offset] go on [upload] ({ offset, size, state, mediaType })? → null, or a refusal ({ message,
 * status, offset? } — offset = where the next piece must start, for the app to carry on from there).
 */
export const pieceRefusal = (upload, { offset, length, firstBytes = null }) => {
  if (!upload || upload.state !== 'open') return { message: 'That upload is closed. Start the file again.', status: 410 };
  if (!Number.isSafeInteger(offset) || offset < 0) return { message: 'Say where this piece starts (offset).', status: 400 };
  if (offset !== upload.offset) return { message: 'That piece does not follow the last one.', status: 409, offset: upload.offset };
  if (!length) return { message: 'That piece is empty.', status: 400 };
  if (length > CHUNK_BYTES) return { message: `Send the file in pieces of at most ${mb(CHUNK_BYTES)}.`, status: 413 };
  if (offset + length > upload.size) return { message: 'That is more than the file\'s size.', status: 400 };
  if (offset + length < upload.size && length !== CHUNK_BYTES) return { message: `Every piece but the last is ${mb(CHUNK_BYTES)}.`, status: 400 };
  if (offset === 0) {
    const kind = mediaKindOfBytes(firstBytes);
    if (kind !== upload.mediaType) return { message: upload.mediaType === 'video' ? 'That file is not a video.' : 'That file is not a photo.', status: 415, fatal: true };
  }
  return null;
};

/** Has every byte come? → null, or a refusal. */
export const finishRefusal = (upload) => {
  if (!upload || !['open'].includes(upload.state)) return { message: upload?.state === 'done' ? 'That file is in already.' : 'That upload is closed. Start the file again.', status: 409 };
  if (upload.offset !== upload.size) return { message: `Not all of the file is in yet (${Math.floor((upload.offset / upload.size) * 100)}%).`, status: 409, offset: upload.offset };
  return null;
};

/** The name a raw video gets in the work day's folder: "Video 2026-12-05 Nihala 101530.mp4" (Dropbox adds " (1)" to a name taken). */
export const rawVideoName = ({ day, who, stamp, ext }) => `Video ${day} ${who} ${stamp}.${ext}`;

/** An upload as the app needs it to carry on. */
export const uploadView = (u) => ({
  id: String(u._id),
  kind: u.kind,
  fileName: u.fileName,
  mediaType: u.mediaType,
  size: u.size,
  offset: u.offset,
  state: u.state,
  chunkBytes: CHUNK_BYTES,
});
