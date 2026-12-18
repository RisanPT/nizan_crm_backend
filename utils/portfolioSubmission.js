// An ARTIST sends a finished video of her work to the Creative Director — the EDITED film and its RAW clips — and the CD approves it
// (into the gallery and Reels) or SENDS IT BACK to re-edit; a video already in Reels can be sent back too. A sent-back video is seen ONLY
// by its artists — locked and blurred, with why — till a new version is approved; nobody else sees it meanwhile (user, 2026-12-10).
// Pure (tests/portfolioSubmission.test.js); controllers/portfolioSubmissionController.js and services/portfolioSubmission.js use it.
//
//   (artist submits) → submitted ──approve──→ published ──send back──→ returned ──new version──→ submitted …
//                          └──────────send back────────────────────────↗
// models/PortfolioItem.js status; every gallery read takes 'published' only, so the other two are out of everything by themselves.

import { PARTS, PART_LABELS } from './workParts.js';

export const SUBMISSION_STATES = ['submitted', 'returned'];
// What a sent video SHOWS (the user, 2026-12-16: "2 options — the overall look needs the team, and a single part, only the hair or saree
// or makeup, is an individual portfolio"):
//   full = the whole look (makeup, hair and saree together) → everyone who worked that day is credited, each with her part;
//   part = one part only → ONLY the artist who sent it is credited, for that part: it goes into her portfolio alone.
// Older apps send no look → 'full' (what every video was before).
export const VIDEO_LOOKS = ['full', 'part'];
// A video WAITING for the Creative Director does not play for its artists: they see it at "90%" till she approves it (the user,
// 2026-12-16: "only play when the creative director approved"). Sent back, it plays for them again — they re-edit from it.
export const WAITING_PLAY_MESSAGE = 'It plays once the Creative Director approves it.';
/** May [item]'s own artists play it — its file, its earlier files, its Dropbox link? Not while it waits for the Creative Director. */
export const artistMayPlay = (item) => item?.status !== 'submitted';
// reedit = fix this edit; resubmit = send a different video
export const SEND_BACK_KINDS = ['reedit', 'resubmit'];
export const SEND_BACK_REASONS = [
  { key: 'editing', label: 'Editing / cut' },
  { key: 'audio', label: 'Music / sound' },
  { key: 'colour', label: 'Colour' },
  { key: 'quality', label: 'Quality (blur, shake, light)' },
  { key: 'shots', label: 'Missing shots' },
  { key: 'length', label: 'Length' },
  { key: 'other', label: 'Other' },
];
export const MAX_RAW_CLIPS = 20;
// earlier files kept on a video (its history), the newest first
export const MAX_VERSIONS_KEPT = 10;
export const MAX_NOTE = 500;
export const MIN_SEND_BACK_NOTE = 5;
// notes PINNED to a moment of the video (the user, 2026-12-10): "0:20 — music too loud here"; the artist sees them on its timeline
export const MAX_PINS = 20;
export const MAX_PIN_NOTE = 200;
export const MAX_PIN_AT = 6 * 3600; // seconds: no video of ours is longer
// stuck videos (services/portfolioReminders.js): waiting for the CD this many days → the CDs are reminded; sent back and no new version
// this many days → its artists are
export const WAITING_REMIND_DAYS = 2;
export const SENT_BACK_REMIND_DAYS = 3;

const fail = (message, status = 400) => ({ ok: false, message, status });
const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const OBJECT_ID = /^[a-f\d]{24}$/i;
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** "0:20", "1:02:03" — a moment of a video ([sec] seconds). */
export const pinTime = (sec) => {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const two = (n) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
};

/**
 * Notes pinned to moments of the video ([{ at: seconds, note }]) → { ok, value } (in time order, the same moment + note once) or a
 * refusal. None is fine.
 */
