// THE REEL REVIEW PANEL — the rules (pure; tests/reelReviewRules.test.js). A finished video of the Artist Gallery goes to a few people of
// the company, picked at random, who rate it blind: they see the reel and which parts are on it (Makeup / Hair / Saree draping) — never
// who did them, the bride or the booking. Who may be picked is the Creative Director's to decide, entirely (the user, 2026-12-09: "every
// department and person can review but the creative director can fully control who can review"):
//   • mode 'everyone' — every active staff login of every department; 'chosen' — only whole departments added and people added;
//   • `excluded` — never (in either mode); `paused` — not picked until a day (leave, busy), their done reviews kept;
//   • `pickFrom` — the departments the automatic picks come from (empty = all of the allowed).
// Rules the Creative Director cannot change: nobody reviews a reel they are credited on, one they added, or one of a work day they were
// on (its team and its drivers — 2026-12-17); the Creative Director, admin and management (who add the videos and see who did each) never
// review; a temporary login (an outsourced driver) is never staff here.
// The services (services/reelReview.js) load the staff and the tasks; everything decided is here.

import { PARTS } from './workParts.js';
import { LOOK_NAMES } from './workTags.js';
import { dayTeamOf } from './galleryWorks.js';
import { teamOfBooking } from './workReview.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const lc = (v) => String(v ?? '').trim().toLowerCase();

export const PANEL_MODES = ['everyone', 'chosen'];
export const PER_REEL = { min: 1, max: 7, default: 3 };
export const DAYS = { min: 1, max: 14, default: 3 };
export const COMMENT_MAX = 1000;
export const SEND_MAX = 50;

/// The department a role belongs to when the person's own record does not say (a login with no department set).
const ROLE_DEPARTMENT = {
  artist: 'artist',
  artist_head: 'artist',
  regional_artist_head: 'artist',
  driver: 'fleet',
  fleet_manager: 'fleet',
  hr: 'hr',
  sales: 'sales',
  crm: 'crm',
  crm_manager: 'crm',
  accounts: 'accounts',
  finance_head: 'finance',
  marketing_admin: 'marketing',
  marketing_manager: 'marketing',
  marketing: 'marketing',
  it: 'it',
  admin: 'management',
  manager: 'management',
  ceo: 'management',
  executive_director: 'management',
};

/**
 * The department key of a staff login: its own Department (the login's, else its employee record's), else the employee record's
 * department name matched to a Department (by name or key), else the role's. [departments] = [{ _id, key, name }].
 */
export const departmentOf = ({ user, employee = null, departments = [] }) => {
  const byId = new Map(departments.map((d) => [idOf(d), d.key]));
  const byName = new Map(departments.flatMap((d) => [[lc(d.name), d.key], [lc(d.key), d.key]]));
  return (
    byId.get(idOf(user?.departmentId)) ||
    byId.get(idOf(employee?.departmentId)) ||
    byName.get(lc(employee?.department)) ||
    ROLE_DEPARTMENT[lc(user?.role)] ||
    (lc(employee?.department) ? lc(employee.department).replace(/[^a-z0-9]+/g, '_') : 'other')
  );
};

/**
 * Is [user] (with its [employee] record, if any) staff who could review at all — an active, permanent login whose employee record (if
 * any) is not inactive or gone? A TEMPORARY login (models/User.js accessExpiresAt — an outsourced driver's) never is, even before it
 * ends: someone from outside is not given the clients' videos (2026-12-17).
 */
export const isActiveStaff = (user, employee = null) => {
  if (!user || user.active === false || user.active === 0) return false;
  if (user.accessExpiresAt) return false;
  if (employee && (lc(employee.status) === 'inactive' || lc(employee.employmentStatus) === 'exited')) return false;
  return true;
};

/** The settings as kept, every list a Set of ids / keys (what the rules below are given). */
export const settingsOf = (doc) => ({
  mode: PANEL_MODES.includes(doc?.mode) ? doc.mode : 'chosen',
  departments: new Set((doc?.departments ?? []).map(lc)),
  people: new Set((doc?.people ?? []).map(idOf)),
  excluded: new Set((doc?.excluded ?? []).map(idOf)),
  paused: new Map((doc?.paused ?? []).map((p) => [idOf(p.user), p.until ? new Date(p.until) : null])),
  perReel: clampInt(doc?.perReel, PER_REEL),
  days: clampInt(doc?.days, DAYS),
  autoSend: doc?.autoSend !== false,
  pickFrom: new Set((doc?.pickFrom ?? []).map(lc)),
});

function clampInt(v, { min, max, default: d }) {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : d;
}

/**
 * In the panel — allowed to review by the Creative Director's choice (paused or not)? [person] = { id, dept, managesGallery }. One who
 * manages the gallery (the Creative Director, admin, management) adds the videos and sees who did each: never blind, never on it
 * (2026-12-17), whatever the mode.
 */
