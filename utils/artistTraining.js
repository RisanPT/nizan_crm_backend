// HRMS → Artist Training (the user, 2026-12-08: "separate the training screen of artist training … when a portfolio video is added to the
// rejected category, that artist and assistant and their details show, with the video"). Pure rules: who was on a rejected photo /
// video, whether each of them has had a training since it was rejected, the figures, the courses to suggest and whether the rejections
// dropped after her last finished training. Loading: services/artistTraining.js.
import { ITEM_REJECTION_REASONS, itemReasonsText } from './portfolioRejection.js';
import { addDays } from './istDate.js';
import { dayText } from './myTraining.js';

/** The before / after comparison: as many days before her training as have passed since it, at most this many… */
export const COMPARE_DAYS_MAX = 90;
/** …and not before this many days have passed (too early to tell). */
export const COMPARE_DAYS_MIN = 14;
/** How far back her rejections are read for the before / after, whatever the period shown. */
export const HISTORY_DAYS = 180;
/** At most this many rejected photos / videos in one answer (the newest first; the figures count them all). */
export const LIST_LIMIT = 100;

export const MEDIA_TYPES = ['video', 'image'];
export const ROLE_LABELS = { artist: 'Artist', assistant: 'Assistant' };
export const roleLabelOf = (r) => ROLE_LABELS[r] ?? 'Staff';

export const TRAINING_STATUS_LABELS = { assigned: 'Assigned', in_training: 'In training', submitted: 'Result sent — to approve', approved: 'Finished' };
const FINISHED = 'approved';
const OPEN = ['assigned', 'in_training', 'submitted'];

/** The words a course's title / subject / group carries when it teaches what a rejection reason points at. */
export const REASON_COURSE_WORDS = {
  look_finish: ['makeup', 'make-up', 'make up', 'face', 'base', 'bridal', 'finish', 'skin', 'look'],
  quality: ['photo', 'camera', 'light', 'video', 'shoot'],
  angles: ['angle', 'framing', 'photo', 'camera', 'video', 'shoot'],
  editing: ['edit', 'colour', 'color', 'reel'],
  wrong_file: ['file', 'dropbox', 'upload', 'portfolio'],
  other: [],
};

export const reasonLabel = (k) => ITEM_REJECTION_REASONS.find((r) => r.key === k)?.label ?? k;

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const ms = (d) => (d ? new Date(d).getTime() : NaN);

/** A Date / ISO → its IST day 'YYYY-MM-DD' ('' when none). */
export const dayOf = (d) => {
  const t = ms(d);
  return Number.isFinite(t) ? new Date(t + 5.5 * 3600000).toISOString().slice(0, 10) : '';
};
export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

/** A training as the screen shows it. */
export const trainingView = (t) => ({
  id: idOf(t),
  courseId: idOf(t.courseId),
  courseTitle: t.courseTitle ?? '',
  trainerName: t.trainerName ?? '',
  day: dayOf(t.date),
  time: t.time ?? '',
  status: t.status ?? 'assigned',
  statusLabel: TRAINING_STATUS_LABELS[t.status] ?? t.status ?? '',
  notes: t.notes ?? '',
  createdAt: t.createdAt ?? null,
  approvedAt: t.approvedAt ?? null,
});

/** Of [list]: the running one (the soonest), else the latest finished one; null when none. */
const pickTraining = (list) => {
  const open = list.filter((t) => OPEN.includes(t.status)).sort((a, b) => ms(a.date) - ms(b.date))[0];
  if (open) return open;
  return list.filter((t) => t.status === FINISHED).sort((a, b) => ms(b.approvedAt ?? b.date) - ms(a.approvedAt ?? a.date))[0] ?? null;
};

/**
 * Someone on a rejected work the viewer may not manage (a department head, and an artist of another department on that work): her name
 * and her part on it — not her code, department, phone, photo or joining day (2026-12-17). [limited] tells the screen (no Details, no
 * Assign: the server refuses both for her).
 */
export const nameOnly = (p) => ({ id: p.id, name: p.name ?? '', artistRole: p.artistRole ?? '', roleLabel: roleLabelOf(p.artistRole), limited: true });

/**
 * Her training given for the rejection of [itemId] at [at]: one assigned FROM that photo / video (its portfolioItemId), whenever it was
 * assigned; else, of the trainings ASSIGNED on or after the rejection, the running one (the soonest), else the latest finished one;
 * null when none — a training assigned before the rejection does not count for it.
 * 2026-12-17: the one assigned from it counts whatever its date — editing the reasons moved the rejection's moment past it, and the
 * photo / video showed "no training" again.
 */
export const trainingSince = (trainings, at, itemId = '') => {
  const all = trainings ?? [];
  const linked = itemId ? all.filter((t) => idOf(t.portfolioItemId) === String(itemId)) : [];
  if (linked.length) return pickTraining(linked);
  const t0 = ms(at);
  if (!Number.isFinite(t0)) return null;
  return pickTraining(all.filter((t) => ms(t.createdAt) >= t0));
};

