import mongoose from 'mongoose';
import ArtistStory from '../models/ArtistStory.js';
import StoryHighlight from '../models/StoryHighlight.js';
import Employee from '../models/Employee.js';
import ArtistPhoto from '../models/ArtistPhoto.js';
import { EXPIRED_KEEP_MS, STORY_LIBRARY_PAGE, UPLOAD_KEEP_MS, isOwnProfilePhoto, istMonthRange, ringsOf } from '../utils/storyRules.js';
import { deleteDropboxFile, makePoster } from './storyMedia.js';
import { deleteKeptPhoto } from './profilePhotos.js';

// THE ARTISTS' STORIES (utils/storyRules.js): the rings at the top of the Artist Gallery and the Portfolio, one artist's stories and
// Highlights, the Creative Director's Stories tab (every story, kept for good), video stories' pictures, and the clean-up in Dropbox (no timer: run when the stories are read, at most once an
// hour). A story's file opens at an address made for its viewer: [link] (services/storyMedia.js storyLinker) — (story, part) → address.

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const oid = (v) => new mongoose.Types.ObjectId(idOf(v));

/** Only her own photos / videos are stories. A work story from before (one was made by itself from an approved gallery work until
 *  2026-12-11) never shows again; the clean-up deletes it once its 24 hours are over. */
const OWN = { source: { $ne: 'work' } };

const VIEW_FIELDS = 'employeeId status mediaType path posterPath caption postedAt expiresAt viewCount';

/** Her own story's file and picture addresses: a photo is its own picture; a video's picture comes once it is made. */
const ownMedia = (s, link) => {
  if (!link || !s.path) return { url: '', poster: '' };
  const url = link(s, 'file');
  return { url, poster: s.mediaType === 'photo' ? url : s.posterPath ? link(s, 'poster') : '' };
};

/** A story as a viewer gets it. [me]: the viewer's user id; [mine]: hers. [link]: the viewer's addresses for the files (none → none). */
export const storyView = (s, { me = '', mine = false, now = new Date(), link = null } = {}) => {
  const media = ownMedia(s, link);
  return {
    id: idOf(s),
    kind: 'own',
    mediaType: s.mediaType,
    caption: s.caption ?? '',
    at: s.postedAt,
    expiresAt: s.expiresAt,
    live: s.status === 'active' && !!s.expiresAt && new Date(s.expiresAt) > now,
    url: media.url,
    poster: media.poster,
    seen: mine || (s.views ?? []).some((v) => idOf(v.userId) === idOf(me)),
    mine,
    ...(mine ? { views: s.viewCount ?? 0 } : {}),
  };
};

/** Only a viewer's own view of each story is read (a story may have hundreds). */
const withMyView = (q, me) => q.select(`${VIEW_FIELDS}`).select(me && mongoose.isValidObjectId(me) ? { views: { $elemMatch: { userId: oid(me) } } } : {});

const peopleOf = async (ids) => {
  const list = await Employee.find({ _id: { $in: [...new Set(ids.map(idOf))].filter((id) => mongoose.isValidObjectId(id)).map(oid) } })
    .select('name profileImage')
    .lean();
  return new Map(list.map((e) => [idOf(e), e]));
};

/** The rings: every artist with a story now (hers first, then the newest) → [{ employeeId, name, photo, mine, seen, latestAt, stories }]. */
export const storyRings = async ({ me = '', myEmployeeId = '', now = new Date(), link = null } = {}) => {
  const live = await withMyView(ArtistStory.find({ status: 'active', expiresAt: { $gt: now }, ...OWN }).sort({ postedAt: -1 }).limit(1500), me).lean();
  const rings = ringsOf(
    live.map((story) => ({ employeeId: idOf(story.employeeId), at: story.postedAt, story })),
    { me: idOf(myEmployeeId) },
  );
  const people = await peopleOf(rings.map((r) => r.employeeId));
  return rings
    .filter((r) => people.has(r.employeeId))
    .map((r) => {
      const mine = !!myEmployeeId && r.employeeId === idOf(myEmployeeId);
      const stories = r.stories.map((x) => storyView(x.story, { me, mine, now, link }));
      const p = people.get(r.employeeId);
      return { employeeId: r.employeeId, name: p?.name ?? '', photo: p?.profileImage ?? '', mine, seen: stories.every((s) => s.seen), latestAt: r.latestAt, stories };
    });
};

