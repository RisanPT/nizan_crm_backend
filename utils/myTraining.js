// My Training (2026-12-08): what an employee — an artist above all — sees of the trainings set for them (and of the ones they give),
// and the notices sent the moment a training is assigned. Pure: services/myTraining.js loads, services/trainingNotify.js sends.
import { istDayKey } from './istDate.js';
import { youtubeVideoId } from './youtubeLink.js';

/** The screen every training notice opens. */
export const MY_TRAINING_LINK = '/hr/my-training';
export const STEPS = ['assigned', 'in_training', 'submitted', 'approved'];
export const STATUS_LABELS = { assigned: 'Assigned', in_training: 'In training', submitted: 'Submitted', approved: 'Approved' };
/** At most this many of one's trainings are read (newest first) — years of them. */
export const MINE_LIMIT = 200;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** A stored date → its India day ('2026-12-20'), '' for none. */
export const dayOfDate = (d) => {
  if (!d) return '';
  const t = new Date(d);
  return Number.isNaN(t.getTime()) ? '' : istDayKey(t);
};

/** '2026-12-20' → '20 Dec 2026'. */
export const dayText = (day) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day ?? ''));
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : '';
};

/** '14:30' → '2:30 PM'; anything else → ''. */
export const timeText = (t) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t ?? ''));
  if (!m) return '';
  const h = Number(m[1]);
  if (h > 23 || Number(m[2]) > 59) return '';
  return `${h % 12 || 12}:${m[2]} ${h >= 12 ? 'PM' : 'AM'}`;
};

/** '20 Dec 2026 at 10:00 AM' */
const whenText = (row) => [dayText(dayOfDate(row.date)), timeText(row.time)].filter(Boolean).join(' at ');

/** 'A, B, C' — or 'A, B, C and 2 more'. */
const listText = (names, max = 3) => {
  const u = [...new Set(names.map((n) => String(n ?? '').trim()).filter(Boolean))];
  return u.length <= max ? u.join(', ') : `${u.slice(0, max).join(', ')} and ${u.length - max} more`;
};

const byWhen = (a, b) => new Date(a.date) - new Date(b.date) || String(a.time ?? '').localeCompare(String(b.time ?? ''));

const groupBy = (rows, key) => {
  const m = new Map();
  for (const r of rows ?? []) {
    const k = idOf(r[key]);
    if (!k) continue;
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(r);
  }
  return m;
};

/**
 * The notices for the trainings one assignment made — one course for several people, or a learning path's courses for each: ONE per
 * trainee and ONE per trainer, never one per row. A trainer's own training in the batch is not one they give.
 * → [{ employeeId, who: 'trainee' | 'trainer', title, body }]
 */
export const trainingNotices = (rows, { pathTitle = '' } = {}) => {
  const out = [];
  for (const [employeeId, mine] of groupBy(rows, 'traineeId')) {
    const sorted = [...mine].sort(byWhen);
    const first = sorted[0];
    const trainers = listText(sorted.map((r) => r.trainerName), 2);
    if (sorted.length === 1) {
      out.push({
        employeeId,
        who: 'trainee',
        title: `New training: ${first.courseTitle || 'a course'}`,
        body: [whenText(first), trainers && `Trainer ${trainers}`, first.notes && clip(String(first.notes).trim(), 160)].filter(Boolean).join(' · '),
      });
    } else {
      out.push({
        employeeId,
        who: 'trainee',
        title: `${sorted.length} trainings assigned${pathTitle ? `: ${pathTitle}` : ''}`,
        body: [whenText(first) && `From ${whenText(first)}`, trainers && `Trainer ${trainers}`, listText(sorted.map((r) => r.courseTitle))].filter(Boolean).join(' · '),
      });
    }
  }
  for (const [employeeId, given] of groupBy(rows, 'trainerId')) {
    const others = given.filter((r) => idOf(r.traineeId) !== employeeId).sort(byWhen);
    if (!others.length) continue;
    const first = others[0];
    const oneSlot = others.every((r) => whenText(r) === whenText(first));
    out.push({
      employeeId,
      who: 'trainer',
      title: `You are the trainer: ${listText(others.map((r) => r.courseTitle), 2)}`,
      body: [`For ${listText(others.map((r) => r.traineeName))}`, whenText(first) && (oneSlot ? whenText(first) : `from ${whenText(first)}`)]
        .filter(Boolean)
        .join(' · '),
    });
  }
  return out;
};

