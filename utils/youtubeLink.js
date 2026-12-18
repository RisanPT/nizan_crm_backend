// YouTube links for training course videos (2026-12-17). A module video may be a
// Dropbox file link (played through our server) or a YouTube link (played in
// YouTube's own embedded player inside the app). Only the video id is needed.

const HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be', 'www.youtube-nocookie.com', 'youtube-nocookie.com']);
const ID = /^[A-Za-z0-9_-]{11}$/;

/** Is this link on a YouTube host at all (so a bad one gets a YouTube-specific message)? */
export const isYoutubeHost = (link) => {
  try {
    return HOSTS.has(new URL(String(link ?? '').trim()).hostname.toLowerCase());
  } catch {
    return false;
  }
};

/** The 11-character video id of a YouTube link, or '' when it is not a link to one video. */
export const youtubeVideoId = (link) => {
  let u;
  try {
    u = new URL(String(link ?? '').trim());
  } catch {
    return '';
  }
  if (!['https:', 'http:'].includes(u.protocol) || !HOSTS.has(u.hostname.toLowerCase())) return '';
  const segs = u.pathname.split('/').filter(Boolean);
  let id = '';
  if (u.hostname.toLowerCase() === 'youtu.be') id = segs[0] || '';
  else if (segs[0] === 'watch') id = u.searchParams.get('v') || '';
  else if (['shorts', 'embed', 'live', 'v', 'e'].includes(segs[0])) id = segs[1] || '';
  return ID.test(id) ? id : '';
};

/** The link saved for a YouTube video (one form, whatever was pasted), or an error in plain words. */
export const youtubeVideoUrl = (link) => {
  const id = youtubeVideoId(link);
  if (!id) return { error: 'That YouTube link is not a link to one video — open the video and copy its link (Share → Copy).' };
  return { url: `https://www.youtube.com/watch?v=${id}`, id };
};
