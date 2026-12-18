// A Dropbox VIDEO's own picture. A video added to the Artist Gallery has no picture (Dropbox's API makes none for videos), so the
// server grabs a frame about a second in with ffmpeg (ffmpeg-static) — ffmpeg asks Dropbox only for the bytes it needs (byte ranges),
// never the whole film — and keeps it in Cloudinary (team_n_portfolio/dropbox), saved as PortfolioItem.portfolioThumbUrl. Every tile
// of the gallery and the portfolios then shows the video's own picture (utils/artistPortfolio.js pictureOf).
//
// When: right after a video is added (in the background — adding never waits), and again whenever a video still without one is opened
// (getItemMedia), so one that failed (Dropbox busy, the server restarted mid-way) heals itself. One at a time; the same video is not
// tried again within [RETRY_AFTER_MS] of a failure. VIDEO_THUMBS=off turns it off; FFMPEG_PATH points at another ffmpeg.
// scripts/makeVideoThumbs.mjs does the ones added before this existed. Tests put their own frame grabber / uploader in place.
import { spawn } from 'node:child_process';
import PortfolioItem from '../models/PortfolioItem.js';
import { directLinkFor } from './mediaDirect.js';

export const FRAME_TIMEOUT_MS = 90_000;
export const MAX_FRAME_BYTES = 8 * 1024 * 1024;
export const RETRY_AFTER_MS = 60 * 60 * 1000;
export const THUMB_FOLDER = 'team_n_portfolio/dropbox';

let grabber = null;
let uploader = null;
/** Tests: (sources: string[]) → a JPEG Buffer (or throw). */
export const _setFrameGrabber = (fn) => {
  grabber = fn ?? null;
};
/** Tests: (jpeg: Buffer, name: string) → the kept address. */
export const _setThumbUploader = (fn) => {
  uploader = fn ?? null;
};

export const videoThumbsOn = () => String(process.env.VIDEO_THUMBS ?? '').toLowerCase() !== 'off';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));

/** Only Dropbox's own https addresses are ever handed to ffmpeg (it would also open local files and other protocols). */
export const isDropboxSource = (url) => {
  try {
    const u = new URL(String(url ?? ''));
    const host = u.hostname.toLowerCase();
    return u.protocol === 'https:' && (host === 'dropbox.com' || host.endsWith('.dropbox.com') || host.endsWith('.dropboxusercontent.com'));
  } catch {
    return false;
  }
};

/** ffmpeg's arguments: one frame [at] seconds into [url], at most 720 px wide, as a JPEG on stdout. */
export const frameArgs = (url, at = 1) => [
  '-hide_banner',
  '-loglevel',
  'error',
  '-nostdin',
  '-protocol_whitelist',
  'http,https,tls,tcp',
  '-ss',
  String(at),
  '-i',
  url,
  '-frames:v',
  '1',
  '-vf',
  "scale='min(720,iw)':-2",
  '-q:v',
  '4',
  '-f',
  'image2',
  '-c:v',
  'mjpeg',
  'pipe:1',
];

const ffmpegBin = async () => {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  const bin = (await import('ffmpeg-static')).default;
  if (!bin) throw new Error('No ffmpeg for this platform.');
  return bin;
};

/** Run ffmpeg → what it wrote (stopped after [timeoutMs], or when it writes more than a picture's worth). */
export const runFfmpeg = (bin, args, { timeoutMs = FRAME_TIMEOUT_MS } = {}) =>
  new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    let size = 0;
    let err = '';
    let done = false;
    const finish = (fn, v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      fn(v);
    };
    const timer = setTimeout(() => {
      p.kill('SIGKILL');
      finish(reject, new Error('ffmpeg took too long'));
    }, timeoutMs);
    p.stdout.on('data', (c) => {
      size += c.length;
      if (size > MAX_FRAME_BYTES) {
        p.kill('SIGKILL');
        finish(reject, new Error('ffmpeg wrote more than one picture'));
      } else chunks.push(c);
    });
    p.stderr.on('data', (c) => {
      if (err.length < 4000) err += c;
    });
    p.on('error', (e) => finish(reject, e));
    p.on('close', (code) => {
      const out = Buffer.concat(chunks);
      if (code === 0) finish(resolve, out);
      else finish(reject, new Error(err.trim().split('\n').pop() || `ffmpeg stopped (${code})`));
    });
  });

