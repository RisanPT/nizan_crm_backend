// A marketing shoot booked as a WORK and its SHOOT PLAN are one shoot in two halves (2026-12-17) — the pure rules. An influencer
// collaboration links the same way (2026-12-17), but only when someone picks or makes its plan: many are only makeup the influencer posts
// on their own account, so it gets no draft of its own (a marketing shoot always has its plan).
//  • The WORK (a booking whose work type is "Marketing shoot" or "Influencer collaboration", utils/workType.js) is what operations run on: the day, time and place,
//    the artists (allocation, vehicle, artist pay). It is charged nothing; its cost is marketing cost.
//  • The SHOOT PLAN (MarketingShoot, Marketing's Shoot Planner) is the content: brief, outputs, talent, Marketing's crew, its own costs
//    (Finance Head approval), edits, posting and results.
// They point at each other (Booking.shootId ↔ MarketingShoot.bookingId — services/shootWork.js keeps them so). The work decides the day,
// time and place (the plan's are locked to it); the work's artists are the plan's makeup crew; cancelling either cancels both; the work
// done ticks the plan's production. A plan linked to a CLIENT work (a bride's shoot during her paid work) is not touched by any of this.
import { istDay } from './marketingTeamStats.js';
import { bookingDays } from './marketingPortfolioStats.js';
import { workTypeOf } from './workType.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const lc = (v) => String(v ?? '').trim().toLowerCase();
const IST = 5.5 * 3600 * 1000;

/** A work that is off: cancelled, rejected or lost (a postponed one is still coming). */
export const DEAD_WORK = new Set(['cancelled', 'canceled', 'rejected', 'lost']);

/** The work types a shoot plan can follow. */
export const SHOOT_WORK_TYPES = ['marketing_shoot', 'influencer'];
export const isShootWorkType = (t) => SHOOT_WORK_TYPES.includes(workTypeOf(t));
/** A work a shoot plan can follow: a marketing shoot or an influencer collaboration. */
export const isShootWork = (b) => !!b && isShootWorkType(b.workType);
/** A marketing shoot — always has its plan (a draft is made when none is picked). */
export const isMarketingShootWork = (b) => !!b && workTypeOf(b.workType) === 'marketing_shoot';
export const isDeadWork = (b) => DEAD_WORK.has(lc(b?.status));
/** A shoot work that is on — the one a plan follows. */
export const isLiveShootWork = (b) => isShootWork(b) && !isDeadWork(b);

/**
 * The booking leads its plan (day, time, place copied onto the plan, which keeps them locked): an influencer collaboration that is on.
 * A Marketing shoot is the other way round — the SHOOT leads its makeup booking (services/shootMakeup.js), which keeps them locked.
 */
export const bookingLeads = (b) => !!b && workTypeOf(b.workType) === 'influencer' && !isDeadWork(b);

/** How a work is named in notices: "A marketing shoot work" / "An influencer collaboration". */
export const workNoun = (b) => (workTypeOf(b?.workType) === 'influencer' ? 'An influencer collaboration' : 'A marketing shoot work');
/** How its shoot is named, with its article: "A marketing shoot" / "An influencer shoot". */
export const shootNoun = (b) => (workTypeOf(b?.workType) === 'influencer' ? 'An influencer shoot' : 'A marketing shoot');

const istTime = (d) => {
  if (!d) return '';
  const t = new Date(d).getTime();
  return Number.isNaN(t) ? '' : new Date(t + IST).toISOString().slice(11, 16);
};

/** The artists on a work — on the booking and on its packages, never the driver — each once, in order. → [{ employeeId, name, roleType }] */
export const workArtists = (b) => {
  const out = new Map();
  const add = (list) => {
    for (const st of list ?? []) {
      const id = idOf(st?.employeeId);
      if (!id || lc(st.roleType) === 'driver' || out.has(id)) continue;
      out.set(id, { employeeId: id, name: String(st.artistName ?? st.name ?? '').trim(), roleType: lc(st.roleType) });
    }
  };
  add(b?.assignedStaff);
  for (const it of b?.bookingItems ?? []) add(it?.assignedStaff);
  return [...out.values()];
};

