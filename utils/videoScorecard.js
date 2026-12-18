// Each artist's videos to the Creative Director (the user, 2026-12-10): how often one is approved the FIRST TIME, how many versions it
// takes, and how many days after the work she hands it in. Every artist credited on a video gets it (as with the client's reviews of a
// work). Only the videos artists sent (submittedBy) count — not the ones the Creative Director added herself. It feeds Marketing's
// Artist Quality tab and the HR 5-Pillar hint; it scores nothing by itself. Pure — tests/videoScorecard.test.js.
import { istDayKey } from './istDate.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const round1 = (x) => Math.round(x * 10) / 10;
const avg = (xs) => (xs.length ? round1(xs.reduce((t, x) => t + x, 0) / xs.length) : null);

// what a video can be in, once an artist sent it (removed = withdrawn by her / taken out: not counted)
export const SCORED_STATES = ['published', 'submitted', 'returned', 'rejected'];

/**
 * The earlier files an ARTIST sent (newest first). A file the Creative Director added herself, later sent back for an artist to redo,
 * is not hers: not a version she needed, its send-back not hers, its day not her hand-in (2026-12-17).
 */
export const artistVersions = (it) => (it?.versions ?? []).filter((v) => v?.byArtist !== false);

/** How many versions of hers it took (the history keeps only the last few files: counted from `version`, less the CD's own files). */
export const herVersions = (it) => Math.max(1, (it?.version ?? 1) - ((it?.versions ?? []).length - artistVersions(it).length));

/** When she first sent it: her first file's day (the history keeps each earlier file with its day, newest first), else the one now. */
export const firstSentAt = (it) => {
  const vs = artistVersions(it);
  return (vs.length ? vs[vs.length - 1]?.at : null) ?? it?.submittedAt ?? null;
};

/** Was a file of hers ever sent back (now, or before one of her new versions)? */
export const everSentBack = (it) => !!it?.sentBack || artistVersions(it).some((v) => !!v?.sentBack);

/** Whole days from [fromDay] to [toDay] (YYYY-MM-DD). */
export const daysBetween = (fromDay, toDay) => Math.round((Date.parse(`${toDay}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / 86400000);

/** One video's facts: decided yet, approved, approved the first time, its versions, the days to hand it in. */
export const videoFacts = (it) => {
  const approved = it?.status === 'published' && !!it?.approvedAt;
  const sentBack = everSentBack(it);
  const sent = firstSentAt(it);
  const workDay = String(it?.workDay ?? '');
  return {
    approved,
    sentBack,
    // the Creative Director has said something: approved, sent back, or rejected for training
    decided: approved || sentBack || it?.status === 'rejected',
    firstTime: approved && !sentBack && herVersions(it) === 1,
    versions: herVersions(it),
    handInDays: /^\d{4}-\d{2}-\d{2}$/.test(workDay) && sent ? Math.max(0, daysBetween(workDay, istDayKey(sent))) : null,
    waiting: it?.status === 'submitted',
    withArtist: it?.status === 'returned',
  };
};

/** An empty card: nothing sent. */
export const EMPTY_CARD = { sent: 0, decided: 0, approved: 0, firstTime: 0, firstTimePct: null, avgVersions: null, avgHandInDays: null, slowest: null, waiting: 0, withArtist: 0 };

/** The card of [items] (one artist's videos). */
export const scorecardOf = (items) => {
  const facts = (items ?? []).map(videoFacts);
  const decided = facts.filter((f) => f.decided);
  const approved = facts.filter((f) => f.approved);
  const firstTime = facts.filter((f) => f.firstTime).length;
  const days = facts.map((f) => f.handInDays).filter((d) => d != null);
  return {
    sent: facts.length,
    decided: decided.length,
    approved: approved.length,
    firstTime,
    firstTimePct: decided.length ? Math.round((firstTime / decided.length) * 100) : null,
    avgVersions: avg(approved.map((f) => f.versions)),
    avgHandInDays: avg(days),
    slowest: days.length ? Math.max(...days) : null,
    waiting: facts.filter((f) => f.waiting).length,
    withArtist: facts.filter((f) => f.withArtist).length,
  };
};

/** [items] → Map(employee id → card): each video counts for every artist credited on it. [only] = just these ids. */
export const scorecardsByArtist = (items, { only = null } = {}) => {
  const wanted = only ? new Set(only.map(idOf)) : null;
  const mine = new Map();
  for (const it of items ?? []) {
    for (const id of new Set((it.artistIds ?? []).map(idOf).filter(Boolean))) {
      if (wanted && !wanted.has(id)) continue;
      mine.set(id, [...(mine.get(id) ?? []), it]);
    }
  }
  return new Map([...mine].map(([id, list]) => [id, scorecardOf(list)]));
};

/** The ones needing a look first: the lowest first-time share (of those decided), then the slowest hand-in, then the most sent. */
export const needsLookFirst = (a, b) =>
  (a.firstTimePct ?? 101) - (b.firstTimePct ?? 101) || (b.avgHandInDays ?? -1) - (a.avgHandInDays ?? -1) || b.sent - a.sent || String(a.name ?? '').localeCompare(String(b.name ?? ''));
