// THE BRIDE'S TEAM — who does what for one bride (the CRM report's "Other points", 2026-12-14): her trial artist, makeup artist, saree
// drapist and hair stylist, each marked team or outsource. Shown on the bride record (the booking) and on her client card, list row and
// calendar entry, so nobody opens the record to see it.
//
// It is worked out from the allocation, never typed twice: the people on the booking (the whole booking and each package) and the
// trial's artists. Which part each one does comes from utils/workParts.js guessParts (what Operations typed as her role, her skills, her
// specialisation, the lead → makeup). The CRM may say otherwise for a part (Booking.brideRecord.parts): that list then wins — only people
// on the booking can be named. Allocation changes show at once, because nothing is copied. Pure — tests/brideTeam.test.js.
import { PARTS, guessParts } from './workParts.js';
import { teamOfBooking } from './workReview.js';

export const BRIDE_PARTS = PARTS; // makeup · hair · draping
export const BRIDE_PART_LABELS = { trial: 'Trial artist', makeup: 'Makeup artist', hair: 'Hair stylist', draping: 'Saree drapist' };

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const ID = /^[a-f\d]{24}$/i;

/** Is this person an outside artist? Her employee record (an associate, or type outsource), else what the assignment kept. */
export const isOutsource = (emp, staff) => Boolean(emp?.isAssociate) || emp?.type === 'outsource' || staff?.type === 'outsource';

const person = (id, name, emp, staff) => ({ id, name: String(emp?.name ?? name ?? '').trim() || String(name ?? '').trim(), outsource: isOutsource(emp, staff) });

/** The assignment records of a booking by employee id (the first one met), so a person's "type" is known. */
const staffById = (booking) => {
  const out = new Map();
  for (const s of [...(booking?.assignedStaff ?? []), ...(booking?.bookingItems ?? []).flatMap((it) => it?.assignedStaff ?? [])]) {
    const id = idOf(s?.employeeId);
    if (id && !out.has(id)) out.set(id, s);
  }
  return out;
};

/**
 * The trial whose artist the bride had: the trials linked to her booking, else hers by phone — the latest one that was not cancelled
 * (a postponed one still counts until it is redone), else the latest of all. [trials] = Trial docs (trialDate, status, assignedStaff).
 */
export const trialOfBride = (trials) => {
  const list = [...(trials ?? [])].sort((a, b) => String(b?.trialDate ?? '').localeCompare(String(a?.trialDate ?? '')) || String(b?.createdAt ?? '').localeCompare(String(a?.createdAt ?? '')));
  return list.find((t) => String(t?.status ?? '').toLowerCase() !== 'cancelled') ?? list[0] ?? null;
};

/**
 * The bride's team → { trial, makeup, hair, draping, others, set } — each a list of { id, name, outsource } (`others` = on the booking,
 * part not known); `set` = the parts the CRM chose by hand. [employees] = Map(id → { name, skills, isAssociate, type }); [trial] = the
 * trial of [trialOfBride] (or null).
 */
export const brideTeamOf = (booking, { employees = new Map(), trial = null } = {}) => {
  const staff = staffById(booking);
  const team = teamOfBooking(booking); // drivers left out, the lead first
  const out = { trial: [], makeup: [], hair: [], draping: [], others: [], set: [] };
  const placed = new Set();
  const overrides = booking?.brideRecord?.parts ?? {};
  for (const part of BRIDE_PARTS) {
    const chosen = overrides?.[part];
    if (!Array.isArray(chosen)) continue;
    out.set.push(part);
    for (const raw of chosen) {
      const id = idOf(raw);
      const m = team.find((t) => t.id === id);
      if (!m) continue; // no longer on the booking: the allocation wins
      out[part].push(person(id, m.name, employees.get(id), staff.get(id)));
      placed.add(id);
    }
  }
  for (const m of team) {
    // a part the CRM set is hers to say; the person's other parts are still guessed
    const emp = m.id ? employees.get(m.id) : null;
    const parts = guessParts(m, emp?.skills ?? []).filter((p) => !out.set.includes(p));
    if (parts.length) {
      for (const p of parts) if (!out[p].some((x) => (m.id ? x.id === m.id : x.name === m.name))) out[p].push(person(m.id, m.name, emp, staff.get(m.id)));
      placed.add(m.id || m.name);
    } else if (!placed.has(m.id || m.name)) {
      out.others.push(person(m.id, m.name, emp, staff.get(m.id)));
    }
  }
  // someone the CRM placed by hand is not also "part not known"
  out.others = out.others.filter((o) => !placed.has(o.id || o.name));
  for (const s of trial?.assignedStaff ?? []) {
    if (!s || s.roleType === 'driver') continue;
    const id = idOf(s.employeeId);
    const name = String(s.artistName ?? '').trim();
    if (!name && !id) continue;
    if (out.trial.some((x) => (id ? x.id === id : x.name === name))) continue;
    out.trial.push(person(id, name, id ? employees.get(id) : null, s));
  }
  return out;
};