/** Where a work is: its address (one line), else its district. */
const placeOf = (b) => String(b?.address ?? '').replace(/\s+/g, ' ').trim().slice(0, 160) || String(b?.district ?? '').trim().slice(0, 160);

/**
 * What a plan takes from its work → { day, startTime, endTime, location, artists }. The time only when the work's time is decided (no
 * package says "time not fixed"); an empty part leaves the plan's own.
 */
export const workFacts = (b) => {
  const timeOpen = (b?.bookingItems ?? []).some((it) => it?.timeNotFixed === true);
  return {
    day: bookingDays(b)[0] ?? (b?.bookingDate ? istDay(b.bookingDate) : null),
    startTime: timeOpen ? '' : istTime(b?.serviceStart),
    endTime: timeOpen ? '' : istTime(b?.serviceEnd),
    location: placeOf(b),
    artists: workArtists(b),
  };
};

/**
 * The plan's crew with its work's artists: Marketing's own lines stay as typed; a line that names one of the work's artists (typed or
 * from the work) becomes the work's line; an artist who left the work leaves the crew.
 */
export const crewWithWork = (crew = [], artists = []) => {
  const ids = new Set(artists.map((a) => a.employeeId));
  const own = crew
    .filter((c) => !c.fromWork && !(c.employeeId && !c.memberId && ids.has(idOf(c.employeeId))))
    .map((c) => ({ memberId: c.memberId ?? null, employeeId: c.employeeId ?? null, name: c.name ?? '', role: c.role ?? '' }));
  const fromWork = artists.map((a) => ({ memberId: null, employeeId: a.employeeId, name: a.name || 'Artist', role: a.roleType === 'assistant' ? 'Makeup Assistant' : 'Makeup Artist', fromWork: true }));
  return [...own, ...fromWork];
};

/** Two crews the same (who, role, from the work) — so a plan is saved only when its crew really changed. */
export const sameCrew = (a = [], b = []) => {
  const key = (c) => [idOf(c.memberId), idOf(c.employeeId), c.name ?? '', c.role ?? '', c.fromWork ? 1 : 0].join('|');
  return a.length === b.length && a.every((c, i) => key(c) === key(b[i]));
};

/** The plan's day, time and place that differ from its work → { shootDate?, startTime?, endTime?, location? }. */
export const planChangesFromWork = (shoot, facts) => {
  const out = {};
  if (facts.day && facts.day !== shoot.shootDate) out.shootDate = facts.day;
  if (facts.startTime && facts.startTime !== (shoot.startTime ?? '')) out.startTime = facts.startTime;
  if (facts.endTime && facts.endTime !== (shoot.endTime ?? '')) out.endTime = facts.endTime;
  if (facts.location && facts.location !== (shoot.location ?? '')) out.location = facts.location;
  return out;
};

const LOCKED = [
  ['shootDate', 'day'],
  ['startTime', 'time'],
  ['endTime', 'time'],
  ['location', 'place'],
];

/**
 * An edit of a plan linked to a live shoot work that would change its day, time or place (they come from the work) → the
 * message, else null. [fields] = the cleaned edit (a part left out is not changed).
 */
export const lockedEditMessage = (shoot, fields, work) => {
  if (!bookingLeads(work)) return null;
  const parts = [...new Set(LOCKED.filter(([k]) => fields[k] !== undefined && String(fields[k] ?? '') !== String(shoot[k] ?? '')).map(([, w]) => w))];
  if (!parts.length) return null;
  const words = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return `This shoot's ${words} come${parts.length === 1 ? 's' : ''} from its work ${work.bookingNumber || ''} — change ${parts.length === 1 ? 'it' : 'them'} on the booking.`.replace('  ', ' ');
};

