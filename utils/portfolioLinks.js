// The Dropbox links the Creative Director / admin paste to add a finished work to an artist's gallery (pure; tests/portfolioLinks.test.js).
// One link = one photo or one video. Folders are refused (share the file itself). Only Dropbox's own hosts.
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
  if (segs[0] === 'sh' || (segs[0] === 'scl' && segs[1] === 'fo')) return { error: 'That is a Dropbox folder — share each photo or video itself.' };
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
    if (p.error) refused.push({ link: l, reason: p.error });
    else if (seen.has(p.fileUrl)) refused.push({ link: l, reason: 'The same file twice.' });
    else {
      seen.add(p.fileUrl);
      items.push({ ...p, raw: l }); // raw = the link as it came in (what a name given with it is keyed by)
    }
  }
  return { items, refused };
};
