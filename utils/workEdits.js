// A bride's raw footage (one work day — models/WorkFootage.js) split into EDIT JOBS (user, 2026-12-23): the artists upload the raw
// files (Dropbox: Artist → Month → Bride); the MARKETING HEAD (a Marketing Admin / Manager, or admin) is told and splits the work by
// OUTPUT — "Reel 1" → editor A, "Photo 1…3" → editor B — each with a due day and a note; the editor downloads the raw files, edits,
// and uploads the finished file (or pastes its Dropbox link); the head approves it — into the gallery under the bride's work and the
// artists ticked, i.e. their portfolios — or sends it back with reasons. "Show in artist portfolio" off: a company-only file (Marketing's
// library, not the gallery). Pure: no database, no clock (`today` is passed in). Database: services/workEdits.js; the person:
// controllers/workEditController.js.
import { SEND_BACK_REASONS } from './portfolioSubmission.js';

export const EDIT_STATUSES = ['to_edit', 'editing', 'in_review', 'changes', 'approved', 'cancelled'];
export const OPEN_STATUSES = ['to_edit', 'editing', 'in_review', 'changes'];
export const STATUS_LABEL = { to_edit: 'To edit', editing: 'Editing', in_review: 'In review', changes: 'Changes asked', approved: 'Approved', cancelled: 'Cancelled' };
export const EDIT_REASONS = SEND_BACK_REASONS;
export const MAX_VERSIONS = 20;
export const MAX_NOTE = 500;
// one split row makes at most this many of an output ("Photo × 10"); a work day holds at most MAX_JOBS_PER_DAY jobs
export const MAX_PER_ROW = 10;
export const MAX_JOBS_PER_DAY = 30;

// what a job makes: its name ("Reel 2"), the file it takes, and the kind of asset a company-only one becomes in Marketing's library
export const WORK_OUTPUTS = {
  reel: { one: 'Reel', media: 'video', assetKind: 'reel' },
  teaser: { one: 'Teaser', media: 'video', assetKind: 'reel' },
  film: { one: 'Highlight film', media: 'video', assetKind: 'film' },
  story: { one: 'Story', media: 'video', assetKind: 'reel' },
  photo: { one: 'Photo', media: 'image', assetKind: 'still' },
};
export const WORK_OUTPUT_KEYS = Object.keys(WORK_OUTPUTS);

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const isId = (v) => /^[a-f\d]{24}$/i.test(String(v ?? ''));

/** "Reel 2", "Highlight film 1". */
export const jobTitle = (output, n) => `${WORK_OUTPUTS[output]?.one ?? 'Edit'} ${n}`;

/**
 * The head's split → the jobs to make. [rows] = [{ output, count, editorMemberId, dueDate, note }] as sent; [existing] = the day's jobs
 * there are ({ output, n, status }; cancelled ones keep their number); [members] = the active team ({ id, name }); [today] = IST day.
 * Numbers go on after the highest there is ("Reel 3" after Reel 1, 2). → { ok, value: [{ output, n, title, editorMemberId, editorName,
 * dueDate, note }] } or { ok: false, message }.
 */
export const planJobs = (rows, existing = [], { members = [], today = '' } = {}) => {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return { ok: false, message: 'Add at least one edit: what to make and who edits it.' };
  const byId = new Map(members.map((m) => [idOf(m.id ?? m._id), m]));
  const next = new Map(WORK_OUTPUT_KEYS.map((k) => [k, Math.max(0, ...existing.filter((e) => e.output === k).map((e) => Number(e.n) || 0)) + 1]));
  const open = existing.filter((e) => e.status !== 'cancelled').length;
  const out = [];
  for (const r of list) {
    const output = String(r?.output ?? '');
    if (!WORK_OUTPUTS[output]) return { ok: false, message: 'Choose what to make (reel, teaser, highlight film, story or photo).' };
    const count = Number(r?.count ?? 1);
    if (!Number.isInteger(count) || count < 1 || count > MAX_PER_ROW) return { ok: false, message: `Make 1 to ${MAX_PER_ROW} of each at a time.` };
    const editorId = idOf(r?.editorMemberId);
    const editor = byId.get(editorId);
    if (!editor) return { ok: false, message: editorId ? 'That editor is not on the team.' : `Choose who edits the ${WORK_OUTPUTS[output].one.toLowerCase()}.` };
    const dueDate = String(r?.dueDate ?? '').trim();
    if (dueDate && !DAY.test(dueDate)) return { ok: false, message: 'Pick the due day from the calendar.' };
    if (dueDate && today && dueDate < today) return { ok: false, message: 'The due day has passed — pick today or a later day.' };
    const note = String(r?.note ?? '').trim();
    if (note.length > MAX_NOTE) return { ok: false, message: `Keep the note under ${MAX_NOTE} characters.` };
    for (let i = 0; i < count; i += 1) {
      const n = next.get(output);
      next.set(output, n + 1);
      out.push({ output, n, title: jobTitle(output, n), editorMemberId: editorId, editorName: String(editor.name ?? ''), dueDate, note });
    }
  }
  if (open + out.length > MAX_JOBS_PER_DAY) return { ok: false, message: `A work day takes up to ${MAX_JOBS_PER_DAY} edits — ${open} are on it already.` };
  return { ok: true, value: out };
};

