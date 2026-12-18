// A shoot's EDIT JOBS — each planned output ("3 reels · 4 stills") becomes its own edit: who edits it, by when, every version, and the
// review that approves it or sends it back (2026-12-17, "complete automation of portfolio management"). Pure: no database, no clock
// (`today` is passed in). The service (services/shootEdits.js) reads and writes; the controller (controllers/shootEditController.js)
// checks the person.
//
//  • planEdits: the planned counts decide the rows — "Reel 1…3". More planned → rows added; fewer → the extra rows are cancelled, but
//    only while nobody has started them (a started edit is never thrown away by a change of plan).
//  • pickEditor: the shoot's crew member whose role says "edit" first; else the team's editor with the fewest open edits; else nobody
//    (the manager is told to choose).
//  • nextStatus: what each action may do from each state. Approving and sending back is a reviewer's (a Marketing Manager or the
//    Creative Director), and never on an edit they made themselves.
import { SEND_BACK_REASONS } from './portfolioSubmission.js';

export const EDIT_STATUSES = ['to_edit', 'editing', 'in_review', 'changes', 'approved', 'cancelled'];
export const OPEN_STATUSES = ['to_edit', 'editing', 'in_review', 'changes'];
export const STATUS_LABEL = { to_edit: 'To edit', editing: 'Editing', in_review: 'In review', changes: 'Changes asked', approved: 'Approved', cancelled: 'Cancelled' };
export const EDIT_REASONS = SEND_BACK_REASONS;
export const MAX_VERSIONS = 20;
export const MAX_EDIT_NOTE = 500;

// each planned output: its label for "Reel 1", and the gallery asset an approved edit becomes (utils/marketingPortfolioStats.js
// outputKeyOf reads it back: a still tagged "story" is a story frame, a design is a sales deck)
export const OUTPUT_EDIT = {
  reels: { one: 'Reel', kind: 'reel', media: 'video', tags: [] },
  stills: { one: 'Still', kind: 'still', media: 'image', tags: [] },
  films: { one: 'Film', kind: 'film', media: 'video', tags: [] },
  carousels: { one: 'Carousel', kind: 'carousel', media: 'image', tags: [] },
  storyFrames: { one: 'Story', kind: 'still', media: 'image', tags: ['story'] },
  decks: { one: 'Deck', kind: 'design', media: 'design', tags: [] },
};
export const OUTPUT_ORDER = Object.keys(OUTPUT_EDIT);
// a shoot may plan many stills; edits are made for at most this many of each output (the rest is counted, not tracked one by one)
export const MAX_EDITS_PER_OUTPUT = 40;

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const num = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.floor(Number(v))) : 0);
const addDays = (day, n) => {
  const d = new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5);
  return d.toISOString().slice(0, 10);
};

/** "Reel 1", "Story 3". */
export const editTitle = (output, n) => `${OUTPUT_EDIT[output]?.one ?? 'Output'} ${n}`;

/**
 * The planned counts against the edits there are → what to make and what to cancel.
 * [edits] = the shoot's edit rows ({ _id, output, n, status }). Cancelled rows are not counted (a row that comes back is made again,
 * reusing a cancelled row of that number when there is one — `revive`).
 * [delivered] = per output, the finished outputs the shoot already has WITHOUT an edit (assets added by hand, posts linked to it):
 * those numbers need no edit (audit CP-1, 2026-12-17 — an older shoot's delivered reels were made into new edit jobs).
 * [makeNew] = false → nothing is made or brought back (a completed shoot, or one whose edits are not run here); untouched extras
 * are still cancelled.
 */