/** A course as the trainee reads it: what it is and its modules — not the files' links (those open through the course routes). */
export const courseOutline = (c) =>
  c
    ? {
        id: idOf(c),
        title: c.title ?? '',
        subject: c.subject ?? '',
        description: c.description ?? '',
        level: c.level ?? '',
        duration: c.durationText ?? '',
        cover: c.coverUrl ?? '',
        hasPresentation: !!c.presentationUrl,
        modules: (c.modules ?? []).map((m, index) => ({ index, title: m.title ?? '', duration: m.duration ?? '', hasVideo: !!m.videoUrl, ...(youtubeVideoId(m.videoUrl) ? { youtubeId: youtubeVideoId(m.videoUrl) } : {}) })),
      }
    : null;

/**
 * One training as My Training shows it. [work] is the rejected photo / video it answers — only when [canSeeWork] (the trainee was on
 * that work; anyone else is not shown someone else's rejected work). [asTrainer]: one she gives — its note without whose work it was.
 */
export const myTrainingView = (row, { course = null, work = null, today = '', asTrainer = false } = {}) => {
  const day = dayOfDate(row.date);
  const status = STATUS_LABELS[row.status] ? row.status : 'assigned';
  return {
    id: idOf(row),
    courseId: idOf(row.courseId),
    courseTitle: row.courseTitle || course?.title || '',
    subject: row.subject || course?.subject || '',
    day,
    time: row.time ?? '',
    timeText: timeText(row.time),
    status,
    statusLabel: STATUS_LABELS[status],
    step: STEPS.indexOf(status),
    trainerId: idOf(row.trainerId),
    trainerName: row.trainerName ?? '',
    traineeId: idOf(row.traineeId),
    traineeName: row.traineeName ?? '',
    // the trainer is not told whose work was rejected (2026-12-17)
    notes: asTrainer ? trainerNote(row.notes) : row.notes ?? '',
    photos: (row.photos ?? []).map((p) => p?.url).filter(Boolean),
    approvedDay: dayOfDate(row.approvedAt),
    approvedByName: row.approvedByName ?? '',
    assignedDay: dayOfDate(row.createdAt),
    // where it stands against today: a day gone by with the training not done is 'past' (the screen says so)
    when: !day ? '' : day === today ? 'today' : day > today ? 'upcoming' : 'past',
    course: courseOutline(course),
    work,
  };
};

/** Still to do — soonest first (one whose day has gone by comes first) — and done, latest first. */
export const splitMine = (views) => ({
  open: views.filter((v) => v.status !== 'approved').sort((a, b) => a.day.localeCompare(b.day) || a.time.localeCompare(b.time)),
  done: views
    .filter((v) => v.status === 'approved')
    .sort((a, b) => (b.approvedDay || b.day).localeCompare(a.approvedDay || a.day) || b.day.localeCompare(a.day)),
});

/** May [employeeId] be shown [item] (a rejected photo / video) on their training? Only if they were on that work. */
export const onTheWork = (item, employeeId) =>
  !!item && !!employeeId && ['rejected', 'published'].includes(item.status) && (item.artistIds ?? []).some((a) => idOf(a) === String(employeeId));

// ── New joiners (2026-12-08): the trainer runs the session from My Training; HR approves; the new joiner reads her orientation ────

/** Where HR approves a submitted training (Orientation & Training → Training Assignments). */
export const TRAINING_APPROVAL_LINK = '/hr/lms?tab=assignments';
/** Orientations of one person read for My Training (newest first). */
export const ORIENTATION_LIMIT = 5;

/** Is [employeeId] the trainer of [row]? A trainer runs her session but never approves it (or sends it back) — HR or a head does. */
export const isOwnSession = (row, employeeId) => !!employeeId && idOf(row?.trainerId) === String(employeeId);

/** Is [employeeId] the trainee of [row]? Nobody approves (or sends back) her own training — not even HR or a head (2026-12-17). */
export const isOwnTraining = (row, employeeId) => !!employeeId && idOf(row?.traineeId) === String(employeeId);

