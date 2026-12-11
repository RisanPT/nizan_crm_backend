// WHO a post is credited to — the artists whose portfolio shows it (pure — tests/postCredit.test.js). A Team N post on Instagram is the
// finished, approved work; this decides whose it is, in this order:
//   1. linked to a WORK (the post's gallery asset or shoot covers a booking): that work's artists — every artist on the booking or one
//      of its packages, never the driver (utils/workReview.js teamOfBooking);
//   2. TAGGED in the caption: each @handle that is an artist's Employee.instagram;
//   3. PICKED by Marketing (creditSource 'manual'): always wins, and the automatic credit never changes it again until Marketing puts
//      the post back to automatic.
import { teamOfBooking, eventDayOf } from './workReview.js';
import { handlesInCaption } from './instagramHandle.js';
import { workTags } from './workTags.js';
import { MAX_CREDITED, creditIds, creditsFromTeam } from './workParts.js';

export { MAX_CREDITED };
export const CREDIT_SOURCES = ['', 'work', 'caption', 'manual'];

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const dayOf = (d) => {
  const t = d ? new Date(d) : null;
  return t && !Number.isNaN(t.getTime()) ? new Date(t.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10) : '';
};
const servicesOf = (booking) => [booking?.service, ...(booking?.bookingItems ?? []).map((i) => i?.service)].map((s) => String(s ?? '').trim()).filter(Boolean);

/** Instagram's media_type → the post's mediaType ('' when Instagram did not say). */
export const mediaTypeOf = (m) => ({ IMAGE: 'image', VIDEO: 'video', CAROUSEL_ALBUM: 'carousel' })[String(m?.media_type ?? '').toUpperCase()] ?? '';

/** The picture Instagram gives for a post: a video's cover, else the image itself ('' = none, or not an https link). */
export const pictureOf = (m) => {
  const video = String(m?.media_type ?? '').toUpperCase() === 'VIDEO';
  const url = String(m?.thumbnail_url || (video ? '' : m?.media_url) || '').trim();
  return /^https:\/\/\S+$/.test(url) ? url : '';
};

/**
 * The work (booking id) behind a post: its gallery asset's booking, else that asset's shoot's, else the post's own shoot's. '' = none.
 * [assets] = Map(asset id → { bookingId, shootId }); [shoots] = Map(shoot id → booking id).
 */
export const workIdOfPost = (post, { assets = new Map(), shoots = new Map() } = {}) => {
  const a = post?.assetId ? assets.get(idOf(post.assetId)) : null;
  if (a?.bookingId) return idOf(a.bookingId);
  if (a?.shootId && shoots.get(idOf(a.shootId))) return shoots.get(idOf(a.shootId));
  return post?.shootId ? shoots.get(idOf(post.shootId)) ?? '' : '';
};

/** The tags of a credited post: its work's (looks, district, the work's month) or, with no work, its own words, month and brand. */
const tagsOf = (post, work) =>
  work
    ? workTags({ services: servicesOf(work), district: work.district, day: eventDayOf(work) || dayOf(post.publishedDate ?? post.scheduledDate), brand: post.brand })
    : workTags({ services: [post.title, ...(post.hashtags ?? [])], day: dayOf(post.publishedDate ?? post.scheduledDate), brand: post.brand });

/** Who did which part, for [ids] (in order): the work team's guessed parts (utils/workParts.js); anyone not on it, her one skill or ''. */
const partsFor = (ids, members, skillsById) => {
  const guessed = creditsFromTeam(members, skillsById);
  return ids.flatMap((id) => {
    const mine = guessed.filter((c) => c.employeeId === id);
    const skills = skillsById.get(id) ?? [];
    return mine.length ? mine : [{ employeeId: id, part: skills.length === 1 ? skills[0] : '' }];
  });
};

/**
 * The automatic credit of [post] → { bookingId, artistIds, credits, creditSource, workTags }, or null for a post Marketing credited by
 * hand (never changed here). [work] = the booking behind it (WORK_BOOKING_FIELDS), or null; [artistsByHandle] = Map(handle → employee
 * id); [skillsById] = Map(employee id → skills), for the part each one did.
 */
export const creditOf = (post, { work = null, artistsByHandle = new Map(), skillsById = new Map() } = {}) => {
  if (post?.creditSource === 'manual') return null;
  const bookingId = work ? idOf(work) : null;
  const members = work ? teamOfBooking(work) : [];
  const team = [...new Set(members.map((m) => m.id).filter(Boolean))].slice(0, MAX_CREDITED);
  if (team.length) return { bookingId, artistIds: team, credits: partsFor(team, members, skillsById), creditSource: 'work', workTags: tagsOf(post, work) };
  const tagged = [...new Set(handlesInCaption(post?.caption).map((h) => artistsByHandle.get(h)).filter(Boolean).map(String))].slice(0, MAX_CREDITED);
  if (tagged.length) return { bookingId, artistIds: tagged, credits: partsFor(tagged, [], skillsById), creditSource: 'caption', workTags: tagsOf(post, work) };
  return { bookingId, artistIds: [], credits: [], creditSource: '', workTags: [] };
};

/**
 * Marketing's (or the Creative Director's) own credit: the work picked (its artists, unless the artists were picked too) and/or the
 * artists picked — or who did which part ([credits] = [{ employeeId, part }], already checked), which then decides the artists.
 */
export const manualCredit = (post, { work = null, artistIds = null, credits = null, skillsById = new Map() } = {}) => {
  const members = work ? teamOfBooking(work) : [];
  const team = [...new Set(members.map((m) => m.id).filter(Boolean))];
  const picked = Array.isArray(credits) ? creditIds(credits) : Array.isArray(artistIds) ? [...new Set(artistIds.map(idOf).filter(Boolean))] : null;
  const ids = (picked ?? team).slice(0, MAX_CREDITED);
  const parts = Array.isArray(credits) ? credits.filter((c) => ids.includes(c.employeeId)) : partsFor(ids, members, skillsById);
  return { bookingId: work ? idOf(work) : null, artistIds: ids, credits: parts, creditSource: 'manual', workTags: tagsOf(post, work) };
};

/** Does [next] change what [post] holds now? (Saves a write for every post a sync touches that is already right.) */
export const creditChanged = (post, next) => {
  if (!next) return false;
  const same = (a, b) => JSON.stringify((a ?? []).map(String)) === JSON.stringify((b ?? []).map(String));
  const parts = (list) => (list ?? []).map((c) => `${idOf(c.employeeId)}|${c.part ?? ''}`);
  return (
    idOf(post?.bookingId) !== idOf(next.bookingId) ||
    (post?.creditSource ?? '') !== next.creditSource ||
    !same(post?.artistIds, next.artistIds) ||
    !same(post?.workTags, next.workTags) ||
    (Array.isArray(next.credits) && !same(parts(post?.credits), parts(next.credits)))
  );
};
