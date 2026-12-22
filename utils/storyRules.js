// ARTISTS' STORIES (the user, 2026-12-11: "in artist gallery needed instagram story ... also the portfolio screen show their stories and
// profile picture"). Pure rules — tests/storyRules.test.js.
//   - A story: a photo or a short video an artist posts from her phone, shown for 24 hours as a ring at the top of the Artist Gallery
//     and her Portfolio. Only what she posts to her story: uploading / approving a work never adds it to a story (the user: "when
//     upload video didn't need the also upload to story it was seperate logic" — the earlier automatic work stories were dropped).
//   - It is live at once; the Creative Director / admin may take one down, and the artist is told why.
//   - She keeps chosen ones as Highlights on her Portfolio (they stay after the 24 hours).
//   - Every story she posts is also kept in the Creative Director's Artist Gallery, in its "Stories" tab — after its 24 hours too,
//     for good (the user: "when they upload the story that story in creative director role gallery"; only the Creative Director and
//     admin / management see that tab; nothing is deleted by itself — the CD deletes one by hand, she deletes her own).
//   - Her stories' files are kept in the company Dropbox (the user: "no need store cloudinary it's store the drop box") and open only
//     through addresses our server makes (services/storyMedia.js). The profile photo she sets went there too until 2026-12-21; since
//     then it is kept in Cloudinary (the user: "the profile picture need save to the cloudinary not in the dropbox" —
//     services/profilePhotos.js).

import crypto from 'node:crypto';

export const STORY_HOURS = 24;
export const STORY_MS = STORY_HOURS * 3600 * 1000;
export const MAX_STORY_PHOTO_BYTES = 15 * 1024 * 1024;
export const MAX_STORY_VIDEO_BYTES = 100 * 1024 * 1024;
export const MAX_STORY_VIDEO_SECONDS = 60;
export const MAX_STORIES_PER_DAY = 20; // her own, posted in the last 24 hours
export const MAX_CAPTION = 150;
export const MAX_PROFILE_PHOTO_BYTES = 10 * 1024 * 1024;
export const MAX_HIGHLIGHTS = 20;
export const MAX_HIGHLIGHT_STORIES = 100;
export const MAX_HIGHLIGHT_TITLE = 24;
export const MAX_STORY_VIEWS = 2000;
export const MAX_RINGS = 100;
export const MAX_RING_STORIES = 30;
// an upload never finished goes after a day (cleaned up when the stories are read); a story is kept for good (the CD's Stories tab) —
// only an old automatic work story (no file) goes, 2 days past its 24 hours
export const UPLOAD_KEEP_MS = 24 * 3600 * 1000;
export const EXPIRED_KEEP_MS = 2 * 24 * 3600 * 1000;
// the Creative Director's Stories tab: a page of stories (three across, as the gallery)
export const STORY_LIBRARY_PAGE = 36;
const MAX_LIBRARY_PAGE = 1000;

// what a story / profile photo is sent as: a picture every phone and browser shows (an iPhone's HEIC is sent as JPEG by the app), a video
// the app plays (utils/mediaProxy.js)
export const STORY_PHOTO_FORMATS = ['jpg', 'jpeg', 'png', 'webp'];
export const STORY_VIDEO_FORMATS = ['mp4', 'mov', 'm4v', 'webm'];
// a story's play address lasts 2–3 hours (to the end of the hour after next: the same address all hour, so the picture is kept)
export const STORY_LINK_MS = 2 * 3600 * 1000;
const HOUR_MS = 3600 * 1000;

export const STORY_REMOVE_REASONS = [
  { key: 'privacy', label: "Shows the bride or a client without their OK" },
  { key: 'quality', label: "Not up to Team N's standard" },
  { key: 'offtopic', label: 'Not about our work' },
  { key: 'other', label: 'Something else' },
];

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const fail = (message) => ({ ok: false, message });

const extOf = (name) => {
  const n = str(name).trim();
  return n.includes('.') ? n.split('.').pop().toLowerCase() : '';
};

/**
 * What she is about to post: { fileName, size } → { ok, value: { mediaType: 'photo' | 'video', ext, size } } or { ok:false, message }.
 * The kind comes from the file's own name (its first bytes are checked again as it arrives — utils/portfolioUpload.js pieceRefusal).
 */
export const cleanStoryUpload = (body = {}) => {
  const ext = extOf(body.fileName);
  const mediaType = STORY_PHOTO_FORMATS.includes(ext) ? 'photo' : STORY_VIDEO_FORMATS.includes(ext) ? 'video' : '';
  if (!mediaType) return fail('A story is a photo (JPEG, PNG or WebP) or a video (MP4, MOV or WebM).');
  const size = Number(body.size);
  if (!Number.isSafeInteger(size) || size <= 0) return fail('That file looks empty.');
  const max = mediaType === 'photo' ? MAX_STORY_PHOTO_BYTES : MAX_STORY_VIDEO_BYTES;
  if (size > max) return fail(`A story ${mediaType} must be under ${max / 1024 / 1024} MB.`);
  return { ok: true, value: { mediaType, ext: ext === 'jpeg' ? 'jpg' : ext, size } };
};