/** A new plan made from its work (Marketing finishes it): title, brand, day, time, place and the artists as crew. */
export const draftPlanFromWork = (b, brand = 'main') => {
  const f = workFacts(b);
  const name = String(b?.customerName ?? '').trim();
  const service = String(b?.service ?? '').trim();
  const influencer = workTypeOf(b?.workType) === 'influencer';
  return {
    title: ([name, service].filter(Boolean).join(' · ') || (influencer ? 'Influencer collaboration' : 'Marketing shoot')).slice(0, 200),
    brand: brand === 'kerala' ? 'kerala' : 'main',
    category: influencer ? 'Influencer collab' : 'Marketing shoot',
    shootType: 'Full Shoot',
    status: 'planned',
    shootDate: f.day,
    startTime: f.startTime,
    endTime: f.endTime,
    location: f.location,
    crew: crewWithWork([], f.artists),
    // an older marketing-shoot booking with no plan: its makeup is the booking's — from now on the shoot leads it
    ...(influencer
      ? {}
      : {
          makeup: {
            needed: true,
            packageIds: [...new Set((b?.bookingItems ?? []).map((i) => idOf(i.packageId)).filter(Boolean))],
            districtId: b?.districtId ?? null,
            pincode: String(b?.pincode ?? '').replace(/\D/g, '').slice(0, 6),
            startTime: f.startTime,
            endTime: f.endTime,
          },
        }),
  };
};

/**
 * What a work's state does to its plan: 'cancel' (the work is off), 'produced' (the work was done — production ticked), or null. A plan
 * already completed or cancelled is left alone.
 */
export const planStepForWork = (shoot, b) => {
  if (!shoot || ['completed', 'cancelled'].includes(shoot.status)) return null;
  if (isDeadWork(b)) return 'cancel';
  if (lc(b?.status) === 'completed' && !shoot.autoDone?.production) return 'produced';
  return null;
};

/** How a plan is named to people: its number and title ("SH-0042 · Saree editorial"). */
export const planLabel = (s) => [s?.code, s?.title].filter(Boolean).join(' · ') || 'the shoot plan';

// ── A Marketing shoot's makeup (2026-12-17): the shoot leads its makeup booking (services/shootMakeup.js) ──

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const OID = /^[a-f\d]{24}$/i;

/**
 * The Makeup part of a shoot edit → { value } (undefined = not sent: unchanged) or { error }. Makeup needed takes one package or more
 * (up to 6); the district prices them and places the work for the Artist Head; the times are the makeup's ('' = the shoot's).
 */
export const makeupInput = (raw) => {
  if (raw === undefined) return { value: undefined };
  if (raw === null || raw === false) return { value: { needed: false, packageIds: [], districtId: null, pincode: '', startTime: '', endTime: '' } };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { error: 'The makeup could not be read.' };
  const packageIds = [...new Set((Array.isArray(raw.packageIds) ? raw.packageIds : []).map((x) => String(x?._id ?? x ?? '').trim()).filter(Boolean))];
  if (packageIds.some((id) => !OID.test(id))) return { error: 'A makeup package was not found.' };
  if (packageIds.length > 6) return { error: 'Up to 6 makeup packages on one shoot.' };
  const districtId = String(raw.districtId ?? '').trim();
  if (districtId && !OID.test(districtId)) return { error: 'That district was not found.' };
  const pincode = String(raw.pincode ?? '').replace(/\s/g, '');
  if (pincode && !/^\d{6}$/.test(pincode)) return { error: 'The pincode is 6 digits.' };
  const startTime = String(raw.startTime ?? '').trim();
  const endTime = String(raw.endTime ?? '').trim();
  if ((startTime && !HHMM.test(startTime)) || (endTime && !HHMM.test(endTime))) return { error: 'Makeup times are HH:mm.' };
  if (startTime && endTime && endTime <= startTime) return { error: 'The makeup has to end after it starts.' };
  const needed = raw.needed === true;
  if (needed && !packageIds.length) return { error: 'Pick the makeup package(s), or turn Makeup off.' };
  return { value: { needed, packageIds, districtId: districtId || null, pincode, startTime, endTime } };
};