/** One artist's live stories and her Highlights (her Portfolio) → { employeeId, name, photo, stories, highlights }. */
export const artistStories = async ({ employeeId, me = '', mine = false, now = new Date(), link = null }) => {
  const [emp, live, highlights] = await Promise.all([
    Employee.findById(employeeId).select('name profileImage').lean(),
    withMyView(ArtistStory.find({ employeeId: oid(employeeId), status: 'active', expiresAt: { $gt: now }, ...OWN }).sort({ postedAt: 1 }).limit(60), me).lean(),
    StoryHighlight.find({ employeeId: oid(employeeId) }).sort({ updatedAt: -1 }).lean(),
  ]);
  if (!emp) return null;
  return {
    employeeId: idOf(employeeId),
    name: emp.name ?? '',
    photo: emp.profileImage ?? '',
    photoMine: isOwnProfilePhoto(emp.profileImage),
    stories: live.map((story) => storyView(story, { me, mine, now, link })),
    highlights: await highlightCards(highlights, { link }),
  };
};

/** Highlights as their circles: the title, the cover's picture, how many stories still show. */
export const highlightCards = async (highlights, { link = null } = {}) => {
  const ids = highlights.flatMap((h) => h.storyIds ?? []);
  if (!ids.length) return highlights.map((h) => ({ id: idOf(h), title: h.title, cover: '', count: 0 }));
  const stories = await ArtistStory.find({ _id: { $in: ids }, status: 'active', ...OWN }).select(VIEW_FIELDS).lean();
  const shown = new Map(stories.map((s) => [idOf(s), s]));
  return highlights.map((h) => {
    const list = (h.storyIds ?? []).map(idOf).filter((id) => shown.has(id));
    const coverId = list.includes(idOf(h.coverStoryId)) ? idOf(h.coverStoryId) : list[list.length - 1];
    const c = coverId ? shown.get(coverId) : null;
    return { id: idOf(h), title: h.title, cover: c ? storyView(c, { link }).poster : '', count: list.length };
  });
};

/** A Highlight's stories, in its order (the ones taken down are skipped). */
export const highlightStories = async (h, { me = '', mine = false, now = new Date(), link = null } = {}) => {
  const ids = (h.storyIds ?? []).map(idOf);
  const stories = await withMyView(ArtistStory.find({ _id: { $in: ids.map(oid) }, status: 'active', ...OWN }), me).lean();
  const shown = new Map(stories.map((s) => [idOf(s), s]));
  return ids.filter((id) => shown.has(id)).map((id) => storyView(shown.get(id), { me, mine, now, link }));
};

/** Her stories she can put in a Highlight (every one is kept now: the newest 100) → newest first. */
export const storyArchive = async ({ employeeId, now = new Date(), link = null }) => {
  const stories = await ArtistStory.find({ employeeId: oid(employeeId), status: 'active', fileGone: { $ne: true }, ...OWN })
    .select(VIEW_FIELDS)
    .sort({ postedAt: -1, _id: -1 })
    .limit(100)
    .lean();
  return stories.map((story) => storyView(story, { mine: true, now, link }));
};

// ── the Creative Director's Stories tab ─────────────────────────────────────

/** What the Stories tab lists: every story an artist posted (up or past its 24 hours), its file still kept — never one taken down. */
const KEPT = { status: 'active', source: 'own', fileGone: { $ne: true }, path: { $ne: '' } };

