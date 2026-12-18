// Portfolio automation's switches, days and reminder rules (2026-12-17). Pure: no database, no clock. The tick that acts on them is
// services/portfolioAutomation.js; the settings record models/PortfolioAutomation.js.
//
// Every automation can be switched off in Portfolio Management → Setup. Nothing here deletes anything.

export const SWITCHES = [
  { key: 'autoAssignEditors', label: 'Give each planned output to an editor', on: true },
  { key: 'autoStatus', label: 'Move shoots on their own (shoot day, raw footage, edits)', on: true },
  { key: 'autoComplete', label: 'Complete a shoot when every output is posted', on: true },
  { key: 'reminders', label: 'Reminders (shoot tomorrow, raw footage, edits due, reviews waiting, not posted)', on: true },
  { key: 'dropboxFolders', label: 'Make each shoot\'s Dropbox folder and raw upload page', on: true },
  { key: 'dropboxPickup', label: 'Pick up raw footage and edits from Dropbox', on: true },
  { key: 'editorAccess', label: 'Add editors to the shoot folder (by their Dropbox email)', on: true },
  { key: 'finalCopies', label: 'Copy each approved edit to "03 Final"', on: true },
  // off until a manager has seen the dry run and said yes
  { key: 'keepCompanyCopies', label: 'Keep a company copy of every gallery video (pasted links)', on: false },
];
export const SWITCH_KEYS = SWITCHES.map((s) => s.key);
export const DEFAULTS = { editDays: 3, reviewWaitDays: 2, postByDays: 5, reminderAtMin: 9 * 60 + 30 };

const int = (v, min, max) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
};

/** The record as the rules read it: every switch and day filled with its default where not set. */
export const settingsOf = (doc = {}) => ({
  switches: Object.fromEntries(SWITCHES.map((s) => [s.key, typeof doc?.switches?.[s.key] === 'boolean' ? doc.switches[s.key] : s.on])),
  editDays: doc?.editDays ?? DEFAULTS.editDays,
  reviewWaitDays: doc?.reviewWaitDays ?? DEFAULTS.reviewWaitDays,
  postByDays: doc?.postByDays ?? DEFAULTS.postByDays,
  reminderAtMin: doc?.reminderAtMin ?? DEFAULTS.reminderAtMin,
  gatherStartedAt: doc?.gatherStartedAt ?? null,
  gatherStartedByName: doc?.gatherStartedByName ?? '',
});

/** A manager's change → the fields to save (only what is sent), or why not. */
export const cleanSettings = (body = {}) => {
  const out = {};
  if (body.switches !== undefined) {
    if (typeof body.switches !== 'object' || body.switches === null) return { ok: false, message: 'The switches are not readable.' };
    for (const [k, v] of Object.entries(body.switches)) {
      if (!SWITCH_KEYS.includes(k)) return { ok: false, message: `Unknown switch "${k}".` };
      if (typeof v !== 'boolean') return { ok: false, message: 'Each switch is on or off.' };
      out[`switches.${k}`] = v;
    }
  }
  for (const [k, min, max, label] of [
    ['editDays', 1, 30, 'Days to edit'],
    ['reviewWaitDays', 1, 14, 'Days a review may wait'],
    ['postByDays', 1, 30, 'Days to post'],
  ]) {
    if (body[k] === undefined) continue;
    const n = int(body[k], min, max);
    if (n === null) return { ok: false, message: `${label}: a whole number from ${min} to ${max}.` };
    out[k] = n;
  }
  if (body.reminderAt !== undefined) {
    const m = /^(\d{2}):(\d{2})$/.exec(String(body.reminderAt));
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return { ok: false, message: 'The reminder time must be HH:MM.' };
    out.reminderAtMin = Number(m[1]) * 60 + Number(m[2]);
  }
  return { ok: true, value: out };
};

const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);
const istDayOf = (d) => (d ? new Date(new Date(d).getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10) : '');

/**
 * Which reminders are due today, each once (its key is kept on the shoot / edit / asset once sent).
 *   shoots = [{ id, title, shootDate, status, costState, rawFiles, productionDone, reminded[] }]
 *   edits  = [{ id, title, shootTitle, status, dueDate, statusAt, editorMemberId, reminded[] }]
 *   assets = [{ id, title, shootTitle, approvedAt, posted, reminded[] }]   (approved final outputs of shoots)
 * → [{ on: 'shoot'|'edit'|'asset', id, key, kind, to: 'crew'|'creator_finance'|'crew_managers'|'editor'|'reviewers'|'marketing', title, body }]
 */
