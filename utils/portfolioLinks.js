// The Dropbox links the Creative Director / admin paste to add a finished work to an artist's gallery (pure; tests/portfolioLinks.test.js).
// One link = one photo or one video. A whole folder is refused (share the file itself); ONE file inside a shared folder is taken — the
// link Dropbox gives a file opened in a shared folder ("/scl/fo/<folder>/<key>/<name>"), or the folder's page opened on it ("?preview=").
// The server then asks Dropbox for that file's own link when it can (controllers/artistGalleryController.js resolveFolderFiles). Only
// Dropbox's own hosts.
import { isAllowedMediaHost, PLAYABLE_EXTENSIONS } from './mediaProxy.js';

export const MAX_LINKS_PER_ADD = 20;
const PICTURES = ['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif'];

const extOf = (name) => {
  const n = String(name ?? '');
  return n.includes('.') ? n.split('.').pop().toLowerCase() : '';
};

/** Pasted text → the links in it, in order, each once (split on spaces, new lines, commas). */
export const splitLinks = (text) => {
  const parts = (Array.isArray(text) ? text : [text]).flatMap((t) => String(t ?? '').split(/[\s,]+/)).map((s) => s.trim()).filter(Boolean);
  return [...new Set(parts)];
};

export const WHOLE_FOLDER = 'That is a link to a whole Dropbox folder — open the photo or video in it and copy that one\'s link.';
export const FOLDER_FILE_UNREAD = 'That photo / video is inside a shared folder Dropbox did not open for us — open it in Dropbox and use Share → Copy link on the file itself.';

/**
 * A folder link that points at ONE file in it → { folderUrl (the folder's link, rlkey kept — '' when the file's own key and name are in
 * the address, [inPath]: it downloads by itself), name, path (in the folder, '/name'), inPath } or null (a whole folder, or not one).
 */
export const folderFileOf = (raw) => {
  let u;
  try {
    u = new URL(String(raw ?? '').trim());
  } catch {
    return null;
  }
  const segs = u.pathname.split('/').filter(Boolean);
  const isSh = segs[0] === 'sh';
  const isScl = segs[0] === 'scl' && segs[1] === 'fo';
  if (!isSh && !isScl) return null;
  const keyAt = isSh ? 2 : 3; // sh/<folder>/<key>/<name> · scl/fo/<folder>/<key>/<name>
  const folder = new URL(u.toString());
  folder.hash = '';
  for (const k of ['dl', 'raw', 'preview', 'st', 'e']) folder.searchParams.delete(k);
  let name = '';
  let inPath = false;
  try {
    if (segs.length > keyAt + 1) {
      name = decodeURIComponent(segs[segs.length - 1]);
      inPath = true;
    } else if (u.searchParams.get('preview')) {
      name = u.searchParams.get('preview');
    }
  } catch {
    return null;
  }
  name = name.trim();
  if (!name || name.includes('/') || name === '.' || name === '..' || !extOf(name)) return null;
  // a file's own link in the folder is its own address (the folder's link is not in it)
  return { folderUrl: inPath ? '' : folder.toString(), name, path: `/${name}`, inPath };
};

/**
 * One pasted Dropbox link → { link, fileUrl, fileName, mediaType } — link = as pasted (dl removed), fileUrl = the file itself (raw=1) —
 * or { error } in plain words.
 */
export const parseDropboxMedia = (raw) => {
  let u;
  try {
    u = new URL(String(raw ?? '').trim());
  } catch {
    return { error: 'That is not a link.' };
  }
  if (u.protocol !== 'https:') return { error: 'Use the https Dropbox link.' };
  if (!isAllowedMediaHost(u.hostname)) return { error: 'Only Dropbox links can be added.' };
  if (u.username || u.password || (u.port && u.port !== '443')) return { error: 'That is not a Dropbox file link.' };
  const segs = u.pathname.split('/').filter(Boolean);
  if (segs[0] === 'sh' || (segs[0] === 'scl' && segs[1] === 'fo')) {
    const f = folderFileOf(u.toString());
    if (!f) return { error: WHOLE_FOLDER };
    const ext = extOf(f.name);
    const mediaType = PICTURES.includes(ext) ? 'image' : PLAYABLE_EXTENSIONS.includes(ext) ? 'video' : '';
    if (!mediaType) return { error: `That file (${f.name}) is not a photo or a video the gallery shows (jpg, png, webp, heic, mp4, mov, m4v, webm).` };
    // the folder's page opened on a file has no address of the file itself: only Dropbox can say which (resolveFolderFiles)
    if (!f.inPath) return { error: FOLDER_FILE_UNREAD, folderFile: f, fileName: f.name, mediaType };
    u.hash = '';
    for (const k of ['dl', 'raw', 'preview']) u.searchParams.delete(k);
    const link = u.toString();
    u.searchParams.set('dl', '1'); // a file in a folder downloads with dl=1 (raw=1 does not always)
    return { link, fileUrl: u.toString(), fileName: f.name, mediaType, folderFile: f };
  }
  let fileName = '';
  try {
    fileName = segs.length ? decodeURIComponent(segs[segs.length - 1]) : '';
  } catch {
    return { error: 'That Dropbox link is broken.' };
  }
  const ext = extOf(fileName);
  const mediaType = PICTURES.includes(ext) ? 'image' : PLAYABLE_EXTENSIONS.includes(ext) ? 'video' : '';
  if (!mediaType) return { error: `That file (${fileName || 'no name'}) is not a photo or a video the gallery shows (jpg, png, webp, heic, mp4, mov, m4v, webm).` };
  u.hash = '';
  u.searchParams.delete('dl');
  const link = (() => {
    const l = new URL(u.toString());
    l.searchParams.delete('raw');
    return l.toString();
  })();
  if (u.hostname.endsWith('dropboxusercontent.com')) return { link, fileUrl: u.toString(), fileName, mediaType };
  u.searchParams.set('raw', '1');
  return { link, fileUrl: u.toString(), fileName, mediaType };
};

/** Pasted text → { items: [parsed…], refused: [{ link, reason }] }; more than MAX_LINKS_PER_ADD links → only that many are taken. */
export const parseDropboxLinks = (text) => {
  const links = splitLinks(text);
  const items = [];
  const refused = [];
  const seen = new Set();
  for (const l of links) {
    if (items.length >= MAX_LINKS_PER_ADD) {
      refused.push({ link: l, reason: `At most ${MAX_LINKS_PER_ADD} links at a time.` });
      continue;
    }
    const p = parseDropboxMedia(l);
    if (p.error) refused.push({ link: l, reason: p.error, ...(p.folderFile ? { folderFile: p.folderFile } : {}) });
    else if (seen.has(p.fileUrl)) refused.push({ link: l, reason: 'The same file twice.' });
    else {
      seen.add(p.fileUrl);
      items.push({ ...p, raw: l }); // raw = the link as it came in (what a name given with it is keyed by)
    }
  }
  return { items, refused };
};