/**
 * The Stories tab (the Creative Director / admin): every story, newest first, [STORY_LIBRARY_PAGE] a page, with who posted it, its
 * views, whether it is in her Highlights and where its file is in Dropbox; and the artists / months to filter by.
 * [q]: utils/storyRules.js cleanLibraryQuery. Opening one counts no view (seen).
 */
export const storyLibrary = async ({ q, now = new Date(), link = null }) => {
  const where = { ...KEPT };
  if (q.artist) where.employeeId = oid(q.artist);
  if (q.type) where.mediaType = q.type;
  if (q.month) {
    const { from, to } = istMonthRange(q.month);
    where.postedAt = { $gte: from, $lt: to };
  }
  const [total, list, byArtist, byMonth] = await Promise.all([
    ArtistStory.countDocuments(where),
    ArtistStory.find(where)
      .select(`${VIEW_FIELDS} fileName posterTries`)
      .sort({ postedAt: -1, _id: -1 })
      .skip((q.page - 1) * STORY_LIBRARY_PAGE)
      .limit(STORY_LIBRARY_PAGE)
      .lean(),
    ArtistStory.aggregate([{ $match: KEPT }, { $group: { _id: '$employeeId', n: { $sum: 1 } } }]),
    ArtistStory.aggregate([
      { $match: { ...KEPT, ...(q.artist ? { employeeId: oid(q.artist) } : {}) } },
      { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$postedAt', timezone: 'Asia/Kolkata' } }, n: { $sum: 1 } } },
      { $sort: { _id: -1 } },
    ]),
  ]);
  const people = await peopleOf([...list.map((s) => s.employeeId), ...byArtist.map((a) => a._id)]);
  const kept = list.length
    ? new Set((await StoryHighlight.find({ storyIds: { $in: list.map((s) => s._id) } }).select('storyIds').lean()).flatMap((h) => h.storyIds.map(idOf)))
    : new Set();
  for (const s of list) posterSoon(s); // a video still without its picture gets one
  return {
    stories: list.map((s) => {
      const p = people.get(idOf(s.employeeId));
      return {
        ...storyView(s, { now, link }),
        seen: true,
        employeeId: idOf(s.employeeId),
        name: p?.name ?? '',
        photo: p?.profileImage ?? '',
        views: s.viewCount ?? 0,
        inHighlight: kept.has(idOf(s)),
        dropboxPath: s.path,
      };
    }),
    total,
    page: q.page,
    hasMore: q.page * STORY_LIBRARY_PAGE < total,
    artists: byArtist
      .filter((a) => people.has(idOf(a._id)))
      .map((a) => ({ employeeId: idOf(a._id), name: people.get(idOf(a._id)).name ?? '', count: a.n }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    months: byMonth.filter((m) => m._id).map((m) => ({ value: m._id, count: m.n })),
  };
};

/** Takes [storyIds] out of every Highlight. */
export const pullFromHighlights = (storyIds) =>
  StoryHighlight.updateMany({ storyIds: { $in: storyIds.map(oid) } }, { $pull: { storyIds: { $in: storyIds.map(oid) } } });

// ── a video story's picture ─────────────────────────────────────────────────

const MAX_POSTER_TRIES = 3;
const posters = new Set(); // stories whose picture is being made now

/** Makes the picture of a video story (a frame of it, saved next to it in Dropbox) in the background — tried again on a later read. */
export const posterSoon = (s) => {
  const id = idOf(s);
  if (s.mediaType !== 'video' || !s.path || s.posterPath || (s.posterTries ?? 0) >= MAX_POSTER_TRIES || posters.has(id)) return null;
  posters.add(id);
  return (async () => {
    try {
      await ArtistStory.updateOne({ _id: s._id }, { $inc: { posterTries: 1 } });
      const posterPath = await makePoster(s.path);
      const done = await ArtistStory.updateOne({ _id: s._id, status: 'active', fileGone: { $ne: true } }, { $set: { posterPath } });
      if (!done.modifiedCount) await deleteDropboxFile(posterPath); // taken down / deleted meanwhile
    } catch (err) {
      console.warn('[stories] video picture not made:', err?.message ?? err);
    } finally {
      posters.delete(id);
    }
  })();
};

/** The live video stories still without a picture get one (a few a read). */
const postersMissing = async (now) => {
  const list = await ArtistStory.find({
    status: 'active', source: 'own', mediaType: 'video', posterPath: '', path: { $ne: '' }, posterTries: { $lt: MAX_POSTER_TRIES }, expiresAt: { $gt: now },
  }).select('mediaType path posterPath posterTries').limit(5).lean();
  for (const s of list) posterSoon(s);
};

// ── the clean-up ────────────────────────────────────────────────────────────

const SWEEP_EVERY_MS = 60 * 60 * 1000;
let lastSweep = 0;
let sweeping = null;

/** Her story's files out of Dropbox (the file and a video's picture) → true when both are gone. */
export const deleteStoryFiles = async (s) => {
  const [a, b] = await Promise.all([deleteDropboxFile(s.path), deleteDropboxFile(s.posterPath)]);
  return a && b;
};

/**
 * Removes what is no longer needed: stories never sent (a day — nothing reached Dropbox), the old automatic work stories 2 days past
 * their 24 hours (no file of their own), the files of stories taken down / deleted, and the profile photos an artist replaced or took
 * off. A story she posted is NEVER removed by itself: it stays in the Creative Director's Stories tab for good. At most [limit] of each a run.
 */
export const sweepStories = async (now = new Date(), { limit = 50 } = {}) => {
  const done = { uploads: 0, expired: 0, removedFiles: 0, photos: 0 };

  const stale = await ArtistStory.find({ status: 'uploading', createdAt: { $lt: new Date(now.getTime() - UPLOAD_KEEP_MS) } }).select('_id').limit(limit).lean();
  if (stale.length) done.uploads = (await ArtistStory.deleteMany({ _id: { $in: stale.map((s) => s._id) }, status: 'uploading' })).deletedCount;

  const oldWork = await ArtistStory.find({ source: 'work', expiresAt: { $lt: new Date(now.getTime() - EXPIRED_KEEP_MS) } }).select('_id').limit(limit).lean();
  if (oldWork.length) {
    await pullFromHighlights(oldWork.map((s) => s._id));
    done.expired = (await ArtistStory.deleteMany({ _id: { $in: oldWork.map((s) => s._id) }, source: 'work' })).deletedCount;
  }

  const takenDown = await ArtistStory.find({ status: 'removed', source: 'own', fileGone: { $ne: true } }).limit(limit).lean(); // and deleted from the tab
  for (const s of takenDown) {
    if (await deleteStoryFiles(s)) {
      await ArtistStory.updateOne({ _id: s._id }, { $set: { fileGone: true } });
      done.removedFiles += 1;
    }
  }

  const oldPhotos = await ArtistPhoto.find({ current: false }).limit(limit).lean();
  for (const p of oldPhotos) {
    if (await deleteKeptPhoto(p)) {
      await ArtistPhoto.deleteOne({ _id: p._id, current: false });
      done.photos += 1;
    }
  }

  await postersMissing(now);
  return done;
};

/** Runs the clean-up in the background, at most once an hour (when the stories are read). */
export const sweepStoriesSoon = (now = Date.now()) => {
  if (sweeping || now - lastSweep < SWEEP_EVERY_MS) return;
  lastSweep = now;
  sweeping = sweepStories(new Date(now))
    .then((r) => {
      if (r.uploads || r.expired || r.removedFiles || r.photos) console.log('[stories] cleaned:', JSON.stringify(r));
    })
    .catch((err) => console.warn('[stories] clean-up failed:', err?.message ?? err))
    .finally(() => {
      sweeping = null;
    });
};
export const _resetStorySweep = () => {
  lastSweep = 0;
};