/**
 * Who is ticked for the portfolio by default: the day's artists whose raw files are in (each artist's folder — Artist → Month → Bride
 * — or a link she handed in); none known → the whole day's team. [team] = the day's team ({ id, name }, no drivers); [footage] = the
 * day's record ({ folders: [{ employeeId }], files: [{ artist }], links: [{ addedByName }] }). → employee ids.
 */
export const defaultCreditIds = (team = [], footage = {}) => {
  const picked = rawArtistIds(team, footage);
  return picked.length ? picked : team.filter((m) => isId(m.id)).map((m) => m.id);
};

/**
 * The day's artists whose raw files are in: a folder of hers with files in it (files carry the artist's name — Artist → Month → Bride),
 * or a link she handed in. An empty folder (her upload page opened, nothing sent) does not count. → employee ids, the team's order.
 */
export const rawArtistIds = (team = [], footage = {}) => {
  const names = new Set(
    [...(footage?.files ?? []).map((f) => f.artist), ...(footage?.links ?? []).filter((l) => l.source !== 'dropbox').map((l) => l.addedByName)]
      .map((x) => String(x ?? '').trim().toLowerCase())
      .filter(Boolean),
  );
  // a folder's artist name as the folder has it (the booking's name for her when it was made)
  const withFiles = new Set((footage?.folders ?? []).filter((f) => names.has(String(f.artist ?? '').trim().toLowerCase())).map((f) => idOf(f.employeeId)).filter(Boolean));
  return team.filter((m) => isId(m.id) && (withFiles.has(m.id) || names.has(String(m.name ?? '').trim().toLowerCase()))).map((m) => m.id);
};

/**
 * The artists the head ticked → ids of the day's team ([allowed]); anyone else is refused. [toPortfolio] on needs at least one.
 * → { ok, value: ids } or { ok: false, message }.
 */
export const cleanCreditIds = (raw, allowed = [], { toPortfolio = true } = {}) => {
  const ok = new Set(allowed.map(idOf));
  const ids = [...new Set((Array.isArray(raw) ? raw : []).map((x) => idOf(x?.employeeId ?? x?.id ?? x)).filter(Boolean))];
  if (ids.some((id) => !ok.has(id))) return { ok: false, message: 'Only the artists who worked that day can be ticked.' };
  if (toPortfolio && !ids.length) return { ok: false, message: 'Tick at least one artist — or switch off "Show in artist portfolio".' };
  return { ok: true, value: ids };
};

/**
 * May [who] do [action] on [edit]? [who] = { memberId (their team member), userId, head (a Marketing Admin / Manager, or admin) }.
 * → { ok: true, status } (where it goes) or { ok: false, message, code }.
 *   start   — its editor (or a head): to_edit / changes → editing
 *   version — its editor (or a head) sends the file: any open state → in_review
 *   approve / send_back — a head, never on an edit they made or a version they sent: in_review → approved / changes
 *   reopen  — a head takes an approved edit back (it leaves the portfolio) → changes
 *   cancel  — a head drops an edit not approved → cancelled
 */
export const editStep = (edit, action, who = {}) => {
  const no = (message, code = 409) => ({ ok: false, message, code });
  const status = edit?.status;
  if (status === 'cancelled') return no('This edit was cancelled.');
  const mine = !!who.memberId && idOf(edit?.editorMemberId) === idOf(who.memberId);
  const may = mine || !!who.head;
  switch (action) {
    case 'start':
      if (!may) return no('Only its editor or the Marketing head can start this edit.', 403);
      if (!['to_edit', 'changes'].includes(status)) return no(status === 'editing' ? 'It is already being edited.' : `It is ${STATUS_LABEL[status]?.toLowerCase() ?? status}.`);
      return { ok: true, status: 'editing' };
    case 'version':
      if (!may) return no('Only its editor or the Marketing head can send the edited file.', 403);
      if (status === 'approved') return no('It is approved. The Marketing head can reopen it first.');
      return { ok: true, status: 'in_review' };
    case 'approve':
    case 'send_back': {
      if (!who.head) return no('Only the Marketing Admin or Manager can approve or send back an edit.', 403);
      if (mine) return no('You edited this one — another Marketing head decides.', 403);
      if (status !== 'in_review') return no(status === 'approved' ? 'It is already approved.' : 'There is no edited file waiting for review.');
      const last = (edit?.versions ?? [])[(edit?.versions ?? []).length - 1];
      if (action === 'approve' && who.userId && last?.by && idOf(last.by) === idOf(who.userId)) return no('You sent this file — another Marketing head approves it.', 403);
      return { ok: true, status: action === 'approve' ? 'approved' : 'changes' };
    }
    case 'reopen':
      if (!who.head) return no('Only the Marketing Admin or Manager can reopen an edit.', 403);
      if (status !== 'approved') return no('Only an approved edit can be reopened.');
      return { ok: true, status: 'changes' };
    case 'cancel':
      if (!who.head) return no('Only the Marketing Admin or Manager can cancel an edit.', 403);
      if (status === 'approved') return no('It is approved — reopen it first, or keep it.');
      return { ok: true, status: 'cancelled' };
    default:
      return no('Unknown action.', 400);
  }
};

