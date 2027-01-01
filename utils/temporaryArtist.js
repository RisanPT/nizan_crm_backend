// THE TEMPORARY ARTIST LOGIN (2026-12-28, the owner: "the app login they assigned work"; pure — tests/temporaryArtist.test.js).
//
// An outside / season artist gets an `artist` login with an END DATE (User.accessExpiresAt, the driver's temporary login's own field).
// With it she sees her own works and nothing else:
//   • her work days: the client's name and phone, the place, the map, the times, the team, the outfit and the instructions;
//   • Start Trip → … → Finish Work for them.
// Never: prices, payments, other artists' works, other clients, leads, reports, staff records, expenses — and she adds no bills.
//
// Hiding buttons is not enough (a permanent artist's login can read every booking on the server), so the rule is an ALLOW-LIST applied in
// `protect` (middleware/temporaryArtistGuard.js): what is not listed here is refused, a new route included.
// A permanent artist login (no end date) and a driver's temporary login are not touched by any of this.

import { packagesOf } from './galleryWorks.js';
import { dayCompleted, workOnArtistDay } from './myWorks.js';

const lc = (v) => String(v ?? '').trim().toLowerCase();
const text = (v) => String(v ?? '').trim();
const idOf = (s) => (s?.employeeId ? String(s.employeeId._id ?? s.employeeId) : '');

/** A temporary artist login: the artist role with an end date. */
export const isTemporaryArtist = (user) => lc(user?.role) === 'artist' && Boolean(user?.accessExpiresAt);

// ── who may give one, to whom ────────────────────────────────────────────────

/** Who gives, renews and ends a temporary artist login: admin, manager, HR and CRM (the owner, 2026-12-28). */
export const ARTIST_LOGIN_ROLES = ['admin', 'manager', 'hr', 'crm', 'crm_manager'];
export const mayGiveArtistLogin = (user) => ARTIST_LOGIN_ROLES.includes(lc(user?.role));

/** Why this staff record cannot have one ('' = it can). */
export const artistLoginBlock = (employee) => {
  if (!employee) return 'Staff member not found.';
  if (!['artist', 'assistant'].includes(lc(employee.artistRole))) return 'A temporary artist login is only for an artist or an assistant.';
  if (lc(employee.employmentStatus) === 'exited') return 'This person has left. A login cannot be given.';
  if (lc(employee.status) === 'inactive') return 'This person is Inactive. Make them Active first, then give the login.';
  return '';
};

/**
 * May the login id be used for [employeeId]? [byId] = the account that already has that id (or null), [mine] = this artist's own
 * artist account (or null). A permanent login is never turned into a temporary one, and nobody else's account is taken over.
 * → { ok: true } | { error }
 */
export const canUseArtistAccount = ({ byId = null, mine = null, employeeId }) => {
  if (mine && !mine.accessExpiresAt) return { error: 'This artist already has a normal login. A temporary one is not needed.' };
  if (byId) {
    const owner = byId.employeeId ? String(byId.employeeId) : '';
    if (lc(byId.role) !== 'artist') return { error: `That login already belongs to a ${text(byId.role) || 'staff'} account. Use a different mobile number or email.` };
    if (!owner || owner !== String(employeeId)) return { error: 'That login already belongs to someone else. Use a different mobile number or email.' };
  }
  return { ok: true };
};

// ── what it may ask the server for ───────────────────────────────────────────

const ID = '[a-f0-9]{24}';
/// The WHOLE list. `clean` names what is taken out of the answer before it leaves.
const ALLOW = [
  { method: 'GET', re: /^\/api\/auth\/me$/ },
  { method: 'GET', re: /^\/api\/bookings\/my-works$/, clean: 'my-works' },
  { method: 'GET', re: /^\/api\/bookings\/next-work$/ },
  { method: 'GET', re: new RegExp(`^/api/work-visits/booking/${ID}$`) },
  { method: 'POST', re: /^\/api\/work-visits\/start$/ },
  { method: 'POST', re: new RegExp(`^/api/work-visits/${ID}/(arrival-whatsapp|arrival|bypass|complete|review-whatsapp|close)$`) },
];

const pathOf = (url) => String(url ?? '').split('?')[0].replace(/\/+$/, '').toLowerCase() || '/';

/** What to do with this request from a temporary artist login: { ok: true, clean } or { ok: false, status, code, message }. */
export const temporaryArtistVerdict = (method, url) => {
  const m = String(method ?? 'GET').toUpperCase();
  const path = pathOf(url);
  const rule = ALLOW.find((r) => r.method === m && r.re.test(path));
  if (rule) return { ok: true, clean: rule.clean ?? '' };
  return { ok: false, status: 403, code: 'TEMP_ARTIST_ONLY_OWN_WORKS', message: 'This temporary login shows only your own works.' };
};

// ── what her works look like ─────────────────────────────────────────────────

const plain = (v) => (v && typeof v.toObject === 'function' ? v.toObject() : v);
const mapOf = (m, key) => text(!m ? '' : typeof m.get === 'function' ? m.get(key) : m[key]);
const HAS_OWN_DETAIL = ['travelMode', 'travelTime', 'requiredRoomDetail', 'staffInstructions', 'internalRemarks', 'outfitDetails', 'mapUrl'];