export const cleanPins = (raw) => {
  if (raw == null) return { ok: true, value: [] };
  if (!Array.isArray(raw)) return fail('The pinned notes could not be read.');
  const out = [];
  const seen = new Set();
  for (const p of raw) {
    const at = Number(p?.at);
    if (!Number.isFinite(at) || at < 0 || at > MAX_PIN_AT) return fail('A pinned note is at a moment the video does not have.');
    const note = text(p?.note, MAX_PIN_NOTE);
    if (!note) return fail('Write something on each pinned note (or take it off).');
    const v = { at: Math.round(at * 10) / 10, note };
    const key = `${v.at}|${note}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }
  if (out.length > MAX_PINS) return fail(`Up to ${MAX_PINS} pinned notes on a video.`);
  return { ok: true, value: out.sort((a, b) => a.at - b.at) };
};

/**
 * Why a video goes back to its artists ({ kind, reasons, note, marks }) → { ok, value } or a refusal. What to change is REQUIRED — the
 * note, or at least one note pinned to a moment of the video ([marks]): it is what the artist reads on her locked video.
 */
export const cleanSendBack = (body) => {
  const b = body && typeof body === 'object' ? body : {};
  const kind = String(b.kind ?? 'reedit').trim() || 'reedit';
  if (!SEND_BACK_KINDS.includes(kind)) return fail('Choose "Re-edit this video" or "Send a new video".');
  const known = new Set(SEND_BACK_REASONS.map((r) => r.key));
  const reasons = [...new Set((Array.isArray(b.reasons) ? b.reasons : []).map((r) => String(r ?? '').trim()))].filter((r) => known.has(r));
  if (!reasons.length) return fail('Pick at least one reason.');
  const pins = cleanPins(b.marks);
  if (!pins.ok) return pins;
  const note = text(b.note, MAX_NOTE);
  if (note.length < MIN_SEND_BACK_NOTE && !pins.value.length) return fail('Write what to change, or pin a note on the video — the artist sees this on her video.');
  return { ok: true, value: { kind, reasons, note, ...(pins.value.length ? { marks: pins.value } : {}) } };
};

/**
 * What an artist sends ({ editedUploadId, rawUploadIds, title, note }) → { ok, value } or a refusal. A first video needs the edited film
 * AND at least one raw clip (the user's rule); a new version of one needs the edited film only (its raw clips stay with it).
 */
export const cleanSubmission = (body, { newVersion = false } = {}) => {
  const b = body && typeof body === 'object' ? body : {};
  const editedUploadId = String(b.editedUploadId ?? '').trim();
  if (!OBJECT_ID.test(editedUploadId)) return fail('Add the edited video.');
  const raw = Array.isArray(b.rawUploadIds) ? b.rawUploadIds : [];
  const rawUploadIds = [...new Set(raw.map((x) => String(x ?? '').trim()))];
  if (rawUploadIds.some((x) => !OBJECT_ID.test(x))) return fail('One of the raw clips was not found.');
  if (rawUploadIds.includes(editedUploadId)) return fail('The edited video cannot be a raw clip too.');
  if (!newVersion && !rawUploadIds.length) return fail('Add at least one raw clip with the edited video.');
  if (rawUploadIds.length > MAX_RAW_CLIPS) return fail(`Up to ${MAX_RAW_CLIPS} raw clips at a time.`);
  const value = { editedUploadId, rawUploadIds, title: text(b.title, 120), note: text(b.note, MAX_NOTE) };
  // a new version keeps what the video shows (and who it is credited to)
  if (newVersion) return { ok: true, value };
  const look = String(b.look ?? '').trim() || 'full';
  if (!VIDEO_LOOKS.includes(look)) return fail('Choose what the video shows: the full look, or just your part.');
  const part = look === 'part' ? String(b.part ?? '').trim() : '';
  if (look === 'part' && !PARTS.includes(part)) return fail('Choose the part the video shows: makeup, hair or saree draping.');
  return { ok: true, value: { ...value, look, part } };
};

/**
 * Who a video she sends is credited to: the full look → null (the day's team, each with her part — the gallery's usual guess); one
 * part → [{ employeeId: [me], part }] — her alone.
 */
export const submissionCredits = ({ look, part, me }) => (look === 'part' ? [{ employeeId: idOf(me), part }] : null);

/** What [item] shows, for people: { look: 'full' | 'part', parts: the parts it is credited for, label: "Full look" / "Hair" }. */
export const lookView = (item) => {
  const look = item?.look === 'part' ? 'part' : 'full';
  const parts = [...new Set((item?.credits ?? []).map((c) => c?.part).filter((x) => PARTS.includes(x)))];
  const label = look === 'full' ? 'Full look' : parts.map((x) => PART_LABELS[x]).join(' + ') || 'One part';
  return { look, parts, label };
};

/**
 * Are [uploads] (PortfolioUpload records, by id) the finished, unused files of [userId] for [bookingId] / [day] — [editedId] her edited
 * video, [rawIds] raw clips? → null, or a refusal ({ message, status }). [day] '' = any day (a video for the whole booking).
 */
export const uploadsRefusal = ({ uploads, editedId, rawIds = [], userId, bookingId, day = '' }) => {
  const byId = new Map((uploads ?? []).map((u) => [idOf(u), u]));
  for (const id of [editedId, ...rawIds]) {
    const u = byId.get(id);
    // someone else's upload is "not found", as a missing one
    if (!u || idOf(u.userId) !== idOf(userId)) return { message: 'One of the files was not found. Send it again.', status: 404 };
    const kind = id === editedId ? 'submission' : 'raw';
    if (u.kind !== kind) return { message: kind === 'submission' ? 'Send the edited video through "Edited video".' : 'Send the raw clips through "Raw clips".', status: 400 };
    if (u.state !== 'done') return { message: `${u.fileName || 'A file'} is not in yet. Let it finish first.`, status: 409 };
    if (u.usedAt) return { message: `${u.fileName || 'A file'} was sent already.`, status: 409 };
    if (idOf(u.bookingId) !== idOf(bookingId)) return { message: `${u.fileName || 'A file'} is of another work.`, status: 400 };
    if (day && u.day !== day) return { message: `${u.fileName || 'A file'} is of another day of this work.`, status: 400 };
    if (kind === 'submission' && !u.media?.fileUrl) return { message: 'The edited video could not be shared from Dropbox. Send it again.', status: 409 };
  }
  return null;
};

/** Is [employeeId] credited on [item] (one of the people in it)? */
export const isCreditedOn = (item, employeeId) => {
  const id = idOf(employeeId);
  return !!id && (item?.artistIds ?? []).some((a) => idOf(a) === id);
};

/** A query on an item's `version` (an item from before versions has none: it is version 1). */
export const versionMatch = (v) => ((v ?? 1) === 1 ? { $in: [1, null] } : v);

/**
 * May [employeeId] send a new version of [item]? Sent back: any artist credited on it. Still WAITING for the Creative Director: only the
 * one who sent it — a team-mate cannot even watch it then, so she never replaces it unseen (2026-12-17; a full look is credited to the
 * whole day's team).
 */
export const mayUploadVersion = (item, employeeId) => {
  if (!isCreditedOn(item, employeeId)) return false;
  if (item?.status === 'returned') return true;
  if (item?.status !== 'submitted') return false;
  const sender = idOf(item?.submittedBy?.employeeId);
  return !sender || sender === idOf(employeeId);
};

/**
 * Was [item] (sent back, 'returned') in Reels when the Creative Director sent it back — so she may PUT IT BACK as it was (2026-12-17: a
 * send-back by mistake had no way back but a new version from the artist). Sent back before that day (no `fromStatus` kept): its file
 * now is the one that was live — the CD added it herself (no `submittedAt`), or it was approved after it was sent.
 */
export const cameFromReels = (item) => {
  if (item?.status !== 'returned') return false;
  const from = item?.sentBack?.fromStatus;
  if (from) return from === 'published';
  const sent = item?.submittedAt ? new Date(item.submittedAt).getTime() : 0;
  const approved = item?.approvedAt ? new Date(item.approvedAt).getTime() : 0;
  return !sent || approved >= sent;
};

/** Why [item] takes no new version from her (mayUploadVersion said no). */
export const versionRefusal = (item) =>
  item?.status === 'submitted'
    ? `${item?.submittedBy?.name || 'A team-mate'} sent this video — only she sends a newer one while it waits. Once the Creative Director sends it back, any of you can.`
    : 'That video is in Reels — only a video sent back to you takes a new version.';

/** [item]'s file now, as one entry of its history (with the send-back that asked for the next one). */
export const versionEntry = (item) => ({
  version: item?.version ?? 1,
  fileUrl: item?.fileUrl ?? '',
  link: item?.link ?? '',
  permalink: item?.permalink ?? '',
  fileName: item?.fileName ?? '',
  dropboxPath: item?.dropboxPath ?? '',
  portfolioThumbUrl: item?.portfolioThumbUrl ?? '',
  at: item?.submittedAt ?? item?.createdAt ?? null,
  byName: item?.submittedBy?.name || item?.addedByName || '',
  sentBack: item?.sentBack ? { ...item.sentBack } : null,
  // Marketing's answer was about this file: the new one goes to Ready to post afresh (2026-12-17)
  ...(item?.post?.state ? { post: { ...item.post } } : {}),
  // the Creative Director's own file (she added it; an artist sends its next one): not the artist's — utils/videoScorecard.js
  ...(item?.submittedBy?.employeeId || item?.submittedBy?.name ? {} : { byArtist: false }),
});

/** [item]'s history once a new file takes its place: its file now first, the oldest dropped past MAX_VERSIONS_KEPT. */
export const nextVersions = (item) => [versionEntry(item), ...(item?.versions ?? [])].slice(0, MAX_VERSIONS_KEPT);

const reasonLabel = (key) => SEND_BACK_REASONS.find((r) => r.key === key)?.label ?? key;

/** A send-back as the app shows it (null when there is none). */
export const sentBackView = (sb) =>
  sb
    ? {
        kind: SEND_BACK_KINDS.includes(sb.kind) ? sb.kind : 'reedit',
        reasons: (sb.reasons ?? []).map((key) => ({ key, label: reasonLabel(key) })),
        note: sb.note ?? '',
        marks: (sb.marks ?? []).map((m) => ({ at: Number(m.at) || 0, note: m.note ?? '' })),
        at: sb.at ?? null,
        byName: sb.byName ?? '',
      }
    : null;

/** What a send-back asks, in one line for a notice: the note, else its first pinned note ("0:20 — music too loud" (+2 more)). */
export const sendBackGist = (sb) => {
  const marks = sb?.marks ?? [];
  if (sb?.note) return marks.length ? `${sb.note} (+${marks.length} pinned note${marks.length === 1 ? '' : 's'})` : sb.note;
  if (!marks.length) return '';
  return `${pinTime(marks[0].at)} — ${marks[0].note}${marks.length > 1 ? ` (+${marks.length - 1} more)` : ''}`;
};

const workText = (work, day) => [work?.customerName ?? '', work?.bookingNumber ? `#${work.bookingNumber}` : '', day ?? ''].filter(Boolean).join(' · ');
const quoted = (title) => (title ? ` "${title}"` : '');

/** The Creative Directors' notice: a video [who] sent (a new version when [version] > 1). */
export const submittedNotice = ({ who, work, day, title = '', version = 1, note = '' }) => ({
  title: version > 1 ? `New version (v${version}) from ${who || 'an artist'}` : `New video from ${who || 'an artist'}`,
  body: `${workText(work, day)}${quoted(title)}.${note ? ` "${note}"` : ''} Approve it or send it back.`.trim(),
});

/** The artists' notice: their video was sent back, and why. */
export const sentBackNotice = ({ byName, kind = 'reedit', note = '', marks = [], title = '', work, day }) => ({
  title: kind === 'resubmit' ? 'Your video was sent back — send a new one' : 'Your video was sent back — re-edit it',
  body: `${byName || 'The Creative Director'}: "${sendBackGist({ note, marks })}" — ${workText(work, day)}${quoted(title)}. It is locked for you till the new version is approved.`,
});

/** The sender's notice: approved, in Reels. */
export const approvedNotice = ({ byName, title = '', work, day }) => ({
  title: 'Your video is in Reels',
  body: `${byName || 'The Creative Director'} approved it — ${workText(work, day)}${quoted(title)}.`,
});

const daysSince = (at, now) => Math.max(1, Math.floor((now.getTime() - new Date(at).getTime()) / 86400e3));
const shortDay = (at) => (at ? new Date(at).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }) : '');