/** A send-back: at least one known reason and a note of 5–500 characters (the editor must know what to change). */
export const cleanSendBack = (body = {}) => {
  const known = new Set(EDIT_REASONS.map((r) => r.key));
  const reasons = [...new Set((Array.isArray(body.reasons) ? body.reasons : []).map((r) => String(r ?? '').trim()))].filter((r) => known.has(r));
  if (!reasons.length) return { ok: false, message: 'Pick at least one reason.' };
  const note = String(body.note ?? '').trim();
  if (note.length < 5) return { ok: false, message: 'Write what to change (a few words at least).' };
  if (note.length > MAX_NOTE) return { ok: false, message: `Keep the note under ${MAX_NOTE} characters.` };
  return { ok: true, value: { reasons, note } };
};

/** The day's footage state from its jobs: none (or all cancelled) → null (as it was); any open → 'in_edit'; all done → 'edited'. */
export const footageStatusOf = (jobs = []) => {
  const live = jobs.filter((j) => j.status !== 'cancelled');
  if (!live.length) return null;
  return live.some((j) => OPEN_STATUSES.includes(j.status)) ? 'in_edit' : 'edited';
};

/** The day's jobs counted for the Footage card. */
export const jobsSummary = (jobs = [], today = '') => {
  const live = jobs.filter((j) => j.status !== 'cancelled');
  return {
    total: live.length,
    toEdit: live.filter((j) => ['to_edit', 'editing', 'changes'].includes(j.status)).length,
    inReview: live.filter((j) => j.status === 'in_review').length,
    approved: live.filter((j) => j.status === 'approved').length,
    late: live.filter((j) => OPEN_STATUSES.includes(j.status) && j.dueDate && today && j.dueDate < today).length,
    editors: [...new Set(live.map((j) => j.editorName).filter(Boolean))],
  };
};

const clean = (s, max) => String(s ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** The edited file's name in Dropbox: "Amina K 10 Dec 27 · Reel 1 v2 · Shahala.mp4" ([work]: utils/workFootage.js fileLabel). */
export const versionFileName = ({ work = '', title, version, editor, ext }) => `${[work, `${clean(title, 60) || 'Edit'} v${version}`, clean(editor, 40)].filter(Boolean).join(' · ')}.${clean(ext, 8) || 'mp4'}`;

/** Its name in the gallery: the bride's name and the job ("Amina K · Reel 1"). */
export const galleryTitle = (edit, client) => [String(client ?? '').trim(), edit?.title ?? ''].filter(Boolean).join(' · ').slice(0, 120);

/** A version's file must be what the job makes: a video for a reel / teaser / film / story, a photo for a photo. */
export const mediaFits = (output, mediaType) => !WORK_OUTPUTS[output] || WORK_OUTPUTS[output].media === mediaType;

// ── the notices ─────────────────────────────────────────────────────────────
// the editors' page (app: Marketing → My Edits); with ?edit= it opens that job
export const EDITS_LINK = '/marketing/edits';
export const editLink = (id) => (id ? `${EDITS_LINK}?edit=${id}` : EDITS_LINK);
const work = (w) => [w?.client, w?.bookingNumber ? `#${w.bookingNumber}` : ''].filter(Boolean).join(' ');
export const assignedNotice = ({ edit, w }) => ({
  title: `New edit for you: ${edit.title}`,
  body: `${edit.title} of ${work(w)}${edit.dueDate ? `, due ${edit.dueDate}` : ''}. The raw files are on the job — download, edit and upload it.`,
});
export const reviewNotice = ({ edit, w, who }) => ({ title: `${edit.title} is ready to review`, body: `${who || 'The editor'} sent ${edit.title} of ${work(w)}.` });
export const changesNotice = ({ edit, w, who, note }) => ({ title: `Changes asked on ${edit.title}`, body: `${who || 'The Marketing head'} sent back ${edit.title} of ${work(w)}${note ? `: ${note}` : '.'}` });
export const approvedNotice = ({ edit, w, who, toPortfolio }) => ({
  title: `${edit.title} approved`,
  body: `${who || 'The Marketing head'} approved ${edit.title} of ${work(w)}${toPortfolio ? ' — it is in the artists\' portfolio.' : '.'}`,
});