/** The people the CRM may name for a part: everyone on the booking (drivers left out), each once. → [{ id, name, outsource }] */
export const teamChoices = (booking, employees = new Map()) => {
  const staff = staffById(booking);
  return teamOfBooking(booking)
    .filter((m) => m.id)
    .map((m) => person(m.id, m.name, employees.get(m.id), staff.get(m.id)));
};

/** "Trial Asha · Makeup Riya · Hair Sana (outsource)" — the one line of a card, list row or calendar entry. '' when nobody is known. */
export const teamLine = (team) => {
  if (!team) return '';
  const names = (list) => list.map((p) => `${p.name}${p.outsource ? ' (outsource)' : ''}`).join(', ');
  const bits = [];
  for (const [k, label] of [['trial', 'Trial'], ['makeup', 'Makeup'], ['hair', 'Hair'], ['draping', 'Draping'], ['others', 'Also']]) {
    if (team[k]?.length) bits.push(`${label} ${names(team[k])}`);
  }
  return bits.join(' · ');
};

// ── what the CRM types on the bride record ─────────────────────────────────────────────────────────────────────────────────────────

const LINK = /^https?:\/\/\S+$/i;
const cleanLink = (v, label) => {
  const s = String(v ?? '').trim();
  if (!s) return { ok: true, value: '' };
  if (s.length > 500) return { ok: false, message: `The ${label} is too long.` };
  if (!LINK.test(s)) return { ok: false, message: `The ${label} must be a web link (starting with http:// or https://).` };
  return { ok: true, value: s };
};

/** "@asha.bride", "asha.bride" or an instagram.com link → "asha.bride"; '' stays ''. → { ok, value } | { ok: false, message } */
export const cleanInstagram = (v) => {
  let s = String(v ?? '').trim();
  if (!s) return { ok: true, value: '' };
  const m = /instagram\.com\/([^/?#\s]+)/i.exec(s);
  if (m) s = m[1];
  s = s.replace(/^@+/, '');
  if (!/^[a-z0-9._]{1,30}$/i.test(s)) return { ok: false, message: 'The Instagram ID has letters, numbers, dots and underscores only (up to 30).' };
  return { ok: true, value: s };
};

/**
 * What a person typed on the bride record → { ok, value: { instagramId?, outfitLink?, ornamentsLink?, parts? } } | { ok: false, message }.
 * Keys left out are not changed. parts = { makeup | hair | draping: [employee ids] | null } — null hands the part back to the allocation's
 * guess; everyone named must be on the booking ([teamIds]).
 */
export const cleanBrideRecord = (body = {}, { teamIds = [] } = {}) => {
  const value = {};
  if (body.instagramId !== undefined) {
    const r = cleanInstagram(body.instagramId);
    if (!r.ok) return r;
    value.instagramId = r.value;
  }
  for (const [k, label] of [['outfitLink', 'outfit link'], ['ornamentsLink', 'ornaments link']]) {
    if (body[k] === undefined) continue;
    const r = cleanLink(body[k], label);
    if (!r.ok) return r;
    value[k] = r.value;
  }
  if (body.parts !== undefined) {
    if (body.parts === null || typeof body.parts !== 'object' || Array.isArray(body.parts)) return { ok: false, message: 'Say who does each part.' };
    const allowed = new Set(teamIds.map(idOf));
    const parts = {};
    for (const [k, list] of Object.entries(body.parts)) {
      if (!BRIDE_PARTS.includes(k)) return { ok: false, message: 'The parts are makeup, hair and saree draping.' };
      if (list === null) {
        parts[k] = null;
        continue;
      }
      if (!Array.isArray(list) || list.length > 6) return { ok: false, message: 'Pick up to six people for a part.' };
      const ids = [...new Set(list.map(idOf))];
      if (ids.some((id) => !ID.test(id) || !allowed.has(id))) return { ok: false, message: 'Only people on this booking can be named — allocate them first.' };
      parts[k] = ids;
    }
    value.parts = parts;
  }
  return { ok: true, value };
};