export const dueReminders = ({ today, shoots = [], edits = [], assets = [], settings = settingsOf() }) => {
  const out = [];
  const once = (row, key) => !(row.reminded ?? []).includes(key);
  for (const s of shoots) {
    if (['cancelled', 'completed'].includes(s.status)) continue;
    const until = daysBetween(today, s.shootDate);
    if (until === 1 && once(s, 'eve')) out.push({ on: 'shoot', id: s.id, key: 'eve', kind: 'shoot_tomorrow', to: 'crew', title: `Tomorrow: ${s.title}`, body: [s.callTime ? `Call ${s.callTime}` : '', s.location ? s.location : '', s.openChecklist ? `${s.openChecklist} checklist item${s.openChecklist === 1 ? '' : 's'} still open` : ''].filter(Boolean).join(' · ') || 'The shoot is tomorrow.' });
    if (until >= 0 && until <= 3 && ['pending', 'draft', 'returned', 'over'].includes(s.costState) && once(s, 'cost')) out.push({ on: 'shoot', id: s.id, key: 'cost', kind: 'cost_pending', to: 'creator_finance', title: `Cost not approved: ${s.title}`, body: `The shoot is on ${s.shootDate} and its cost is not approved — it cannot go into production.` });
    if (until <= -1 && !s.rawFiles && !s.productionDone && once(s, 'raw')) out.push({ on: 'shoot', id: s.id, key: 'raw', kind: 'raw_missing', to: 'crew_managers', title: `No raw footage yet: ${s.title}`, body: `The shoot was on ${s.shootDate}. Upload the camera files to its Raw folder (Portfolio Management → the shoot → Upload raw).` });
  }
  for (const e of edits) {
    if (!['to_edit', 'editing', 'changes', 'in_review'].includes(e.status)) continue;
    if (e.status !== 'in_review' && e.dueDate) {
      if (daysBetween(today, e.dueDate) === 1 && once(e, 'due')) out.push({ on: 'edit', id: e.id, key: 'due', kind: 'edit_due', to: 'editor', title: `Due tomorrow: ${e.title} · ${e.shootTitle}`, body: `${e.title} of "${e.shootTitle}" is due ${e.dueDate}.` });
      if (e.dueDate < today && once(e, `late:${e.dueDate}`)) out.push({ on: 'edit', id: e.id, key: `late:${e.dueDate}`, kind: 'edit_late', to: 'editor', title: `Late: ${e.title} · ${e.shootTitle}`, body: `${e.title} of "${e.shootTitle}" was due ${e.dueDate}.` });
    }
    if (e.status === 'in_review' && e.statusAt && daysBetween(istDayOf(e.statusAt), today) >= settings.reviewWaitDays && once(e, `wait:${istDayOf(e.statusAt)}`)) out.push({ on: 'edit', id: e.id, key: `wait:${istDayOf(e.statusAt)}`, kind: 'review_waiting', to: 'reviewers', title: `Waiting for review: ${e.title} · ${e.shootTitle}`, body: `${e.title} has waited ${daysBetween(istDayOf(e.statusAt), today)} days for a review.` });
  }
  for (const a of assets) {
    if (a.posted || !a.approvedAt) continue;
    if (daysBetween(istDayOf(a.approvedAt), today) >= settings.postByDays && once(a, 'post')) out.push({ on: 'asset', id: a.id, key: 'post', kind: 'not_posted', to: 'marketing', title: `Not posted yet: ${a.title}`, body: `Approved ${istDayOf(a.approvedAt)} and still not posted. Post it, or mark it "Not posting" (Ready to post).` });
  }
  return out;
};

/** The managers' daily digest of late edits ('' when none). */
export const lateDigest = (edits = [], today) => {
  const late = edits.filter((e) => ['to_edit', 'editing', 'changes'].includes(e.status) && e.dueDate && e.dueDate < today);
  if (!late.length) return null;
  const byEditor = new Map();
  for (const e of late) byEditor.set(e.editorName || 'No editor', [...(byEditor.get(e.editorName || 'No editor') ?? []), e]);
  return {
    title: `${late.length} late edit${late.length === 1 ? '' : 's'}`,
    body: [...byEditor.entries()].map(([who, list]) => `${who}: ${list.map((e) => `${e.title} (${e.shootTitle})`).join(', ')}`).join(' · ').slice(0, 600),
  };
};

export { addDays as _addDays };