export const onPanel = (person, s) => {
  if (!person?.id || s.excluded.has(person.id) || person.managesGallery) return false;
  return s.mode === 'everyone' || s.departments.has(lc(person.dept)) || s.people.has(person.id);
};

/** Paused until a day still to come? */
export const pausedNow = (person, s, now = new Date()) => {
  const until = s.paused.get(person?.id);
  return !!until && until.getTime() > now.getTime();
};

/** May be picked for a reel right now: in the panel and not paused. */
export const pickable = (person, s, now = new Date()) => onPanel(person, s) && !pausedNow(person, s, now);

/**
 * Why [person] may not review [reel] whatever the Creative Director says: credited on it, added it, or on its work day's team (an
 * artist or driver of that bride's day — on a "Just my part" video only its sender is credited, yet the hair stylist and the assistant of
 * that day know whose it is; 2026-12-17). '' = may.
 */
export const ownReelRefusal = (person, { creditedEmployeeIds = new Set(), teamEmployeeIds = new Set(), addedBy = '' } = {}) => {
  const emp = idOf(person?.employeeId);
  if (emp && creditedEmployeeIds.has(emp)) return 'credited';
  if (addedBy && person?.id === idOf(addedBy)) return 'added it';
  if (emp && teamEmployeeIds.has(emp)) return 'on the work';
  return '';
};

/**
 * Everyone who worked the reel's work [day] of [booking]: that day's artists (utils/galleryWorks.js dayTeamOf — the whole booking's when
 * the day is not set or not one of its days) and the booking's drivers → Set of employee ids.
 */
export const workTeamIds = (booking, day = '') => {
  if (!booking) return new Set();
  const ofDay = day ? dayTeamOf(booking, day) : [];
  const artists = ofDay.length ? ofDay : teamOfBooking(booking);
  const staff = [...(booking.assignedStaff ?? []), ...(booking.bookingItems ?? []).flatMap((it) => it?.assignedStaff ?? [])];
  const drivers = [booking.driverId, ...staff.filter((x) => x?.roleType === 'driver').map((x) => x.employeeId)];
  return new Set([...artists.map((m) => m.id), ...drivers.map(idOf)].filter(Boolean));
};

export const OWN_WORK_MESSAGE = 'This is your own work — another head or the Creative Director sends it.';

/**
 * May [sender] ({ id, employeeId, managesGallery }) send [item] to the panel by hand? She would choose who rates it, so never her own:
 * credited on it, or sent in / added by her (the Creative Director adds every video to the gallery — that alone does not make it hers).
 * '' = may; else why not (2026-12-17).
 */
export const senderRefusal = (sender, item) => {
  if (!sender?.id) return '';
  const emp = idOf(sender.employeeId);
  const credited = new Set([...(item?.artistIds ?? []), ...(item?.credits ?? []).map((c) => c?.employeeId)].map(idOf).filter(Boolean));
  if (emp && credited.has(emp)) return OWN_WORK_MESSAGE;
  if (idOf(item?.submittedBy?.userId) === sender.id) return OWN_WORK_MESSAGE;
  if (!sender.managesGallery && idOf(item?.addedBy) === sender.id) return OWN_WORK_MESSAGE;
  return '';
};

/** Fisher–Yates with the given random source (0 ≤ r < 1) — a copy. */
export const shuffled = (list, random = Math.random) => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

/**
 * Up to [n] reviewers for one reel, picked at random from [pool] ([{ id, employeeId, dept }]): only the pickable ones, never one credited
 * on the reel, who added it or who worked its day, nor one already asked about it ([already] — user ids); from [departments] when
 * given, else from the settings' `pickFrom` (empty = all). The least busy first ([load]: user id → open reviews), and when as busy, a
 * department not picked yet — so the work spreads over the company. Fewer than [n] when there are not enough.
 */
export const pickReviewers = ({ pool, settings: s, n, reel = {}, already = new Set(), load = new Map(), departments = [], random = Math.random, now = new Date() }) => {
  const from = new Set((departments.length ? departments : [...s.pickFrom]).map(lc));
  const open = shuffled(
    pool.filter((p) => pickable(p, s, now) && !ownReelRefusal(p, reel) && !already.has(p.id) && (!from.size || from.has(lc(p.dept)))),
    random,
  );
  const picked = [];
  const usedDepts = new Set();
  while (picked.length < n && open.length) {
    const least = Math.min(...open.map((p) => load.get(p.id) ?? 0));
    const tied = open.filter((p) => (load.get(p.id) ?? 0) === least);
    const next = tied.find((p) => !usedDepts.has(lc(p.dept))) ?? tied[0];
    picked.push(next);
    usedDepts.add(lc(next.dept));
    open.splice(open.indexOf(next), 1);
  }
  return picked;
};