/** Her new profile photo: { fileName, size } → { ok, value: { ext, size } } or { ok:false, message }. */
export const cleanProfileUpload = (body = {}) => {
  const ext = extOf(body.fileName);
  if (!STORY_PHOTO_FORMATS.includes(ext)) return fail('Choose a photo (JPEG, PNG or WebP).');
  const size = Number(body.size);
  if (!Number.isSafeInteger(size) || size <= 0) return fail('That photo looks empty.');
  if (size > MAX_PROFILE_PHOTO_BYTES) return fail(`The photo must be under ${MAX_PROFILE_PHOTO_BYTES / 1024 / 1024} MB.`);
  return { ok: true, value: { ext: ext === 'jpeg' ? 'jpg' : ext, size } };
};

/** A caption: one line of plain text, at most [MAX_CAPTION] characters. */
export const cleanCaption = (v) => {
  const c = str(v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (c.length > MAX_CAPTION) return fail(`Keep the caption under ${MAX_CAPTION} characters.`);
  return { ok: true, value: c };
};

/** Taking a story down: a reason from [STORY_REMOVE_REASONS] and a note (needed for "Something else"). */
export const cleanRemoval = (body = {}) => {
  const reason = STORY_REMOVE_REASONS.find((r) => r.key === str(body.reason).trim());
  if (!reason) return fail('Choose why it is taken down.');
  const note = str(body.note).replace(/\s+/g, ' ').trim();
  if (note.length > 300) return fail('Keep the note under 300 characters.');
  if (reason.key === 'other' && note.length < 3) return fail('Say why it is taken down.');
  return { ok: true, value: { reason: reason.key, label: reason.label, note } };
};

/** A Highlight's name: 1–[MAX_HIGHLIGHT_TITLE] characters. */
export const cleanHighlightTitle = (v) => {
  const t = str(v).replace(/\s+/g, ' ').trim();
  if (!t) return fail('Name the Highlight.');
  if (t.length > MAX_HIGHLIGHT_TITLE) return fail(`Keep the name under ${MAX_HIGHLIGHT_TITLE} characters.`);
  return { ok: true, value: t };
};

/** Is her own story still in the ring at [now]? (posted, not taken down or deleted, within its 24 hours) */
export const isLive = (s, now = new Date()) => s?.status === 'active' && !!s.expiresAt && new Date(s.expiresAt) > now;

/**
 * The rings, in order: hers first, then the one with the newest story. [stories]: [{ employeeId, at, ... }] (what each one posted).
 * Each ring's stories oldest first (as they play); at most [MAX_RING_STORIES] — the newest ones.
 */
export const ringsOf = (stories, { me = '', max = MAX_RINGS } = {}) => {
  const by = new Map();
  for (const s of stories ?? []) {
    const id = idOf(s.employeeId);
    if (!id) continue;
    if (!by.has(id)) by.set(id, []);
    by.get(id).push(s);
  }
  const rings = [...by.entries()].map(([employeeId, list]) => {
    const sorted = [...list].sort((a, b) => new Date(a.at) - new Date(b.at)).slice(-MAX_RING_STORIES);
    return { employeeId, latestAt: sorted[sorted.length - 1].at, stories: sorted };
  });
  rings.sort((a, b) => (a.employeeId === me ? -1 : b.employeeId === me ? 1 : new Date(b.latestAt) - new Date(a.latestAt)));
  return rings.slice(0, max);
};

/** A viewer seen once: adds [userId] to [views] when not there yet and not past the cap → the new list (or the same one). */
export const withView = (views, userId, at = new Date()) => {
  const list = views ?? [];
  if (!userId || list.some((v) => idOf(v.userId) === idOf(userId)) || list.length >= MAX_STORY_VIEWS) return list;
  return [...list, { userId, at }];
};

/** The notice to an artist whose story was taken down. */
export const removedNotice = ({ byName, label, note }) => ({
  title: 'Your story was taken down',
  message: `${byName || 'The Creative Director'} took down your story: ${label}${note ? ` — "${note}"` : ''}.`,
});

// ── where the files go in the company Dropbox ───────────────────────────────

const cleanName = (v) => str(v).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Artist';

/** A story's file: "<root>/Stories/2026-12/Story 2026-12-11 Nihala 101530.mp4" ([day] India's date, [who] her first name, [stamp] hhmmss). */
export const storyPath = ({ root, day, who, stamp, ext }) => `${root}/Stories/${str(day).slice(0, 7)}/Story ${day} ${cleanName(who).split(' ')[0]} ${stamp}.${ext}`;
/** A video story's picture, next to it: "… 101530 (cover).jpg". */
export const posterPathOf = (path) => `${str(path).replace(/\.[^./]+$/, '')} (cover).jpg`;
/** Her profile photo: "<root>/Profile photos/Nihala K 2026-12-11 101530.jpg". */
export const profilePhotoPath = ({ root, day, who, stamp, ext }) => `${root}/Profile photos/${cleanName(who)} ${day} ${stamp}.${ext}`;

// ── the addresses the files open at ─────────────────────────────────────────

const b64 = (v) => Buffer.from(v).toString('base64url');
const keyOf = (secret) => crypto.createHmac('sha256', String(secret)).update('story-file:v1').digest();
const sigOf = (payload, secret) => b64(crypto.createHmac('sha256', keyOf(secret)).update(payload).digest());

/**
 * The address a story's file ([part] 'file' | 'poster') opens at, for ONE viewer: what a photo / video player sends (it cannot send the
 * login). [app]: the phone app's (it is sent straight to Dropbox). Good to the end of the hour 2 hours on — the same all hour.
 */
export const signStoryFileToken = ({ storyId, part = 'file', viewer, app = false }, { secret, now = Date.now(), ttlMs = STORY_LINK_MS } = {}) => {
  if (!secret) throw new Error('No secret to sign story links with.');
  const body = { s: idOf(storyId), p: part === 'poster' ? 'poster' : 'file', v: idOf(viewer), a: app ? 1 : 0, e: Math.ceil((now + ttlMs) / HOUR_MS) * HOUR_MS };
  const payload = b64(JSON.stringify(body));
  return `${payload}.${sigOf(payload, secret)}`;
};

/** → { storyId, part, viewer, app } or { error: 'bad' | 'expired' }. */
export const verifyStoryFileToken = (token, { secret, now = Date.now() } = {}) => {
  const [payload, sig, extra] = str(token).split('.');
  if (!payload || !sig || extra !== undefined || !secret) return { error: 'bad' };
  const want = Buffer.from(sigOf(payload, secret));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return { error: 'bad' };
  let b;
  try {
    b = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return { error: 'bad' };
  }
  if (!/^[a-f0-9]{24}$/.test(str(b?.s)) || !/^[a-f0-9]{24}$/.test(str(b?.v)) || !['file', 'poster'].includes(b?.p) || typeof b?.e !== 'number') return { error: 'bad' };
  if (b.e <= now) return { error: 'expired' };
  return { storyId: b.s, part: b.p, viewer: b.v, app: b.a === 1 };
};

/** A fresh, unguessable name for her profile photo's address. */
export const newPhotoToken = () => crypto.randomBytes(16).toString('hex');
export const PROFILE_PHOTO_ROUTE = '/api/artist-portfolio/photos/';
/** The photo she set herself: its address's token (else '' — HR's photo, or none). */
export const profilePhotoTokenOf = (url) => {
  const m = /\/api\/artist-portfolio\/photos\/([a-f0-9]{32})(?:[?#]|$)/.exec(str(url));
  return m ? m[1] : '';
};

/** A photo she set herself in Cloudinary (services/profilePhotos.js, folder team_n_profile_photos; HR's go to team_n_crm). */
export const OWN_CLOUDINARY_PHOTO = /^https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/(?:[^/?#]+\/)*team_n_profile_photos\/[^/?#]+$/;

/** Did SHE set this photo (so she may take it off)? Her Cloudinary one (2026-12-21 on), or her older Dropbox one. HR's: no. */
export const isOwnProfilePhoto = (url) => OWN_CLOUDINARY_PHOTO.test(str(url)) || !!profilePhotoTokenOf(url);

/** The Stories tab's filters (?artist=&month=YYYY-MM&type=photo|video&page=) → { artist, month, type, page }; anything else ignored. */
export const cleanLibraryQuery = (q = {}) => {
  const str = (v) => (typeof v === 'string' ? v.trim() : ''); // never a list / an object (?month[]=…)
  const artist = str(q.artist);
  const month = str(q.month);
  const type = str(q.type);
  const page = Math.floor(Number(typeof q.page === 'number' ? q.page : str(q.page)));
  return {
    artist: /^[a-f0-9]{24}$/i.test(artist) ? artist : '',
    month: /^20\d\d-(0[1-9]|1[0-2])$/.test(month) ? month : '',
    type: ['photo', 'video'].includes(type) ? type : '',
    page: Number.isFinite(page) && page >= 1 ? Math.min(page, MAX_LIBRARY_PAGE) : 1,
  };
};

/** A month (YYYY-MM) in India time → { from, to } (to is the next month's start). */
export const istMonthRange = (month) => {
  const [y, m] = month.split('-').map(Number);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  return { from: new Date(`${month}-01T00:00:00+05:30`), to: new Date(`${next}-01T00:00:00+05:30`) };
};
