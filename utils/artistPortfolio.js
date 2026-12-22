// The artists' portfolio — the rules (pure; tests/artistPortfolio.test.js). Routes: /api/artist-portfolio (controllers/artistPortfolioController.js).
//   - HER WORKS: every booking she was an artist on (the booking or one of its packages — never as its driver), whose day has come, that
//     was not cancelled, rejected, lost or postponed.
//   - the FINISHED work is the Team N posts credited to her (utils/postCredit.js); the RAW files are the work's Dropbox folder.
//   - OTHER ARTISTS: colleagues' published, credited posts — the picture, the look, the artists and the likes. NEVER the client (her name,
//     the booking number, the booking itself), the caption or the title (either can name the client), nor the client's review.
import { isWork, eventDaysOf } from './crmCare.js';
import { isWorkArtist } from './portfolioAccess.js';
import { footageState } from './workFootage.js';
import { addDays } from './istDate.js';
import { LOOK_NAMES } from './workTags.js';
import { PARTS, PART_LABELS, effectiveCredits, partsOf } from './workParts.js';
import { isAllowedMediaHost } from './mediaProxy.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const lc = (v) => String(v ?? '').trim().toLowerCase();

export const OTHERS_PAGE_SIZE = 24;
export const PHOTOS_DUE_DAYS = 3;

/** 'YYYY-MM' → { from, to } (IST days), or null when it is not a month. */
export const monthDays = (month) => {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(month ?? ''));
  if (!m) return null;
  const last = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
};

/** Is [booking] a work for the portfolio at all? (Not cancelled / rejected / lost / a draft — nor postponed.) */
export const isPortfolioWork = (booking) => isWork(booking) && lc(booking?.status) !== 'postponed';

/** The days of [booking] that are [employeeId]'s portfolio work, up to [today] (and inside [from]..[to] when given). */
export const myWorkDays = (booking, employeeId, { today, from = '', to = '' } = {}) => {
  if (!isPortfolioWork(booking) || !isWorkArtist(booking, employeeId)) return [];
  return eventDaysOf(booking).filter((d) => d <= today && (!from || d >= from) && (!to || d <= to));
};

/** Photos owed for a work day: the day has passed (from the day after, for PHOTOS_DUE_DAYS days) and nothing is in its Dropbox yet. */
export const photosDue = ({ day, today, rec }) => !!day && day < today && addDays(day, PHOTOS_DUE_DAYS) >= today && footageState(rec) === 'waiting';

/** The client's review as an ARTIST sees it (workReview.js reviewView) — without the team's internal flags. */
export const artistSafeReview = (view) => {
  if (!view) return null;
  // …and the bride's marketing-consent tick: Marketing's to act on, not the artists' (audit 2026-12-17)
  const { complaint, compliment, followUpRequired, needsAttention, marketingConsent, ...rest } = view;
  return rest;
};

const pictureOf = (p) => p.portfolioThumbUrl || p.thumbUrl || p.igPictureUrl || '';
/** Where a finished work came from: an Instagram post, or a photo / video added from Dropbox (services/portfolioPosts.js). */
export const sourceOf = (p) => (p?.source === 'dropbox' ? 'dropbox' : 'instagram');
export const GALLERY_SOURCES = ['', 'instagram', 'dropbox'];
const figures = (m = {}) => ({ likes: m.likes ?? 0, comments: m.comments ?? 0, reach: m.reach ?? 0, views: m.views ?? 0, saves: m.saves ?? 0 });
const dayOf = (d) => {
  const t = d ? new Date(d) : null;
  return t && !Number.isNaN(t.getTime()) ? new Date(t.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10) : '';
};

/**
 * One of HER posts (her own portfolio: she may see everything about her own work). [me] = her employee id, [skills] = Map(employee id
 * → skills): the part(s) she did on it (myParts; [] = part not set).
 */