const OWN_WHY = { credited: 'credited on this reel', 'added it': 'added this reel', 'on the work': 'worked on this reel\'s day' };

/**
 * Hand-picked reviewers for a reel, checked: each must be pickable and not credited on it / its adder / on its work day, nor asked
 * already. → { ok: [person], refused: [{ id, name, why }] }.
 */
export const checkHandPicked = ({ ids, pool, settings: s, reel = {}, already = new Set(), now = new Date() }) => {
  const byId = new Map(pool.map((p) => [p.id, p]));
  const ok = [];
  const refused = [];
  for (const id of [...new Set(ids.map(idOf))]) {
    const p = byId.get(id);
    const own = p ? ownReelRefusal(p, reel) : '';
    const why = !p
      ? 'not active staff'
      : p.managesGallery
        ? 'sees who did each reel (manages the gallery)'
        : !onPanel(p, s)
          ? 'not one of the reviewers'
          : pausedNow(p, s, now)
            ? 'paused'
            : own
              ? OWN_WHY[own]
              : already.has(id)
                ? 'already asked about it'
                : '';
    if (why) refused.push({ id, name: p?.name ?? '', why });
    else ok.push(p);
  }
  return { ok, refused };
};

/** The parts on a reel that can be rated (its credits' parts, in order; a credit with no part set rates under the overall only). */
export const reelParts = (credits = []) => PARTS.filter((part) => credits.some((c) => c.part === part));

/**
 * A reviewer's answer → { ok: true, value: { overall, parts: [{ part, stars }], comment } } or { ok: false, message }. The overall is
 * needed; each part rated must be on the reel ([parts]), once, 1–5 stars.
 */
export const cleanPanelReview = (body, parts = []) => {
  const stars = (v) => (Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 5 ? Number(v) : null);
  const overall = stars(body?.overall);
  if (!overall) return { ok: false, message: 'Give the reel 1 to 5 stars overall.' };
  const raw = Array.isArray(body?.parts) ? body.parts : [];
  const seen = new Set();
  const out = [];
  for (const r of raw) {
    const part = lc(r?.part);
    if (!parts.includes(part)) return { ok: false, message: 'That part is not on this reel.' };
    if (seen.has(part)) return { ok: false, message: 'Each part once.' };
    const s = stars(r?.stars);
    if (!s) return { ok: false, message: 'Give each part 1 to 5 stars.' };
    seen.add(part);
    out.push({ part, stars: s });
  }
  const comment = String(body?.comment ?? '').trim();
  if (comment.length > COMMENT_MAX) return { ok: false, message: `Keep the comment under ${COMMENT_MAX} characters.` };
  return { ok: true, value: { overall, parts: out, comment } };
};

/**
 * Each rated part tied to the people credited with it on the reel ([credits] = [{ employeeId, part }]) — what is kept, so the review
 * still says whose part it was if the credits change later. → [{ part, employeeId, stars }]
 */
export const linkParts = (parts, credits = []) =>
  parts.flatMap((r) => credits.filter((c) => c.part === r.part).map((c) => ({ part: r.part, employeeId: idOf(c.employeeId), stars: r.stars })));

/** One person's stars in a panel review: her own part(s) (their average), else the reel's overall. */
export const personStars = (review, employeeId) => {
  const id = idOf(employeeId);
  const mine = (review?.parts ?? []).filter((p) => idOf(p.employeeId) === id);
  if (!mine.length) return review?.overall ?? null;
  return Math.round((mine.reduce((t, p) => t + p.stars, 0) / mine.length) * 10) / 10;
};

/** The average of [values] to one place, or null. */
export const avg = (values) => {
  const v = values.filter((x) => typeof x === 'number' && x > 0);
  return v.length ? Math.round((v.reduce((t, x) => t + x, 0) / v.length) * 10) / 10 : null;
};

/**
 * The credits a DONE review was given against — kept with it since 2026-12-17 (review.credits), so a later edit never moves its stars to
 * whoever is credited now. An older review without them: the people of the parts it rated, and its other artists with no part.
 */
export const reviewCredits = (review) => {
  if (Array.isArray(review?.credits) && review.credits.length) return review.credits.map((c) => ({ employeeId: idOf(c.employeeId), part: c.part ?? '' }));
  const out = (review?.parts ?? []).map((p) => ({ employeeId: idOf(p.employeeId), part: p.part }));
  const has = new Set(out.map((c) => c.employeeId));
  for (const a of review?.artistIds ?? []) if (!has.has(idOf(a))) out.push({ employeeId: idOf(a), part: '' });
  return out;
};

// ── what a reviewer is shown, and until when ────────────────────────────────

const LOOKS = new Set(LOOK_NAMES);

