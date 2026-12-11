// WHO DID WHICH PART of a finished work (2026-12-09; the user: "the portfolio is collaborative, focusing only on the makeup artist — we
// need individual portfolios like the saree drapist's and the hair portfolio of assistants"; chose "tag each video by part").
//
// A photo / video of the gallery is credited PART BY PART: credits = [{ employeeId, part }], part = makeup | hair | draping, or '' =
// "on the team, part not set" (an assistant nobody has told the app about yet keeps her credit, as before). artistIds stays the people
// in it, so every older read keeps working. Each person's portfolio is then the parts she did; the gallery filters by part.
//
// Where a part comes from, in order (guessParts): what Operations typed as her role on that work ("Hair", "Draping"), her skills
// (Employee.skills), her specialisation / works text ("Hair And Saree"), the lead → makeup. The Creative Director sees the guess and
// changes it while adding. Pure — tests/workParts.test.js.
import { ROLE_TOKENS } from './tempStaffNames.js';

/** The most people one post / photo / video is credited to (utils/postCredit.js re-exports it). */
export const MAX_CREDITED = 12;
export const PARTS = ['makeup', 'hair', 'draping'];
export const PART_LABELS = { makeup: 'Makeup', hair: 'Hair', draping: 'Saree draping' };

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const ID = /^[a-f\d]{24}$/i;
const ROLE_TO_PART = { 'Saree draping': 'draping', Makeup: 'makeup', Hair: 'hair' };
// role words that say nothing about the part
const GENERIC_ROLE = /^(lead\s*artist|lead|artist|assistant|associate|team\s*member|helper|staff|driver|mua\s*artist)$/i;

/** The parts named in free text ("Hair", "Saree draping", "MUA", "Hair And Saree") → in PARTS order, each once. */
export const partsInText = (text) => {
  const found = new Set();
  const words = String(text ?? '')
    .replace(/make\s*-?\s*up/gi, 'makeup')
    .split(/[^\p{L}]+/u)
    .filter(Boolean);
  for (const w of words) {
    const hit = ROLE_TOKENS.find(([re]) => re.test(w));
    if (hit) found.add(ROLE_TO_PART[hit[1]]);
    else if (/^hair\w*$/i.test(w)) found.add('hair');
  }
  return PARTS.filter((p) => found.has(p));
};

/** Skills from a request → { ok, value } (known parts, each once, in PARTS order). */
export const cleanSkills = (raw) => {
  if (raw == null) return { ok: true, value: [] };
  if (!Array.isArray(raw)) return { ok: false, message: 'Choose the skills from the list.' };
  const list = raw.map((s) => String(s ?? '').trim().toLowerCase());
  if (list.some((s) => !PARTS.includes(s))) return { ok: false, message: 'Skills are Makeup, Hair and Saree draping.' };
  return { ok: true, value: PARTS.filter((p) => list.includes(p)) };
};

/** One of several parts for a person: the lead's makeup, else the first that is not makeup (an assistant), else the first. */
const pickOne = (parts, roleType) => {
  if (!parts.length) return [];
  if (parts.length === 1) return parts;
  if (roleType === 'lead' && parts.includes('makeup')) return ['makeup'];
  const other = parts.find((p) => p !== 'makeup');
  return [other ?? parts[0]];
};

/**
 * The part(s) [member] most likely did on a work → [] when nothing says. [member] = a team member (utils/workReview.js teamOfBooking:
 * roleType, hints = [the role typed on the work, her specialisation, her works]); [skills] = her Employee.skills.
 */
export const guessParts = (member, skills = []) => {
  const [typed = '', ...rest] = member?.hints ?? [];
  // 1. what Operations typed as her role on this work — "Hair / Draping" is two parts she did
  if (typed && !GENERIC_ROLE.test(String(typed).trim())) {
    const parts = partsInText(typed);
    if (parts.length) return parts;
  }
  // 2. her skills · 3. her specialisation / works text
  const known = (skills ?? []).filter((s) => PARTS.includes(s));
  if (known.length) return pickOne(known, member?.roleType);
  const said = partsInText(rest.join(' '));
  if (said.length) return pickOne(said, member?.roleType);
  // 4. the lead does the makeup
  return member?.roleType === 'lead' ? ['makeup'] : [];
};