export const planEdits = (planned = {}, edits = [], { delivered = {}, makeNew = true } = {}) => {
  const create = [];
  const cancel = [];
  const revive = [];
  for (const output of OUTPUT_ORDER) {
    const want = Math.min(num(planned?.[output]), MAX_EDITS_PER_OUTPUT);
    const done = Math.min(num(delivered?.[output]), want);
    const rows = edits.filter((e) => e.output === output);
    const live = rows.filter((e) => e.status !== 'cancelled');
    const liveNs = new Set(live.map((e) => e.n));
    // numbers after the delivered ones, up to the plan, that have no live row: bring back a cancelled one of that number, else make it
    if (makeNew) {
      for (let n = done + 1; n <= want; n += 1) {
        if (liveNs.has(n)) continue;
        const old = rows.find((e) => e.n === n && e.status === 'cancelled');
        if (old) revive.push(idOf(old));
        else create.push({ output, n, title: editTitle(output, n) });
      }
    }
    // live rows above the plan (or covered by an output delivered without an edit): cancelled only while untouched
    for (const e of live) if ((e.n > want || e.n <= done) && e.status === 'to_edit' && !(e.versions ?? []).length) cancel.push(idOf(e));
  }
  return { create, cancel, revive };
};

/** An editor's role: "Video Editor", "Editor", "Editing Head"… */
export const isEditorRole = (role) => /edit/i.test(String(role ?? ''));

/**
 * Who should edit: [crew] = the shoot's crew lines ({ memberId, role }); [members] = the active team ({ id, name, roleName });
 * [openCounts] = Map(memberId → open edits). → { memberId, name } or null.
 */
export const pickEditor = ({ crew = [], members = [], openCounts = new Map() } = {}) => {
  const active = new Map(members.map((m) => [idOf(m.id ?? m._id), m]));
  const onCrew = crew.find((c) => c.memberId && isEditorRole(c.role) && active.has(idOf(c.memberId)));
  if (onCrew) {
    const m = active.get(idOf(onCrew.memberId));
    return { memberId: idOf(onCrew.memberId), name: m.name ?? onCrew.name ?? '' };
  }
  const editors = members.filter((m) => isEditorRole(m.roleName));
  if (!editors.length) return null;
  const load = (m) => openCounts.get(idOf(m.id ?? m._id)) ?? 0;
  const best = [...editors].sort((a, b) => load(a) - load(b) || String(a.name ?? '').localeCompare(String(b.name ?? '')))[0];
  return { memberId: idOf(best.id ?? best._id), name: best.name ?? '' };
};

/** When the edits are due: the shoot's post-production milestone day, else [days] after the shoot (never before the shoot). */
export const dueFor = (shoot, days = 3) => {
  const post = (shoot?.milestones ?? []).find((m) => m.key === 'post_production')?.date;
  const day = shoot?.shootDate ?? null;
  if (post && (!day || post >= day)) return post;
  return day ? addDays(day, days) : null;
};

/** Late: still open and its day has passed. */
export const isLate = (edit, today) => OPEN_STATUSES.includes(edit?.status) && !!edit?.dueDate && edit.dueDate < today;

/**
 * May [who] do [action] on [edit]? [who] = { memberId, userId, reviewer (a Marketing Manager / the Creative Director / admin) }.
 * → { ok: true, status } (the state it goes to) or { ok: false, message, code }.
 *   start   — its editor (or a reviewer) starts it: to_edit / changes → editing
 *   version — its editor (or a reviewer) sends a file: to_edit / editing / changes / in_review → in_review
 *   approve / send_back — a reviewer, never the edit's own editor: in_review → approved / changes. Approving also needs the version
 *             to be someone else's: a reviewer who sent the version waiting never approves it (audit CP-2)
 *   reopen  — a reviewer takes an approved edit back to changes
 *   cancel  — a reviewer drops an edit the shoot no longer needs (any state but approved): → cancelled (audit CP-5)
 */