const addMinutes = (t, n) => {
  const [h, m] = t.split(':').map(Number);
  const x = Math.min(h * 60 + m + n, 23 * 60 + 59);
  return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`;
};

/** How long makeup runs when no end is given. */
export const MAKEUP_MINUTES = 120;

/** The makeup's time → { start, end }: its own start, else the shoot's; its own end, else two hours on. ('' both = no time yet.) */
export const makeupTimes = (shoot) => {
  const m = shoot?.makeup ?? {};
  const start = m.startTime || shoot?.startTime || '';
  if (!start) return { start: '', end: '' };
  const end = m.endTime && m.endTime > start ? m.endTime : addMinutes(start, MAKEUP_MINUTES);
  return { start, end };
};

/** A completed work is left as it is. */
const isDoneWork = (b) => lc(b?.status) === 'completed';

/**
 * What a shoot's makeup booking needs now → 'create' | 'update' | 'cancel' | 'none'. Makeup is booked while it is needed and the shoot
 * is on (not cancelled) and dated; a completed shoot, or a completed booking, is left alone. [b] = the booking the shoot names (or null);
 * one that is not a Marketing shoot (a client's or an influencer's work the shoot covers) is never touched here.
 */
export const makeupStep = (shoot, b) => {
  if (!shoot || shoot.status === 'completed') return 'none';
  if (b && !isMarketingShootWork(b)) return 'none';
  if (b && isDoneWork(b)) return 'none';
  const live = !!b && !isDeadWork(b);
  const want = !!shoot.makeup?.needed && !!shoot.shootDate && shoot.status !== 'cancelled';
  if (want) return live ? 'update' : 'create';
  return live ? 'cancel' : 'none';
};

/** The name a shoot's makeup booking carries everywhere (calendar, lists, Work Profit): "SH-0042 · Saree editorial". */
export const makeupBookingName = (shoot) => [shoot?.code, String(shoot?.title ?? '').trim()].filter(Boolean).join(' · ').slice(0, 200) || 'Marketing shoot';

const listWords = (parts) => (parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);
const hhmm = (v) => {
  const m = /^\s*(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap]\.?m\.?)?\s*$/i.exec(String(v ?? ''));
  if (!m) return String(v ?? '').trim();
  let h = Number(m[1]) % 24;
  if (m[3]) h = (h % 12) + (/^p/i.test(m[3]) ? 12 : 0);
  return `${String(h).padStart(2, '0')}:${m[2]}`;
};
const itemPackages = (b) => (b?.bookingItems ?? []).map((i) => idOf(i.packageId)).join('|');
const itemTimes = (b) => (b?.bookingItems ?? []).map((i) => `${hhmm(i.startTime)}-${hhmm(i.endTime)}`).join('|');
const days = (b) => bookingDays(b).join('|');

/**
 * An edit of a Marketing shoot's makeup booking (Manage Booking) that changes what its shoot decides — the day, time, place, packages,
 * work type, or cancelling / postponing it → the message (they are changed in Marketing → Shoot Planner); null when only the rest
 * changed (artists, vehicle, notes) or it is completed. [before] / [after] = the booking before and after the edit (plain objects).
 */
export const shootOwnedEditMessage = (before, after) => {
  if (!isMarketingShootWork(before) || !before?.shootId || isDeadWork(before) || isDoneWork(before)) return null;
  const parts = [];
  if (workTypeOf(after?.workType) !== 'marketing_shoot') parts.push('work type');
  if (days(before) !== days(after)) parts.push('day');
  if (itemTimes(before) !== itemTimes(after)) parts.push('time');
  if (placeOf(before) !== placeOf(after)) parts.push('place');
  if (itemPackages(before) !== itemPackages(after)) parts.push('packages');
  if (isDeadWork(after) || lc(after?.status) === 'postponed') parts.push(lc(after?.status) === 'postponed' ? 'postponing' : 'cancelling');
  if (!parts.length) return null;
  const name = String(before.customerName ?? '').trim() || 'This work';
  return `${name} is a Marketing shoot — its ${listWords(parts)} ${parts.length === 1 && !['packages'].includes(parts[0]) ? 'is' : 'are'} changed in Marketing → Shoot Planner. Here: artists, vehicle and notes.`;
};

/** Said when a booking is made, or turned into, a Marketing shoot outside Marketing. */
export const MARKETING_SHOOT_FROM_PLANNER = 'A Marketing shoot is made in Marketing → Shoot Planner (its Makeup part books the artists) — not here.';