/** The tags a reviewer sees: the looks only (bridal, haldi…) — never the district, the place, the month or a word typed by hand. */
export const blindLookTags = (tags) => [...new Set((tags ?? []).map(lc).filter((t) => LOOKS.has(t)))];

/** 'YYYY-MM' of a day ('YYYY-MM-DD'), else '' — a reviewer is told the month at most, never the day (2026-12-17). */
export const monthOf = (day) => (/^\d{4}-\d{2}/.test(String(day ?? '')) ? String(day).slice(0, 7) : '');

/** Was [task] given for the file [item] has now? (one given before the version was kept: yes) */
export const sameFile = (task, item) => task?.version == null || Number(task.version) === Number(item?.version ?? 1);

/**
 * May the reviewer still change her DONE review [task] of [item]? Only until the task's due time, only for the reel's current round and
 * file, and only while she is on the panel (2026-12-17). → null, or { status, message }.
 */
export const editRefusal = ({ task, item, onPanelNow = true, now = new Date() }) => {
  if (!onPanelNow) return { status: 403, message: 'You are no longer on the review panel, so this review can no longer be changed.' };
  if ((task?.round ?? 1) !== (item?.reviewRound ?? 0) || !sameFile(task, item)) {
    return { status: 409, message: 'This reel was sent for review again since — your review of the earlier one can no longer be changed.' };
  }
  if (!task?.dueAt || new Date(task.dueAt).getTime() <= now.getTime()) return { status: 409, message: 'The time to change this review has passed.' };
  return null;
};

/**
 * May the reviewer of [task] play its reel now — [item] in the gallery and not hidden by an open work rejection ([hidden]), and the task
 * open (for the same file), or done and still hers to change? → null, or { status, message }.
 */
export const playRefusal = ({ task, item, hidden = false, onPanelNow = true, now = new Date() }) => {
  if (!item || item.status !== 'published' || hidden) return { status: 409, message: 'This video is no longer in the gallery.' };
  if (task?.status === 'open') return sameFile(task, item) ? null : { status: 409, message: 'This video was changed since it was given to you.' };
  if (task?.status === 'done') return editRefusal({ task, item, onPanelNow, now });
  return { status: 409, message: task?.status === 'expired' ? 'The time to review this reel has passed.' : 'This reel no longer needs your review.' };
};

/**
 * What one send of a reel says: [want] reviewers asked for, [given] how many it went to, [refused] the hand-picked refused →
 * { ok, short, reason } — short = how many fewer than asked were found; nobody at all: not sent, and why.
 */
export const sendOutcome = ({ want, given, refused = [], handPicked = false }) => {
  const short = Math.max(0, want - given - refused.length);
  if (given > 0) return { ok: true, short };
  return { ok: false, short, reason: handPicked ? 'None of the people chosen can review it.' : 'Nobody on the panel can review it now.' };
};

/**
 * The settings as the Creative Director sent them → { ok, value } (only what was sent; each checked) or { ok: false, message }.
 * [departmentKeys] = the departments there are.
 */
export const cleanSettings = (body, departmentKeys = []) => {
  const out = {};
  const known = new Set(departmentKeys.map(lc));
  const depts = (v, name) => {
    if (!Array.isArray(v)) return { message: `${name} must be a list of departments.` };
    const keys = [...new Set(v.map(lc).filter(Boolean))];
    const unknown = keys.filter((k) => !known.has(k));
    return unknown.length ? { message: `No such department: ${unknown.join(', ')}.` } : { keys };
  };
  if (body?.mode !== undefined) {
    if (!PANEL_MODES.includes(body.mode)) return { ok: false, message: 'Choose everyone, or only the people you choose.' };
    out.mode = body.mode;
  }
  for (const k of ['departments', 'pickFrom']) {
    if (body?.[k] === undefined) continue;
    const d = depts(body[k], k === 'pickFrom' ? 'Pick from' : 'Departments');
    if (d.message) return { ok: false, message: d.message };
    out[k] = d.keys;
  }
  if (body?.perReel !== undefined) {
    const n = Number(body.perReel);
    if (!Number.isInteger(n) || n < PER_REEL.min || n > PER_REEL.max) return { ok: false, message: `Reviewers per reel: ${PER_REEL.min} to ${PER_REEL.max}.` };
    out.perReel = n;
  }
  if (body?.days !== undefined) {
    const n = Number(body.days);
    if (!Number.isInteger(n) || n < DAYS.min || n > DAYS.max) return { ok: false, message: `Days to review: ${DAYS.min} to ${DAYS.max}.` };
    out.days = n;
  }
  if (body?.autoSend !== undefined) {
    if (typeof body.autoSend !== 'boolean') return { ok: false, message: 'Send new videos by themselves: yes or no.' };
    out.autoSend = body.autoSend;
  }
  return { ok: true, value: out };
};