export const myPostView = (p, { me = '', skills = new Map() } = {}) => ({
  id: idOf(p),
  title: p.title ?? '',
  contentType: p.contentType ?? '',
  mediaType: p.mediaType ?? '',
  picture: pictureOf(p),
  permalink: p.permalink ?? '',
  publishedDay: dayOf(p.publishedDate ?? p.scheduledDate),
  ...figures(p.metrics),
  tags: p.workTags ?? [],
  creditSource: p.creditSource ?? '',
  bookingId: p.bookingId ? idOf(p.bookingId) : null,
  source: sourceOf(p),
  fileName: p.fileName ?? '',
  // a Dropbox video Marketing posted on Instagram: the post's (public) link — utils/readyToPost.js
  instagram: p.post?.state === 'posted' ? p.post.permalink ?? '' : '',
  workDay: sourceOf(p) === 'dropbox' ? p.workDay || '' : '',
  myParts: me ? partsOf(effectiveCredits(p, skills), me).filter(Boolean) : [],
  // an artist's video: the full look (the day's team) or one part (hers alone) — utils/portfolioSubmission.js
  look: p.look ?? '',
});

/** A COLLEAGUE's post: the work as it went out — never who the client was. [names] = Map(employee id → name). */
/** [photos] = Map(employee id → her profile photo's address): the player's avatar shows the photo of the artist it names. */
export const othersPostView = (p, names = new Map(), { myReviews = [], withWork = false, clients = new Map(), skills = new Map(), photos = new Map() } = {}) => ({
  id: idOf(p),
  contentType: p.contentType ?? '',
  mediaType: p.mediaType ?? '',
  picture: pictureOf(p),
  permalink: p.permalink ?? '',
  publishedDay: dayOf(p.publishedDate ?? p.scheduledDate),
  likes: p.metrics?.likes ?? 0,
  views: p.metrics?.views ?? 0,
  // the look and the place (the month and brand tags are left out: the day says when)
  tags: (p.workTags ?? []).filter((t) => !/^\d{4}-\d{2}$/.test(t) && !['main', 'kerala'].includes(t)),
  artists: (p.artistIds ?? []).map(idOf).filter((id) => names.has(id)).map((id) => ({ id, name: names.get(id) })),
  // their profile photos (id → address), only the ones that have one — the Reels / video player's avatar (it showed initials only)
  photos: Object.fromEntries((p.artistIds ?? []).map(idOf).filter((id) => names.has(id) && photos.get(id)).map((id) => [id, photos.get(id)])),
  // who did which part (utils/workParts.js): "Makeup · Nihala  Hair · Sana"; part '' = on it, part not set
  credits: effectiveCredits(p, skills)
    .filter((c) => names.has(c.employeeId))
    .map((c) => ({ id: c.employeeId, name: names.get(c.employeeId), part: c.part })),
  // the reviews the viewer wrote of this post's artists (her own; nobody else's)
  myReviews,
  source: sourceOf(p),
  // which file of it is showing: the Creative Director's "Send back" says which one she watched (a newer one → 409) — 2026-12-17: it
  // was missing, so a published v2 could never be sent back from the gallery or Reels
  version: sourceOf(p) === 'dropbox' ? p.version ?? 1 : 1,
  // a Dropbox video Marketing posted on Instagram: the post's (public) link — utils/readyToPost.js
  instagram: p.post?.state === 'posted' ? p.post.permalink ?? '' : '',
  // the Artist Gallery's own view only (never an artist's Other Artists): the work it shows ("More from this work"), its bride
  // ([clients] = Map(booking id → name)) and, for a Dropbox work, its own name ("Full film") and day
  ...(withWork
    ? {
        // the file's own name may carry the bride's ("Anjali_bridal_0412.jpg"): the gallery's own view only
        fileName: p.fileName ?? '',
        bookingId: p.bookingId ? idOf(p.bookingId) : '',
        client: p.bookingId ? clients.get(idOf(p.bookingId)) ?? '' : '',
        title: sourceOf(p) === 'dropbox' ? p.title ?? '' : '',
        workDay: sourceOf(p) === 'dropbox' ? p.workDay || '' : '',
      }
    : {}),
});

/**
 * The Other Artists filter as a query on posts (all optional). [me] = the viewer's employee id: her own posts are not "other". [part] =
 * makeup / hair / draping: the works someone did that part of — with [artist], the ones SHE did that part of (her hair portfolio).
 */