/** The credits a work's [team] gets when nobody picks: each person's guessed part(s), '' when nothing says. Only people with an id. */
export const creditsFromTeam = (team, skillsById = new Map()) => {
  const out = [];
  for (const m of team ?? []) {
    if (!m?.id) continue;
    const parts = guessParts(m, skillsById.get(m.id) ?? []);
    for (const part of parts.length ? parts : ['']) out.push({ employeeId: m.id, part });
  }
  return tidy(out);
};

/** Each (person, part) once; a person's '' dropped when she has a real part. */
const tidy = (list) => {
  const seen = new Set();
  const real = new Set(list.filter((c) => c.part).map((c) => c.employeeId));
  const out = [];
  for (const c of list) {
    if (!c.part && real.has(c.employeeId)) continue;
    const k = `${c.employeeId}|${c.part}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(c);
  }
  return out;
};

/**
 * Credits picked by the Creative Director → { ok, value: [{ employeeId, part }] } or { ok: false, message }. Everyone must be on the
 * work's team ([teamIds]) or in [extraAllowed] (someone who did a part but is not on the booking, checked by the caller).
 */
export const cleanCredits = (raw, { teamIds = [], extraAllowed = [] } = {}) => {
  if (!Array.isArray(raw)) return { ok: false, message: 'Say who did each part.' };
  const allowed = new Set([...teamIds, ...extraAllowed].map(idOf));
  const list = [];
  for (const c of raw) {
    const employeeId = idOf(c?.employeeId ?? c?.id);
    const part = String(c?.part ?? '').trim().toLowerCase();
    if (!ID.test(employeeId)) return { ok: false, message: 'Someone in the credits was not found.' };
    if (part && !PARTS.includes(part)) return { ok: false, message: 'Parts are Makeup, Hair and Saree draping.' };
    if (!allowed.has(employeeId)) return { ok: false, message: 'Someone in the credits is not on that work.' };
    list.push({ employeeId, part });
  }
  const value = tidy(list);
  if (!value.length) return { ok: false, message: 'Credit at least one person.' };
  if (value.length > MAX_CREDITED) return { ok: false, message: `Credit at most ${MAX_CREDITED}.` };
  return { ok: true, value };
};

/** The people in [credits], each once, in order. */
export const creditIds = (credits) => [...new Set((credits ?? []).map((c) => idOf(c.employeeId)).filter(Boolean))];

/**
 * The credits of a post as they stand: the ones kept for people still on it (artistIds), and for anyone credited another way (the
 * post editor, older records — artistIds only) a part from her skills; a part not set is her skill too (one skill → it, else '').
 */
export const effectiveCredits = (doc, skillsById = new Map()) => {
  const ids = (doc?.artistIds ?? []).map(idOf).filter(Boolean);
  const on = new Set(ids);
  const oneSkill = (id) => {
    const skills = (skillsById.get(id) ?? []).filter((s) => PARTS.includes(s));
    return skills.length === 1 ? skills[0] : '';
  };
  // a part not set is her one skill, when she has one
  const kept = (doc?.credits ?? []).map((c) => ({ employeeId: idOf(c.employeeId), part: c.part || oneSkill(idOf(c.employeeId)) })).filter((c) => on.has(c.employeeId));
  const has = new Set(kept.map((c) => c.employeeId));
  for (const id of ids) if (!has.has(id)) kept.push({ employeeId: id, part: oneSkill(id) });
  return tidy(kept);
};

/** The parts [employeeId] did on a post (by its effective credits): [] = not on it, [''] = on it, part not set. */
export const partsOf = (credits, employeeId) => credits.filter((c) => c.employeeId === idOf(employeeId)).map((c) => c.part);