/** 'none' (no training since) | 'open' (one running) | 'done' (finished one). */
export const trainingState = (t) => (!t ? 'none' : t.status === FINISHED ? 'done' : 'open');

/**
 * The courses to suggest for these rejection reasons (the most frequent first): a course whose title / subject / group carries one of
 * the reason's words. → [{ id, title, subject, reason }]
 */
export const suggestCourses = (reasonKeys, courses, max = 3) => {
  const freq = new Map();
  for (const k of reasonKeys ?? []) freq.set(k, (freq.get(k) ?? 0) + 1);
  const order = [...freq.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  const out = [];
  const seen = new Set();
  for (const k of order) {
    const words = REASON_COURSE_WORDS[k] ?? [];
    if (!words.length) continue;
    for (const c of courses ?? []) {
      const id = idOf(c.id ?? c._id);
      if (!id || seen.has(id)) continue;
      const text = `${c.title ?? ''} ${c.subject ?? ''} ${c.group ?? ''}`.toLowerCase();
      if (!words.some((w) => text.includes(w))) continue;
      seen.add(id);
      out.push({ id, title: c.title ?? '', subject: c.subject ?? '', reason: k });
      if (out.length >= max) return out;
    }
  }
  return out;
};

/** Each reason with how many of [items] give it (the most first; reasons nobody gave are left out). */
export const reasonCounts = (items) => {
  const n = new Map();
  for (const it of items ?? []) for (const k of new Set(it.rejection?.reasons ?? [])) n.set(k, (n.get(k) ?? 0) + 1);
  const order = ITEM_REJECTION_REASONS.map((r) => r.key);
  return [...n.entries()]
    .map(([key, count]) => ({ key, label: reasonLabel(key), count }))
    .sort((a, b) => b.count - a.count || order.indexOf(a.key) - order.indexOf(b.key));
};

/**
 * Whether her rejections dropped after her last FINISHED training: the photos / videos rejected in as many days before it as have
 * passed since (14–90), against since. null = no training; { state: 'open', … } = one assigned, not finished;
 * { state: 'too_early', … }; { state: 'done', before, after, verdict: better | same | worse | clean }.
 */
export const afterTraining = ({ rejectionDays = [], trainings = [], today }) => {
  const finished = trainings
    .filter((t) => t.status === FINISHED)
    .map((t) => ({ ...t, since: dayOf(t.approvedAt) || dayOf(t.date) }))
    .filter((t) => t.since && t.since <= today)
    .sort((a, b) => b.since.localeCompare(a.since));
  const last = finished[0];
  if (!last) {
    const open = trainings.filter((t) => OPEN.includes(t.status)).sort((a, b) => dayOf(a.date).localeCompare(dayOf(b.date)))[0];
    return open ? { state: 'open', course: open.courseTitle ?? '', status: open.status, day: dayOf(open.date) } : null;
  }
  const since = last.since;
  const passed = daysBetween(since, today);
  if (passed < COMPARE_DAYS_MIN) return { state: 'too_early', course: last.courseTitle ?? '', since, days: passed };
  const days = Math.min(passed, COMPARE_DAYS_MAX);
  const beforeFrom = addDays(since, -days);
  const afterTo = addDays(since, days - 1);
  const before = rejectionDays.filter((d) => d >= beforeFrom && d < since).length;
  const after = rejectionDays.filter((d) => d >= since && d <= afterTo).length;
  const verdict = before === 0 && after === 0 ? 'clean' : after < before ? 'better' : after > before ? 'worse' : 'same';
  return { state: 'done', course: last.courseTitle ?? '', since, days, before, after, verdict };
};

/**
 * The rejected photos / videos with the people on each and their training since it, plus the figures.
 *   items        — PortfolioItem docs (status 'rejected'), the period's, newest first
 *   peopleBy     — Map(employee id → { id, name, artistRole, … details })
 *   trainingsBy  — Map(employee id → [TrainingAssignment docs])
 *   view         — (item doc) → the gallery's item view (controllers/artistGalleryController.js itemView)
 *   filter       — { type: 'video' | 'image' | '', reason: key | '', person: id | '', untrained: bool }
 * → { items, total, totals, reasons, people }. The figures, the reasons and the people count the whole period (the filters narrow the
 * list only), so the chips keep their numbers while one is picked.
 */
export const artistTrainingList = ({ items, peopleBy, trainingsBy, view, filter = {}, limit = LIST_LIMIT }) => {
  const rows = (items ?? []).map((it) => {
    const at = it.rejection?.at ?? null;
    const people = (it.artistIds ?? []).map(idOf).filter(Boolean).map((id) => {
      const p = peopleBy.get(id) ?? { id, name: '', artistRole: '' };
      const t = trainingSince(trainingsBy.get(id) ?? [], at, idOf(it));
      return { ...p, roleLabel: roleLabelOf(p.artistRole), training: t ? trainingView(t) : null, trainingState: trainingState(t) };
    });
    return { it, at, people, untrained: people.some((p) => p.trainingState === 'none') };
  });

  // per person: her rejections of the period, and where she stands after the latest one
  const byPerson = new Map();
  for (const r of rows) {
    for (const p of r.people) {
      const cur = byPerson.get(p.id);
      if (!cur) byPerson.set(p.id, { id: p.id, name: p.name, artistRole: p.artistRole, roleLabel: p.roleLabel, count: 1, latest: r.at, state: p.trainingState });
      else {
        cur.count += 1;
        if (ms(r.at) > ms(cur.latest)) Object.assign(cur, { latest: r.at, state: p.trainingState });
      }
    }
  }
  const people = [...byPerson.values()].sort((a, b) => b.count - a.count || String(a.name).localeCompare(String(b.name)));

  const { type = '', reason = '', person = '', untrained = false } = filter;
  const shown = rows.filter(
    (r) =>
      (!type || r.it.mediaType === type) &&
      (!reason || (r.it.rejection?.reasons ?? []).includes(reason)) &&
      (!person || r.people.some((p) => p.id === person)) &&
      (!untrained || r.untrained),
  );

  return {
    items: shown.slice(0, limit).map((r) => ({ ...view(r.it), people: r.people, untrained: r.untrained })),
    total: shown.length,
    totals: {
      rejected: rows.length,
      videos: rows.filter((r) => r.it.mediaType === 'video').length,
      photos: rows.filter((r) => r.it.mediaType === 'image').length,
      people: people.length,
      artists: people.filter((p) => p.artistRole === 'artist').length,
      assistants: people.filter((p) => p.artistRole === 'assistant').length,
      untrained: people.filter((p) => p.state === 'none').length,
      trainingOpen: people.filter((p) => p.state === 'open').length,
      trained: people.filter((p) => p.state === 'done').length,
    },
    reasons: reasonCounts(rows.map((r) => r.it)),
    people: people.map(({ id, name, roleLabel, count, state }) => ({ id, name, roleLabel, count, trainingState: state })),
  };
};

// ── HR is told the moment a photo / video is rejected (the user, 2026-12-08: "the notification when the rejected video upload then the
// notification go on the HR") — sent by services/trainingNeedNotify.js. ─────────────────────────────────────────────────────────────

/** The screen HR's notice opens: the rejected one is the newest there. */
export const ARTIST_TRAINING_LINK = '/hr/artist-training';
/** At most this many names in the title; the rest are "and N more". */
const NAMES_MAX = 3;
const NOTE_MAX = 160;

const andJoin = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/**
 * HR's notice that photos / videos of ONE work were just rejected — someone on it needs training → { title, body } (null when none was).
 *   items  — the rejected PortfolioItems ({ mediaType, workDay, publishedDate, rejection: { reasons, note, byName } }), one add or one
 *            mark; the work's day = the item's day, else its date (one put on the whole booking carries the work's date)
 *   work   — { bookingNumber, customerName }
 *   people — the artists / assistants on them ({ name, artistRole }), artists first
 */
export const trainingNeedNotice = ({ items = [], work = null, people = [] } = {}) => {
  const rejected = (items ?? []).filter((i) => i && i.status === 'rejected');
  if (!rejected.length) return null;
  const n = rejected.length;
  const videos = rejected.filter((i) => i.mediaType === 'video').length;
  const what =
    n === 1 ? (videos ? 'A video' : 'A photo') : videos === n ? `${n} videos` : videos ? `${n} photos / videos` : `${n} photos`;
  const names = (people ?? [])
    .filter((p) => String(p?.name ?? '').trim())
    .map((p) => `${String(p.name).trim()}${p.artistRole === 'assistant' ? ' (assistant)' : ''}`);
  const shown = names.length > NAMES_MAX ? [...names.slice(0, NAMES_MAX), `${names.length - NAMES_MAX} more`] : names;
  const title = shown.length ? `Training needed: ${andJoin(shown)}` : `Training needed: ${what.toLowerCase()} rejected`;
  const first = rejected[0];
  const client = String(work?.customerName ?? '').trim();
  const of = [client, work?.bookingNumber ? `#${work.bookingNumber}` : '', dayText(first.workDay || dayOf(first.publishedDate))].filter(Boolean).join(' · ');
  const by = String(first.rejection?.byName ?? '').trim();
  const reasons = itemReasonsText(first.rejection?.reasons);
  const note = String(first.rejection?.note ?? '').trim();
  const clipped = note.length > NOTE_MAX ? `${note.slice(0, NOTE_MAX - 1)}…` : note;
  const body =
    `${what}${of ? ` of ${of}` : ''} ${n === 1 ? 'was' : 'were'} rejected${by ? ` by ${by}` : ''}` +
    `${reasons ? `: ${reasons}` : ''}${clipped ? ` — "${clipped}"` : ''}. Assign a training from Artist Training.`;
  return { title, body };
};