/**
 * The Creative Directors' reminder: [items] ({ client, title, since }, the oldest first) have waited WAITING_REMIND_DAYS+ for them —
 * [total] of them in all.
 */
export const waitingDigestNotice = ({ items = [], total = items.length }) => {
  const named = items.slice(0, 5).map((i) => `${i.client || 'a work'}${quoted(i.title)}${i.since ? ` (since ${shortDay(i.since)})` : ''}`).join(', ');
  return {
    title: `${total} video${total === 1 ? '' : 's'} from artists waiting ${WAITING_REMIND_DAYS}+ days`,
    body: `${named}${total > 5 ? ` and ${total - 5} more` : ''}. Approve ${total === 1 ? 'it' : 'them'} or send ${total === 1 ? 'it' : 'them'} back — the artists are waiting.`,
  };
};

/** The artists' reminder: their video was sent back [sentBack.at] and no new version came yet. */
export const sentBackReminderNotice = ({ sentBack, title = '', work, day, now = new Date() }) => {
  const n = sentBack?.at ? daysSince(sentBack.at, now) : SENT_BACK_REMIND_DAYS;
  const gist = sendBackGist(sentBack);
  return {
    title: 'Your video still waits for its new version',
    body: `${sentBack?.byName || 'The Creative Director'} sent it back ${n} day${n === 1 ? '' : 's'} ago${gist ? `: "${gist}"` : ''} — ${workText(work, day)}${quoted(title)}. Upload the new version from your Reels.`,
  };
};

export const SUBMISSIONS_LINK = '/portfolio-submissions';
export const REELS_LINK = '/reels';