export const nextStatus = (edit, action, who = {}) => {
  const no = (message, code = 409) => ({ ok: false, message, code });
  const status = edit?.status;
  if (status === 'cancelled') return no('This edit was cancelled — the shoot no longer plans it.');
  const mine = !!who.memberId && idOf(edit?.editorMemberId) === idOf(who.memberId);
  const may = mine || !!who.reviewer;
  switch (action) {
    case 'start':
      if (!may) return no('Only its editor or a reviewer can start this edit.', 403);
      if (!['to_edit', 'changes'].includes(status)) return no(status === 'editing' ? 'It is already being edited.' : `It is ${STATUS_LABEL[status]?.toLowerCase() ?? status}.`);
      return { ok: true, status: 'editing' };
    case 'version':
      if (!may) return no('Only its editor or a reviewer can send a version.', 403);
      if (status === 'approved') return no('It is approved. A reviewer can reopen it first.');
      return { ok: true, status: 'in_review' };
    case 'approve':
    case 'send_back': {
      if (!who.reviewer) return no('Only a Marketing Manager or the Creative Director can review an edit.', 403);
      if (mine) return no('You edited this one — another reviewer decides.', 403);
      if (status !== 'in_review') return no(status === 'approved' ? 'It is already approved.' : 'There is no version waiting for review.');
      const last = (edit?.versions ?? [])[(edit?.versions ?? []).length - 1];
      if (action === 'approve' && who.userId && last?.by && idOf(last.by) === idOf(who.userId)) return no('You sent this version — another reviewer approves it.', 403);
      return { ok: true, status: action === 'approve' ? 'approved' : 'changes' };
    }
    case 'reopen':
      if (!who.reviewer) return no('Only a Marketing Manager or the Creative Director can reopen an edit.', 403);
      if (status !== 'approved') return no('Only an approved edit can be reopened.');
      return { ok: true, status: 'changes' };
    case 'cancel':
      if (!who.reviewer) return no('Only a Marketing Manager or the Creative Director can cancel an edit.', 403);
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
  if (note.length > MAX_EDIT_NOTE) return { ok: false, message: `Keep the note under ${MAX_EDIT_NOTE} characters.` };
  return { ok: true, value: { reasons, note } };
};

/** A version sent as a link: a Dropbox or Google Drive link only (like work footage), with an optional note. */
export const cleanVersionLink = (body = {}) => {
  const url = String(body.url ?? '').trim();
  let u;
  try {
    u = new URL(url);
  } catch {
    return { ok: false, message: 'Paste the Dropbox (or Google Drive) link of the edit.' };
  }
  if (u.protocol !== 'https:') return { ok: false, message: 'The link must start with https://' };
  const host = u.hostname.toLowerCase();
  if (!/(^|\.)dropbox\.com$|(^|\.)dropboxusercontent\.com$|(^|\.)drive\.google\.com$|(^|\.)docs\.google\.com$/.test(host)) return { ok: false, message: 'Only Dropbox or Google Drive links are accepted.' };
  const note = String(body.note ?? '').trim();
  if (note.length > MAX_EDIT_NOTE) return { ok: false, message: `Keep the note under ${MAX_EDIT_NOTE} characters.` };
  const fileName = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? '').slice(0, 200);
  return { ok: true, value: { url, note, fileName } };
};