/** A frame of the first source that gives one: a second in, else the very first (a clip shorter than a second gives nothing at 1 s). */
export const grabFrame = async (sources, { run = runFfmpeg, bin = null } = {}) => {
  const exe = bin ?? (await ffmpegBin());
  let last = new Error('No address to read the video from.');
  for (const url of sources) {
    for (const at of [1, 0]) {
      try {
        const jpg = await run(exe, frameArgs(url, at));
        if (jpg.length) return jpg;
        last = new Error('The video gave no picture.');
      } catch (e) {
        last = e;
        break; // this address will not read: try the next one
      }
    }
  }
  throw last;
};

const keep = async (jpg, name) => {
  if (uploader) return uploader(jpg, name);
  const c = (await import('../config/cloudinary.js')).cloudinary;
  const r = await c.uploader.upload(`data:image/jpeg;base64,${jpg.toString('base64')}`, { folder: THUMB_FOLDER, public_id: name, overwrite: true, resource_type: 'image' });
  return String(r?.secure_url ?? '');
};

/** Where ffmpeg reads [it] from, best first: the 4-hour direct link (a file in the company's own Dropbox), then the shared link. */
export const sourcesOf = async (it) => {
  const direct = await directLinkFor(it.link, null, it.fileName).catch(() => null);
  return [...new Set([direct?.url, it.fileUrl].filter(isDropboxSource))];
};

/** Make and save [it]'s picture → its address ('' = not a video, or it already has one). Throws when it cannot be made. */
export const makeVideoThumb = async (it) => {
  if (it?.mediaType !== 'video' || it.portfolioThumbUrl) return '';
  const sources = await sourcesOf(it);
  const jpg = grabber ? await grabber(sources) : await grabFrame(sources);
  if (!jpg?.length) throw new Error('The video gave no picture.');
  // a new version has its own picture: an older version's job finishing late never writes over it, nor is saved on it (2026-12-17)
  const v = Number(it.version) > 1 ? `_v${Number(it.version)}` : '';
  const url = await keep(jpg, `dbx_${idOf(it)}${v}`);
  if (url) await PortfolioItem.updateOne({ _id: it._id, ...(it.fileUrl ? { fileUrl: it.fileUrl } : {}), portfolioThumbUrl: { $in: ['', null] } }, { $set: { portfolioThumbUrl: url } });
  return url;
};

let chain = Promise.resolve();
const waiting = new Set();
const failedAt = new Map();

/** Make the pictures of [items]' videos that have none, one at a time, in the background. → when the line is done (tests wait on it). */
export const queueVideoThumbs = (items, { now = Date.now() } = {}) => {
  if (!videoThumbsOn()) return chain;
  for (const it of items ?? []) {
    const id = idOf(it);
    if (it?.mediaType !== 'video' || it.portfolioThumbUrl || !id || waiting.has(id)) continue;
    if (now - (failedAt.get(id) ?? -Infinity) < RETRY_AFTER_MS) continue;
    waiting.add(id);
    chain = chain
      .then(() => makeVideoThumb(it))
      .then(() => failedAt.delete(id))
      .catch((err) => {
        failedAt.set(id, Date.now());
        if (failedAt.size > 500) failedAt.delete(failedAt.keys().next().value);
        console.warn('[artist-gallery] video picture not made:', err?.message ?? err);
      })
      .finally(() => waiting.delete(id));
  }
  return chain;
};

/** Tests: forget the failures and wait for the line. */
export const _resetVideoThumbs = async () => {
  await chain;
  failedAt.clear();
  waiting.clear();
};