/** The answer when a training moved on since the caller looked at it (a stale button, a double tap — 2026-12-17). */
export const TRAINING_CHANGED = 'This training changed — look again.';

/**
 * Result photos change only while the training runs (2026-12-17: not after it was sent for approval — HR / the Artist Head would
 * approve photos they never saw). → why not, '' when they may.
 */
export const photosLocked = (status) =>
  status === 'in_training'
    ? ''
    : status === 'assigned'
      ? 'Start the training first, then add its result photos'
      : status === 'submitted'
        ? 'This training was sent for approval — its photos can’t change now. HR or the Artist Head can send it back to redo.'
        : 'This training is approved — its photos can’t change now';

const OLD_WORK_NOTE = /^For the rejected (video|photo) of /;

/**
 * A training's note as its TRAINER reads it (2026-12-17): never whose work was rejected. The assign dialog used to write "For the
 * rejected video of <bride> (#BK): <reasons>" — the trainer (a fellow artist) is shown only "For a rejected video: <reasons>".
 */
export const trainerNote = (notes) => {
  const s = String(notes ?? '');
  const m = OLD_WORK_NOTE.exec(s);
  if (!m) return s;
  const i = s.indexOf(': ', m[0].length);
  return `For a rejected ${m[1]}${i < 0 ? '' : `: ${s.slice(i + 2)}`}`;
};

/** A training row as its trainer (not the trainee, not HR / a head over the trainee) gets it: no rejected work, the note without whose. */
export const rowForTrainer = (row) => {
  const r = typeof row?.toObject === 'function' ? row.toObject() : { ...row };
  delete r.portfolioItemId;
  r.notes = trainerNote(r.notes);
  return r;
};

/**
 * HR's notice when a trainer submits a session (with its result photos) for approval → { title, body }. [byName] is who submitted it.
 */
export const trainingSubmittedNotice = (row, { byName = '' } = {}) => {
  const n = (row?.photos ?? []).length;
  const who = String(row?.traineeName ?? '').trim() || 'a trainee';
  const by = String(byName ?? '').trim() || String(row?.trainerName ?? '').trim();
  return {
    title: `Training to approve: ${who}`,
    body: [
      `${row?.courseTitle || 'A training'}${by ? ` — submitted by ${by}` : ''}`,
      whenText(row),
      `${n} result ${n === 1 ? 'photo' : 'photos'}`,
      'Approve it or send it back in Orientation & Training.',
    ]
      .filter(Boolean)
      .join(' · '),
  };
};

/**
 * One orientation as the new joiner reads it on My Training — her plan day by day, read-only (HR / the facilitator signs a day off in
 * Orientation & Training). A day's state: 'signed', 'current' (the plan's current day, not signed yet), 'pending' (an earlier day not
 * signed) or 'upcoming'.
 */
export const orientationView = (row) => {
  const days = [...(row?.days ?? [])].sort((a, b) => (a.dayNumber ?? 0) - (b.dayNumber ?? 0));
  const current = Number(row?.currentDay ?? 1) || 1;
  const signed = days.filter((d) => d.signedOff).length;
  return {
    id: idOf(row),
    roleTitle: row?.roleTitle ?? '',
    department: row?.department ?? '',
    trainerName: row?.trainerName ?? '',
    startDay: dayOfDate(row?.startDate),
    currentDay: current,
    totalDays: days.length || Number(row?.totalDays ?? 0) || 0,
    signedDays: signed,
    status: row?.status ?? '',
    done: days.length > 0 && signed === days.length,
    days: days.map((d) => {
      const state = d.signedOff
        ? 'signed'
        : d.dayNumber === current
          ? 'current'
          : d.dayNumber < current
            ? 'pending'
            : 'upcoming';
      return {
        dayNumber: Number(d.dayNumber ?? 0),
        title: d.title ?? '',
        objective: d.objective ?? '',
        topics: (d.topics ?? []).map(String).filter(Boolean),
        sessions: (d.sessions ?? []).map((s) => ({ time: s.time ?? '', activity: s.activity ?? '', facilitator: s.facilitator ?? '' })),
        state,
        signedOffBy: d.signedOff ? d.signedOffBy ?? '' : '',
        signedOffDay: d.signedOff ? dayOfDate(d.signedOffAt) : '',
        notes: d.notes ?? '',
      };
    }),
  };
};