/** A manager's change of an edit: its brief, editor, due day. Only what is sent is changed. */
export const cleanEditPatch = (body = {}) => {
  const out = {};
  if (body.dueDate !== undefined) {
    if (body.dueDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(String(body.dueDate))) return { ok: false, message: 'The due date must be YYYY-MM-DD.' };
    out.dueDate = body.dueDate ?? null;
  }
  if (body.editorMemberId !== undefined) out.editorMemberId = body.editorMemberId ? String(body.editorMemberId) : null;
  if (body.title !== undefined) {
    const t = String(body.title ?? '').trim();
    if (!t || t.length > 120) return { ok: false, message: 'Give the edit a name of up to 120 characters.' };
    out.title = t;
  }
  if (body.brief !== undefined) {
    const b = body.brief ?? {};
    const text = (v, max) => String(v ?? '').trim().slice(0, max);
    out.brief = {
      notes: text(b.notes, 1000),
      length: text(b.length, 40),
      format: text(b.format, 40),
      musicRef: text(b.musicRef, 300),
      frameKeys: [...new Set((Array.isArray(b.frameKeys) ? b.frameKeys : []).map((k) => String(k ?? '').trim()).filter(Boolean))].slice(0, 40),
    };
  }
  // who it shows (the shoot's talent lines by key; [] = everyone on the shoot) — its rights are the narrowest of theirs
  if (body.talentKeys !== undefined) {
    if (!Array.isArray(body.talentKeys)) return { ok: false, message: 'Tick who is in it.' };
    out.talentKeys = [...new Set(body.talentKeys.map((k) => String(k ?? '').trim()).filter((k) => /^t\d{1,3}$/.test(k)))].slice(0, 30);
  }
  return { ok: true, value: out };
};

/** The edits of a shoot in a sentence's worth: { total, approved, open, late, started } (cancelled ones do not count). */
export const editsSummary = (edits = [], today = '') => {
  const live = edits.filter((e) => e.status !== 'cancelled');
  return {
    total: live.length,
    approved: live.filter((e) => e.status === 'approved').length,
    inReview: live.filter((e) => e.status === 'in_review').length,
    open: live.filter((e) => OPEN_STATUSES.includes(e.status)).length,
    late: today ? live.filter((e) => isLate(e, today)).length : 0,
    started: live.filter((e) => e.status !== 'to_edit' || (e.versions ?? []).length > 0).length,
  };
};

/** The gallery asset an approved edit becomes (MarketingAsset fields; the shoot gives brand). */
export const assetForEdit = (edit, shoot, version) => {
  const o = OUTPUT_EDIT[edit.output] ?? OUTPUT_EDIT.reels;
  return {
    title: `${edit.title} · ${shoot?.title ?? ''}`.slice(0, 200),
    brand: shoot?.brand ?? 'main',
    kind: o.kind,
    media: o.media,
    stage: 'approved',
    isFinal: true,
    url: version?.url ?? '',
    tags: o.tags,
    shootId: shoot?._id ?? edit.shootId,
    bookingId: shoot?.bookingId ?? null,
  };
};

// ── the notices' words ────────────────────────────────────────────────────────
export const EDITS_LINK = '/marketing/portfolio?tab=editing';
export const assignedNotice = ({ edit, shoot }) => ({
  title: `New edit: ${edit.title} · ${shoot?.title ?? ''}`.slice(0, 140),
  body: `You are editing ${edit.title} of "${shoot?.title ?? 'the shoot'}"${edit.dueDate ? `, due ${edit.dueDate}` : ''}.`,
});
export const reviewNotice = ({ edit, shoot, who }) => ({
  title: `Edit to review: ${edit.title} · ${shoot?.title ?? ''}`.slice(0, 140),
  body: `${who || 'The editor'} sent version ${(edit.versions ?? []).length} of ${edit.title}.`,
});
export const changesNotice = ({ edit, shoot, who, note }) => ({
  title: `Changes asked: ${edit.title} · ${shoot?.title ?? ''}`.slice(0, 140),
  body: `${who || 'The reviewer'}: ${note}`.slice(0, 300),
});
export const approvedEditNotice = ({ edit, shoot, who }) => ({
  title: `Approved: ${edit.title} · ${shoot?.title ?? ''}`.slice(0, 140),
  body: `${who || 'The reviewer'} approved ${edit.title}. It is in the gallery and ready to post.`,
});
export const unassignedNotice = ({ shoot, count }) => ({
  title: `Choose an editor: ${shoot?.title ?? 'a shoot'}`.slice(0, 140),
  body: `${count} edit${count === 1 ? '' : 's'} of this shoot ${count === 1 ? 'has' : 'have'} no editor yet — choose one in the shoot's Edits tab.`,
});