/** The package lines of [day] that [employeeId] is on (all of the day's lines when she is on none); [] for a booking without lines. */
const herLines = (booking, employeeId, day) => {
  const items = Array.isArray(booking.bookingItems) ? booking.bookingItems : [];
  if (!items.length) return [];
  const pk = packagesOf(booking);
  const onDay = items.map((_, i) => i).filter((i) => pk[i].days.includes(day));
  const mine = onDay.filter((i) => (pk[i].staff ?? []).some((s) => s && s.roleType !== 'driver' && idOf(s) === String(employeeId)));
  return (mine.length ? mine : onDay).map((i) => items[i]);
};

/** Who works [day] with her: the artists of that day's packages, the lead first, each once (no drivers) — as galleryWorks dayTeamOf. */
const dayStaff = (booking, day) => {
  const pk = packagesOf(booking);
  const key = (s) => idOf(s) || `n:${lc(s?.artistName)}`;
  const placed = new Set(pk.flatMap((p) => p.staff ?? []).map(key));
  const loose = (booking.assignedStaff ?? []).filter((s) => !placed.has(key(s)));
  const out = new Map();
  for (const s of [...pk.filter((p) => p.days.includes(day)).flatMap((p) => p.staff ?? []), ...loose]) {
    if (!s || s.roleType === 'driver') continue;
    const had = out.get(key(s));
    if (!had || (had.roleType !== 'lead' && s.roleType === 'lead')) out.set(key(s), s);
  }
  return [...out.values()].sort((a, b) => Number(b.roleType === 'lead') - Number(a.roleType === 'lead'));
};

/// Extras of her work as names only: what to do and for how many, never the amount.
const extrasOf = (lists) =>
  lists.flatMap((l) => l ?? []).filter((a) => text(a?.service)).map((a) => ({ service: text(a.service), persons: Math.max(1, Number(a.persons) || 1), amount: 0 }));

/**
 * [booking] as a temporary artist gets it for one work day: a NEW object holding only the fields below — that day's own work (its
 * service, time, status, map, outfit, notes), the client's name and phone, the place and the day's team (names, not their numbers).
 * No price, advance, discount, email, office note, other day or other artist's package is ever copied.
 */
export const workForTemporaryArtist = (source, employeeId, day) => {
  const b = plain(source) ?? {};
  const onDay = workOnArtistDay(b, employeeId, day) ?? b;
  const items = Array.isArray(b.bookingItems) ? b.bookingItems : [];
  const lines = herLines(b, employeeId, day);
  const line = lines[0] ?? null;
  // as the app does (Booking.forArtistDay): with several packages, details kept per package are the package's own
  const own = items.length > 1 && line && items.some((it) => HAS_OWN_DETAIL.some((k) => text(it?.[k])));
  const detail = (k) => (own ? text(line[k]) : text(b[k]));
  const team = dayStaff(b, day);
  return {
    _id: b._id,
    bookingNumber: text(b.bookingNumber),
    customerName: text(b.customerName),
    phone: text(b.phone),
    secondaryContact: text(b.secondaryContact),
    address: text(b.address),
    pincode: text(b.pincode),
    region: text(b.region),
    district: text(b.district),
    culture: text(b.culture),
    workType: b.workType || 'client',
    service: [...new Set(lines.map((l) => text(l.service)).filter(Boolean))].join(' + ') || text(b.service),
    eventSlot: text(line?.eventSlot) || text(b.eventSlot),
    status: dayCompleted(b, employeeId, day) ? 'completed' : text(line?.status) || text(b.status),
    bookingDate: onDay.serviceStart ?? b.bookingDate,
    selectedDates: [day],
    serviceStart: onDay.serviceStart,
    serviceEnd: onDay.serviceEnd,
    mapUrl: text(line?.mapUrl) || mapOf(b.dateMaps, day) || text(b.mapUrl),
    outfitDetails: detail('outfitDetails'),
    referenceImages: (b.referenceImages ?? []).map(text).filter(Boolean),
    requiredRoomDetail: detail('requiredRoomDetail'),
    staffInstructions: detail('staffInstructions'),
    travelMode: detail('travelMode'),
    travelTime: detail('travelTime'),
    travelDistanceKm: Number((own ? line : b).travelDistanceKm) || 0,
    addons: extrasOf([b.addons, ...(items.length > 1 ? lines.map((l) => l.addons) : [])]),
    captureStaffDetails: text(b.captureStaffDetails),
    // the office person to call, and the code her driver asks for
    pocName: text(b.pocName),
    pocPhone: text(b.pocPhone),
    driverName: text(b.driverName),
    artistTripOtp: text(b.artistTripOtp),
    artistOtpVerifiedAt: b.artistOtpVerifiedAt ?? null,
    assignedStaff: team.map((s) => ({
      employeeId: idOf(s) || null,
      artistName: text(s.artistName),
      role: text(s.role),
      roleType: text(s.roleType),
      works: idOf(s) === String(employeeId) ? s.works ?? [] : [],
    })),
  };
};

/** The My Works answer for a temporary artist: each row's booking as [workForTemporaryArtist], and no booking value. */
export const cleanMyWorks = (body, user) => {
  if (!body || !Array.isArray(body.items)) return body;
  const me = user?.employeeId ? String(user.employeeId) : '';
  const summary = { ...(body.summary ?? {}) };
  delete summary.bookingValue;
  return { ...body, items: body.items.map((r) => ({
    ...r,
    booking: workForTemporaryArtist(r.booking, me, r.day),
    // names, not their numbers, as the team
    associates: (r.associates ?? []).map((a) => ({ name: text(a.name), phone: '', parts: a.parts ?? [] })),
  })), summary };
};