export const othersFilter = ({ me, artist = '', look = '', district = '', month = '', work = '', part = '' }, { oid, monthRange }) => {
  const and = [{ status: 'published' }, { 'artistIds.0': { $exists: true } }];
  if (me) and.push({ artistIds: { $ne: oid(me) } });
  if (artist) and.push({ artistIds: oid(artist) });
  if (part && PARTS.includes(part)) and.push(artist ? { credits: { $elemMatch: { employeeId: oid(artist), part } } } : { 'credits.part': part });
  if (work) and.push({ bookingId: oid(work) }); // one work's finished works (both sources)
  for (const t of [look, district].map(lc).filter(Boolean)) and.push({ workTags: t });
  if (month) and.push({ publishedDate: monthRange(month) });
  return { $and: and };
};

/**
 * What the Other Artists filters can offer, from the tags on the published, credited posts ([tagRows] = [{ _id: tag, n }]) and the
 * months they went out in ([monthRows] = [{ _id: 'YYYY-MM', n }]): the looks (in the usual order), the districts (most posts first) and
 * the months (newest first). A month or brand tag is neither. [partRows] = [{ _id: part, n }] → the skills (how many works have that
 * part credited; the parts with works, in order).
 */
export const filterFacets = (tagRows = [], monthRows = [], partRows = []) => {
  const counts = new Map(tagRows.filter((r) => r && typeof r._id === 'string' && r._id).map((r) => [r._id, Number(r.n) || 0]));
  const looks = LOOK_NAMES.filter((l) => counts.has(l)).map((l) => ({ value: l, posts: counts.get(l) }));
  const districts = [...counts.entries()]
    .filter(([t]) => !LOOK_NAMES.includes(t) && !/^\d{4}-\d{2}$/.test(t) && !['main', 'kerala'].includes(t))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([value, posts]) => ({ value, posts }));
  const months = monthRows
    .filter((r) => /^\d{4}-\d{2}$/.test(String(r?._id ?? '')))
    .sort((a, b) => String(b._id).localeCompare(String(a._id)))
    .map((r) => ({ value: String(r._id), posts: Number(r.n) || 0 }));
  const parts = new Map(partRows.filter((r) => PARTS.includes(r?._id)).map((r) => [r._id, Number(r.n) || 0]));
  const skills = PARTS.filter((p) => parts.get(p)).map((value) => ({ value, label: PART_LABELS[value], posts: parts.get(value) }));
  return { looks, districts, months, skills };
};

/**
 * [body] (an answer about to be sent) with every Dropbox work's links blanked — `permalink` and `link` of any object whose source is
 * 'dropbox', however deep — for a viewer who sees the work only inside the app (utils/portfolioAccess.js opensPortfolioOutside). The app
 * plays a work by its id (GET /items/:id/media), never by its link, so nothing stops playing; "Open in Dropbox" goes away by itself.
 * Instagram's links are public and stay. Other values are returned as they are; the input is not changed.
 */
export const withoutDropboxLinks = (body, depth = 0) => {
  if (depth > 12 || body === null || typeof body !== 'object') return body;
  if (Array.isArray(body)) return body.map((x) => withoutDropboxLinks(x, depth + 1));
  if (Object.getPrototypeOf(body) !== Object.prototype) return body; // a Date, an ObjectId, a Buffer…: as it is
  const out = {};
  for (const [k, v] of Object.entries(body)) out[k] = withoutDropboxLinks(v, depth + 1);
  if (out.source === 'dropbox') {
    if ('permalink' in out) out.permalink = '';
    if ('link' in out) out.link = '';
    // a photo whose copy to our own store failed keeps its Dropbox address as its picture: that is the file's own public link too
    if (typeof out.picture === 'string' && isDropboxAddress(out.picture)) out.picture = '';
    // the work day's shared FOLDER link (controllers/workFootageController.js syncWorkFolder): every artist's raw footage AND the
    // Edited/ folder — videos still waiting for the Creative Director. It never expires, so it is never handed to her (2026-12-17)
    if (typeof out.url === 'string' && isDropboxAddress(out.url)) out.url = '';
  }
  return out;
};

const isDropboxAddress = (v) => {
  try {
    return isAllowedMediaHost(new URL(v).hostname);
  } catch {
    return false;
  }
};

