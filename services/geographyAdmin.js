/**
 * THE GEOGRAPHY SCREEN (2026-12-02): Zone › State › Region › District › Pincode as one tree with its numbers, a search across every
 * level and India Post's post offices, a list of things to fix, and the pincode list of a district — plus the checks that keep a place
 * in use from being deleted.
 *
 * Read-only except movePincodes / setPincodeStatus / addPincodes. Who may call what: routes/geographyRoutes.js (utils/geoAccess.js).
 */
import mongoose from 'mongoose';
import ArtistTeam from '../models/ArtistTeam.js';
import Booking from '../models/Booking.js';
import Competitor from '../models/Competitor.js';
import Department from '../models/Department.js';
import District from '../models/District.js';
import Employee from '../models/Employee.js';
import Lead from '../models/Lead.js';
import Package from '../models/Package.js';
import Pincode from '../models/Pincode.js';
import PincodeDirectory from '../models/PincodeDirectory.js';
import Region from '../models/Region.js';
import State from '../models/State.js';
import User from '../models/User.js';
import WebsiteEnquiry from '../models/WebsiteEnquiry.js';
import Zone from '../models/Zone.js';
import { fiscalYearOf } from '../utils/ceoBooks.js';
import { istDayKey } from '../utils/istDate.js';
import { districtKey, matchDistrict } from '../utils/pincodeLookup.js';
import { loadTeams } from './artistTeams.js';
import { officePlaceName } from './placeOfPincode.js';

const idOf = (v) => (v == null ? '' : String(v?._id ?? v));
const isId = (v) => mongoose.isValidObjectId(v) && String(v).length === 24;
const PIN = /^[1-9]\d{5}$/;
const DEAD_BOOKING = ['cancelled', 'rejected', 'Cancelled', 'Rejected'];
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export class GeoError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

// ── the period the booking / lead numbers cover ─────────────────────────────────────────────────────────────────────────────────────

/** 'fy' (this financial year, April–March, the default), '12m' (the last 12 months) or 'all'. Bookings and leads by the day they came in. */
export const periodOf = (key = 'fy', now = new Date()) => {
  if (key === 'all') return { key: 'all', from: null, to: null, label: 'All time' };
  if (key === '12m') return { key: '12m', from: new Date(now.getTime() - 365 * 86_400_000), to: now, label: 'Last 12 months' };
  const fy = fiscalYearOf(istDayKey(now));
  return { key: 'fy', from: new Date(`${fy.from}T00:00:00+05:30`), to: new Date(`${fy.to}T23:59:59.999+05:30`), label: `This financial year (${fy.label})` };
};
const createdIn = (p) => (p.from ? { createdAt: { $gte: p.from, $lte: p.to } } : {});

// ── the levels, loaded once ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const loadLevels = async () => {
  const [zones, states, regions, districts] = await Promise.all([
    Zone.find({}).select('name status').lean(),
    State.find({}).select('name status zone').lean(),
    Region.find({}).select('name status state').lean(),
    District.find({}).select('name status region').lean(),
  ]);
  const byName = (a, b) => String(a.name ?? '').localeCompare(String(b.name ?? ''), 'en', { sensitivity: 'base' });
  const L = {
    zones: zones.sort(byName),
    states: states.sort(byName),
    regions: regions.sort(byName),
    districts: districts.sort(byName),
  };
  L.zone = new Map(L.zones.map((x) => [idOf(x), x]));
  L.state = new Map(L.states.map((x) => [idOf(x), x]));
  L.region = new Map(L.regions.map((x) => [idOf(x), x]));
  L.district = new Map(L.districts.map((x) => [idOf(x), x]));
  return L;
};

/** Where a district sits: { districtId, regionId, stateId, zoneId } and the names "Kozhikkode › Kerala North › Kerala › South Zone". */
const pathOfDistrict = (L, districtId) => {
  const d = L.district.get(idOf(districtId));
  const r = d ? L.region.get(idOf(d.region)) : null;
  const s = r ? L.state.get(idOf(r.state)) : null;
  const z = s ? L.zone.get(idOf(s.zone)) : null;
  return {
    path: { districtId: d ? idOf(d) : '', regionId: r ? idOf(r) : '', stateId: s ? idOf(s) : '', zoneId: z ? idOf(z) : '' },
    line: [d?.name, r?.name, s?.name].filter(Boolean).join(' › '),
  };
};
const pathOf = (L, level, id) => {
  if (level === 'district') return pathOfDistrict(L, id);
  if (level === 'region') {
    const r = L.region.get(idOf(id));
    const s = r ? L.state.get(idOf(r.state)) : null;
    const z = s ? L.zone.get(idOf(s.zone)) : null;
    return { path: { districtId: '', regionId: r ? idOf(r) : '', stateId: s ? idOf(s) : '', zoneId: z ? idOf(z) : '' }, line: [r?.name, s?.name, z?.name].filter(Boolean).join(' › ') };
  }
  if (level === 'state') {
    const s = L.state.get(idOf(id));
    const z = s ? L.zone.get(idOf(s.zone)) : null;
    return { path: { districtId: '', regionId: '', stateId: s ? idOf(s) : '', zoneId: z ? idOf(z) : '' }, line: [s?.name, z?.name].filter(Boolean).join(' › ') };
  }
  return { path: { districtId: '', regionId: '', stateId: '', zoneId: L.zone.has(idOf(id)) ? idOf(id) : '' }, line: L.zone.get(idOf(id))?.name ?? '' };
};

/** Every pincode of our list → its district id (1–2 thousand rows: read whole). */
const pinDistricts = async () => new Map((await Pincode.find({}).select('code district').lean()).map((p) => [String(p.code), idOf(p.district)]));

/**
 * Bookings / leads per district: a record's pincode, when it is in our list, places it (the district Geography fixes for it, as the
 * artist allocation does); else its own district. → { by: Map(districtId → n), unplaced }
 */
const countByDistrict = async (Model, match, pins, L) => {
  const rows = await Model.aggregate([{ $match: match }, { $group: { _id: { p: '$pincode', d: '$districtId' }, n: { $sum: 1 } } }]);
  const by = new Map();
  let unplaced = 0;
  for (const r of rows) {
    // (a pincode whose district was deleted places nothing: the record's own district then)
    const fromPin = pins.get(String(r._id?.p ?? '').trim());
    const d = fromPin && L.district.has(fromPin) ? fromPin : idOf(r._id?.d);
    if (d && L.district.has(d)) by.set(d, (by.get(d) ?? 0) + r.n);
    else unplaced += r.n;
  }
  return { by, unplaced };
};

// ── the tree ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const sumOf = (list, key) => list.reduce((n, x) => n + (x.counts?.[key] ?? x[key] ?? 0), 0);

/**
 * The whole tree with its numbers. Levels whose parent is missing are listed under `unplaced` (to be put somewhere).
 * → { period, totals, zones: [{ id, name, status, counts, states: [{ …, regions: [{ …, teams, districts: [{ id, name, status, regionId,
 *     counts: { pincodes, activePincodes, bookings, leads }, teams, preferredBy }] }] }] }], unplaced: { states, regions, districts } }
 */
export const geoTree = async ({ period = 'fy' } = {}) => {
  const p = periodOf(period);
  const [L, pinAgg, pins, teams] = await Promise.all([
    loadLevels(),
    Pincode.aggregate([{ $group: { _id: { d: '$district', s: '$status' }, n: { $sum: 1 } } }]),
    pinDistricts(),
    loadTeams(),
  ]);
  const [bookings, leads] = await Promise.all([
    countByDistrict(Booking, { ...createdIn(p), status: { $nin: DEAD_BOOKING } }, pins, L),
    countByDistrict(Lead, createdIn(p), pins, L),
  ]);
  const pinCount = new Map();
  for (const r of pinAgg) {
    const d = idOf(r._id?.d);
    const c = pinCount.get(d) ?? { total: 0, active: 0 };
    c.total += r.n;
    if ((r._id?.s ?? 'active') === 'active') c.active += r.n;
    pinCount.set(d, c);
  }
  const teamsOfRegion = new Map();
  for (const t of teams) {
    if (!t.regionId) continue;
    const list = teamsOfRegion.get(t.regionId) ?? [];
    list.push({ id: t.id, name: t.name, lead: t.lead?.name ?? '' });
    teamsOfRegion.set(t.regionId, list);
  }

  const districtNode = (d) => {
    const id = idOf(d);
    const c = pinCount.get(id) ?? { total: 0, active: 0 };
    return {
      id,
      name: d.name ?? '',
      status: d.status ?? 'active',
      regionId: idOf(d.region),
      counts: { pincodes: c.total, activePincodes: c.active, bookings: bookings.by.get(id) ?? 0, leads: leads.by.get(id) ?? 0 },
      teams: teamsOfRegion.get(idOf(d.region)) ?? [],
      preferredBy: teams.filter((t) => (t.preferredDistrictIds ?? []).includes(id)).map((t) => t.name),
    };
  };
  const rollUp = (children, extra = {}) => ({
    pincodes: sumOf(children, 'pincodes'),
    activePincodes: sumOf(children, 'activePincodes'),
    bookings: sumOf(children, 'bookings'),
    leads: sumOf(children, 'leads'),
    ...extra,
  });
  const regionNode = (r) => {
    const districts = L.districts.filter((d) => idOf(d.region) === idOf(r)).map(districtNode);
    return { id: idOf(r), name: r.name ?? '', status: r.status ?? 'active', stateId: idOf(r.state), teams: teamsOfRegion.get(idOf(r)) ?? [], counts: rollUp(districts, { districts: districts.length }), districts };
  };
  const stateNode = (s) => {
    const regions = L.regions.filter((r) => idOf(r.state) === idOf(s)).map(regionNode);
    return { id: idOf(s), name: s.name ?? '', status: s.status ?? 'active', zoneId: idOf(s.zone), counts: rollUp(regions, { regions: regions.length, districts: sumOf(regions, 'districts') }), regions };
  };
  const zones = L.zones.map((z) => {
    const states = L.states.filter((s) => idOf(s.zone) === idOf(z)).map(stateNode);
    return { id: idOf(z), name: z.name ?? '', status: z.status ?? 'active', counts: rollUp(states, { states: states.length, regions: sumOf(states, 'regions'), districts: sumOf(states, 'districts') }), states };
  });
  const unplaced = {
    states: L.states.filter((s) => !L.zone.has(idOf(s.zone))).map(stateNode),
    regions: L.regions.filter((r) => !L.state.has(idOf(r.state))).map(regionNode),
    districts: L.districts.filter((d) => !L.region.has(idOf(d.region))).map(districtNode),
  };
  const orphanPins = [...pinCount.entries()].filter(([d]) => !L.district.has(d)).reduce((n, [, c]) => n + c.total, 0);
  return {
    period: { key: p.key, label: p.label, from: p.from, to: p.to },
    totals: {
      zones: L.zones.length,
      states: L.states.length,
      regions: L.regions.length,
      districts: L.districts.length,
      pincodes: [...pinCount.values()].reduce((n, c) => n + c.total, 0),
      activePincodes: [...pinCount.values()].reduce((n, c) => n + c.active, 0),
      pincodesWithoutDistrict: orphanPins,
      bookings: [...bookings.by.values()].reduce((n, x) => n + x, 0) + bookings.unplaced,
      leads: [...leads.by.values()].reduce((n, x) => n + x, 0) + leads.unplaced,
      unplacedBookings: bookings.unplaced,
      unplacedLeads: leads.unplaced,
      teams: teams.length,
      teamsWithoutRegion: teams.filter((t) => !t.regionId).length,
    },
    zones,
    unplaced,
  };
};

// ── one district's pincodes ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A district's pincodes, each with its India Post place: { items: [{ id, code, status, area, offices: ['Feroke', …] }], page, limit,
 * total, totalPages }. [q]: digits = a pincode starting with them; words = a post office's name.
 */
export const geoPincodes = async ({ districtId, q = '', status = '', page = 1, limit = 50 } = {}) => {
  if (!isId(districtId)) throw new GeoError(400, 'Choose a district.');
  const query = { district: districtId };
  if (status === 'active' || status === 'inactive') query.status = status;
  const text = String(q ?? '').trim().slice(0, 60);
  if (/^\d{1,6}$/.test(text)) query.code = { $regex: `^${text}` };
  else if (text.length >= 2) {
    const re = new RegExp(escapeRe(text), 'i');
    const codes = await PincodeDirectory.find({ $or: [{ area: re }, { 'offices.name': re }] }).distinct('code');
    query.code = { $in: codes };
  }
  const per = Math.min(200, Math.max(1, Number(limit) || 50));
  const at = Math.max(1, Number(page) || 1);
  const [rows, total] = await Promise.all([
    Pincode.find(query).select('code status').sort({ code: 1 }).skip((at - 1) * per).limit(per).lean(),
    Pincode.countDocuments(query),
  ]);
  const dir = new Map((await PincodeDirectory.find({ code: { $in: rows.map((r) => r.code) } }).select('code area offices.name').lean()).map((d) => [d.code, d]));
  return {
    items: rows.map((r) => {
      const d = dir.get(r.code);
      return { id: idOf(r), code: r.code, status: r.status ?? 'active', area: officePlaceName(d?.area ?? ''), offices: [...new Set((d?.offices ?? []).map((o) => officePlaceName(o.name)).filter(Boolean))] };
    }),
    page: at,
    limit: per,
    total,
    totalPages: Math.max(1, Math.ceil(total / per)),
  };
};

// ── search ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * One box for everything: a pincode (or its first digits), a post office ("Feroke"), a district, region, state or zone.
 * → { q, hits: [{ kind: 'pincode'|'district'|'region'|'state'|'zone', id, code, title, subtitle, path, inList, status, suggest }] }
 * A pincode that isn't in our list but India Post knows comes back with inList:false and the district it would go under (suggest).
 */
export const geoSearch = async (qIn) => {
  const q = String(qIn ?? '').trim().slice(0, 60);
  if (!q || (!/^\d+$/.test(q) && q.length < 2)) return { q, hits: [] };
  const L = await loadLevels();
  const hits = [];
  const pinHit = (row, dirRow, officeName = '') => {
    const { path, line } = pathOfDistrict(L, row.district);
    const area = officeName || officePlaceName(dirRow?.area ?? '');
    return { kind: 'pincode', id: idOf(row), code: row.code, title: area ? `${row.code} · ${area}` : row.code, subtitle: line || 'No district', path, inList: true, status: row.status ?? 'active', suggest: null };
  };
  const outsideHit = (d, officeName = '') => {
    const ours = matchDistrict(d.district, L.districts.filter((x) => x.status !== 'inactive'));
    const area = officeName || officePlaceName(d.area ?? '');
    return {
      kind: 'pincode', id: '', code: d.code, title: area ? `${d.code} · ${area}` : d.code,
      subtitle: `Not in our list — India Post: ${[d.district, d.state].filter(Boolean).join(', ')}`,
      path: ours ? pathOfDistrict(L, ours).path : null, inList: false, status: '',
      suggest: ours ? { districtId: idOf(ours), districtName: ours.name ?? '' } : null,
    };
  };

  if (/^\d{1,6}$/.test(q)) {
    const rows = await Pincode.find({ code: { $regex: `^${q}` } }).select('code district status').sort({ code: 1 }).limit(20).lean();
    const dir = new Map((await PincodeDirectory.find({ code: { $in: rows.map((r) => r.code) } }).select('code area').lean()).map((d) => [d.code, d]));
    for (const r of rows) hits.push(pinHit(r, dir.get(r.code)));
    if (q.length === 6 && !rows.length) {
      const d = await PincodeDirectory.findOne({ code: q }).select('code area district state').lean();
      if (d) hits.push(outsideHit(d));
    }
    return { q, hits };
  }

  const re = new RegExp(escapeRe(q), 'i');
  const key = districtKey(q);
  const named = (list, kind) =>
    list
      .filter((x) => re.test(x.name ?? '') || (kind === 'district' && key && districtKey(x.name) === key))
      .map((x) => {
        const { path, line } = pathOf(L, kind, x);
        return { kind, id: idOf(x), code: '', title: x.name ?? '', subtitle: line, path, inList: true, status: x.status ?? 'active', suggest: null };
      });
  hits.push(...named(L.districts, 'district'), ...named(L.regions, 'region'), ...named(L.states, 'state'), ...named(L.zones, 'zone'));

  // post offices: ours first, then (a few) India Post knows that aren't in our list
  const dirRows = await PincodeDirectory.find({ $or: [{ area: re }, { 'offices.name': re }] }).select('code area district state offices.name').limit(80).lean();
  const ours = new Map((await Pincode.find({ code: { $in: dirRows.map((d) => d.code) } }).select('code district status').lean()).map((r) => [r.code, r]));
  // the main post office's name when it matches, else the first office that does ("Feroke", not "Feroke Pettah")
  const officeOf = (d) => officePlaceName(re.test(d.area ?? '') ? d.area : (d.offices ?? []).map((o) => o.name).find((n) => re.test(n ?? '')) ?? d.area).replace(/\s+/g, ' ');
  const inList = dirRows.filter((d) => ours.has(d.code)).slice(0, 20).map((d) => pinHit(ours.get(d.code), d, officeOf(d)));
  const outside = dirRows.filter((d) => !ours.has(d.code)).slice(0, 5).map((d) => outsideHit(d, officeOf(d)));
  hits.push(...inList, ...outside);
  return { q, hits: hits.slice(0, 40) };
};

// ── things to fix ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The gaps that make places, prices or the artist allocation go wrong, most serious first. Only the ones found are returned.
 * → { problems: [{ key, severity: 'high'|'medium'|'low', title, detail, count, items: [{ kind, id, code, label, detail, path, suggest }] }] }
 */
export const geoProblems = async () => {
  const p = periodOf('12m');
  const [L, teams, pinRows] = await Promise.all([loadLevels(), loadTeams(), Pincode.find({}).select('code district status').lean()]);
  const problems = [];
  const add = (key, severity, title, detail, items, count = items.length) => {
    if (count > 0) problems.push({ key, severity, title, detail, count, items: items.slice(0, 300) }); // enough to fix a whole batch in one go
  };
  const item = (kind, x, detail = '') => {
    const { path, line } = pathOf(L, kind, x);
    return { kind, id: idOf(x), code: '', label: x.name ?? '', detail: detail || line, path, suggest: null };
  };
  const pinsOf = new Map();
  for (const r of pinRows) pinsOf.set(idOf(r.district), (pinsOf.get(idOf(r.district)) ?? 0) + 1);

  // the same district twice ("Kasargod" and "Kasaragod", "kannur" and "Kannur")
  const groups = new Map();
  for (const d of L.districts) {
    const k = districtKey(d.name);
    if (k) groups.set(k, [...(groups.get(k) ?? []), d]);
  }
  const dupes = [...groups.values()].filter((g) => g.length > 1);
  add(
    'duplicate_districts', 'high', 'The same district entered more than once',
    'Prices, leads and pincodes get split between the copies. Move the pincodes to one copy, then deactivate the other.',
    dupes.flatMap((g) => g.map((d) => item('district', d, `${pinsOf.get(idOf(d)) ?? 0} pincodes · ${pathOfDistrict(L, d).line}`))),
    dupes.length,
  );
  add(
    'district_no_region', 'high', 'Districts not under a region',
    'Their bookings can\'t be matched to a region, so the artist allocation\'s region rule can\'t help them.',
    L.districts.filter((d) => !L.region.has(idOf(d.region))).map((d) => item('district', d, `${pinsOf.get(idOf(d)) ?? 0} pincodes`)),
  );
  const pinsWithoutDistrict = pinRows.filter((r) => !L.district.has(idOf(r.district)));
  const orphanDir = new Map((await PincodeDirectory.find({ code: { $in: pinsWithoutDistrict.map((r) => r.code) } }).select('code area district state').lean()).map((d) => [d.code, d]));
  const activeDistricts = L.districts.filter((x) => x.status !== 'inactive');
  add(
    'pincode_no_district', 'high', 'Pincodes whose district was deleted',
    'They place nothing — no district on forms, no price suggestion, no region for the artist allocation. Move each to its district (India Post\'s is suggested).',
    pinsWithoutDistrict.map((r) => {
      const d = orphanDir.get(r.code);
      const ours = d ? matchDistrict(d.district, activeDistricts) : null;
      return {
        kind: 'pincode', id: idOf(r), code: r.code, label: d ? `${r.code} · ${officePlaceName(d.area)}` : r.code,
        detail: d ? `India Post: ${[d.district, d.state].filter(Boolean).join(', ')}` : 'India Post doesn\'t know this pincode',
        path: null, suggest: ours ? { districtId: idOf(ours), districtName: ours.name ?? '' } : null,
      };
    }),
  );

  // regions with pincodes but no artist team → never allocated automatically
  const teamRegions = new Set(teams.map((t) => t.regionId).filter(Boolean));
  const liveRegions = L.regions.filter((r) => r.status !== 'inactive' && L.districts.some((d) => idOf(d.region) === idOf(r) && (pinsOf.get(idOf(d)) ?? 0) > 0));
  add(
    'region_no_team', 'medium', 'Regions with no artist team',
    'No team works in these regions, so their bookings are never given to an artist automatically. Set the teams\' regions in Artist Management.',
    liveRegions.filter((r) => !teamRegions.has(idOf(r))).map((r) => item('region', r)),
  );
  add(
    'team_no_region', 'medium', 'Artist teams with no region',
    'Set their region in Artist Management (or the main artist\'s region in HR), so automatic allocation keeps them in their area.',
    teams.filter((t) => !t.regionId).map((t) => ({ kind: 'team', id: t.id, code: '', label: t.name, detail: t.lead?.name ?? '', path: null, suggest: null })),
  );

  // pincodes we file under a district India Post doesn't
  const dir = await PincodeDirectory.find({ code: { $in: pinRows.map((r) => r.code) } }).select('code area district state').lean();
  const dirBy = new Map(dir.map((d) => [d.code, d]));
  const mismatched = [];
  for (const r of pinRows) {
    const d = dirBy.get(r.code);
    const ours = L.district.get(idOf(r.district));
    if (!d?.district || !ours) continue;
    if (districtKey(d.district) === districtKey(ours.name)) continue;
    const theirs = matchDistrict(d.district, L.districts.filter((x) => x.status !== 'inactive'));
    mismatched.push({
      kind: 'pincode', id: idOf(r), code: r.code, label: `${r.code} · ${officePlaceName(d.area)}`,
      detail: `Ours: ${ours.name} · India Post: ${d.district}`, path: pathOfDistrict(L, ours).path,
      suggest: theirs ? { districtId: idOf(theirs), districtName: theirs.name ?? '' } : null,
    });
  }
  add(
    'pincode_other_district', 'medium', 'Pincodes India Post puts in another district',
    'Check each one: if India Post is right, move it. (A pincode can serve two districts; then leave it.)',
    mismatched,
  );

  // pincodes used in the last 12 months' bookings and leads but missing from our list
  const known = new Set(pinRows.map((r) => r.code));
  const used = new Map();
  for (const [Model, match, kind] of [
    [Booking, { ...createdIn(p), status: { $nin: DEAD_BOOKING } }, 'bookings'],
    [Lead, createdIn(p), 'leads'],
  ]) {
    const rows = await Model.aggregate([{ $match: { ...match, pincode: { $regex: '^[1-9][0-9]{5}$' } } }, { $group: { _id: '$pincode', n: { $sum: 1 } } }]);
    for (const r of rows) {
      if (known.has(r._id)) continue;
      const u = used.get(r._id) ?? { bookings: 0, leads: 0 };
      u[kind] += r.n;
      used.set(r._id, u);
    }
  }
  const missingDir = new Map((await PincodeDirectory.find({ code: { $in: [...used.keys()] } }).select('code area district state').lean()).map((d) => [d.code, d]));
  const missing = [...used.entries()]
    .sort((a, b) => b[1].bookings - a[1].bookings || b[1].leads - a[1].leads)
    .map(([code, u]) => {
      const d = missingDir.get(code);
      const ours = d ? matchDistrict(d.district, L.districts.filter((x) => x.status !== 'inactive')) : null;
      const counts = [u.bookings && `${u.bookings} booking${u.bookings === 1 ? '' : 's'}`, u.leads && `${u.leads} lead${u.leads === 1 ? '' : 's'}`].filter(Boolean).join(', ');
      return {
        kind: 'pincode', id: '', code, label: d ? `${code} · ${officePlaceName(d.area)}` : code,
        detail: `${counts} · ${d ? `India Post: ${[d.district, d.state].filter(Boolean).join(', ')}` : 'not a pincode India Post knows'}`,
        path: ours ? pathOfDistrict(L, ours).path : null, suggest: ours ? { districtId: idOf(ours), districtName: ours.name ?? '' } : null,
      };
    });
  add(
    'used_pincode_missing', 'medium', 'Pincodes in bookings and leads that aren\'t in the list',
    'From the last 12 months. Add them so they place their district and region at once.',
    missing,
  );

  // a level with no parent, or active under an inactive one
  add('region_no_state', 'low', 'Regions not under a state', 'Put each region under its state.', L.regions.filter((r) => !L.state.has(idOf(r.state))).map((r) => item('region', r)));
  add('state_no_zone', 'low', 'States not under a zone', 'Put each state under its zone.', L.states.filter((s) => !L.zone.has(idOf(s.zone))).map((s) => item('state', s)));
  const inactiveDistricts = new Set(L.districts.filter((d) => d.status === 'inactive').map(idOf));
  const activeUnderInactive = pinRows.filter((r) => r.status !== 'inactive' && inactiveDistricts.has(idOf(r.district)));
  add(
    'active_under_inactive', 'low', 'Active pincodes under an inactive district',
    'Either make the district active again or move these pincodes.',
    activeUnderInactive.map((r) => ({ kind: 'pincode', id: idOf(r), code: r.code, label: r.code, detail: pathOfDistrict(L, r.district).line, path: pathOfDistrict(L, r.district).path, suggest: null })),
  );

  const order = { high: 0, medium: 1, low: 2 };
  problems.sort((a, b) => order[a.severity] - order[b.severity]);
  return { problems, total: problems.reduce((n, x) => n + x.count, 0) };
};

// ── what still uses a place (a place in use is never deleted) ──────────────────────────────────────────────────────────────────────

const USES = {
  zone: [
    [State, { zone: 1 }, 'states'],
    [Employee, { zoneId: 1 }, 'employees'],
    [User, { zoneId: 1 }, 'logins'],
    [Department, { zoneIds: 1 }, 'departments'],
  ],
  state: [
    [Region, { state: 1 }, 'regions'],
    [Employee, { stateId: 1 }, 'employees'],
    [User, { stateId: 1 }, 'logins'],
    [Department, { stateIds: 1 }, 'departments'],
  ],
  region: [
    [District, { region: 1 }, 'districts'],
    [Booking, { regionId: 1 }, 'bookings'],
    [Lead, { regionId: 1 }, 'leads'],
    [Package, { 'regionPrices.region': 1 }, 'package prices'],
    [ArtistTeam, { regionId: 1 }, 'artist teams'],
    [Employee, { regionId: 1 }, 'employees'],
    [User, { regionId: 1 }, 'logins'],
    [Competitor, { regionId: 1 }, 'competitors'],
    [Department, { regionIds: 1 }, 'departments'],
  ],
  district: [
    [Pincode, { district: 1 }, 'pincodes'],
    [Booking, { districtId: 1, 'bookingItems.districtId': 1 }, 'bookings'],
    [Lead, { districtId: 1 }, 'leads'],
    [Package, { 'districtPrices.district': 1 }, 'package prices'],
    [ArtistTeam, { preferredDistrictIds: 1 }, 'artist teams'],
    [Employee, { districtId: 1 }, 'employees'],
    [User, { districtId: 1 }, 'logins'],
    [WebsiteEnquiry, { districtId: 1 }, 'website enquiries'],
  ],
};

/** → { uses: [{ label, n }], total, text: '90 pincodes, 340 bookings and 12 package prices' } */
export const geoUsage = async (level, id) => {
  const list = USES[level];
  if (!list || !isId(id)) return { uses: [], total: 0, text: '' };
  const counts = await Promise.all(
    list.map(async ([Model, fields, label]) => {
      const ors = Object.keys(fields).map((f) => ({ [f]: f.startsWith('bookingItems.') ? String(id) : new mongoose.Types.ObjectId(String(id)) }));
      return { label, n: await Model.countDocuments(ors.length === 1 ? ors[0] : { $or: ors }) };
    }),
  );
  const uses = counts.filter((c) => c.n > 0);
  const parts = uses.map((u) => `${u.n} ${u.label}`);
  const text = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0] ?? '';
  return { uses, total: uses.reduce((n, u) => n + u.n, 0), text };
};

// ── pincode changes in bulk ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const cleanIds = (ids) => [...new Set((Array.isArray(ids) ? ids : []).map(String).filter(isId))].slice(0, 2000);

/** Move pincodes to another district. → { moved } */
export const movePincodes = async (ids, districtId) => {
  const list = cleanIds(ids);
  if (!list.length) throw new GeoError(400, 'Choose the pincodes to move.');
  if (!isId(districtId) || !(await District.exists({ _id: districtId }))) throw new GeoError(400, 'Choose the district to move them to.');
  const r = await Pincode.updateMany({ _id: { $in: list } }, { $set: { district: districtId } });
  return { moved: r.modifiedCount ?? 0 };
};

/** Make pincodes active / inactive. → { changed } */
export const setPincodeStatus = async (ids, status) => {
  const list = cleanIds(ids);
  if (!list.length) throw new GeoError(400, 'Choose the pincodes.');
  if (!['active', 'inactive'].includes(status)) throw new GeoError(400, 'The status must be active or inactive.');
  const r = await Pincode.updateMany({ _id: { $in: list } }, { $set: { status } });
  return { changed: r.modifiedCount ?? 0 };
};

/** Add pincodes to our list: [{ code, districtId }]. Ones already in the list are skipped (never moved). → { added, skipped } */
export const addPincodes = async (items) => {
  const wanted = (Array.isArray(items) ? items : []).slice(0, 2000).map((i) => ({ code: String(i?.code ?? '').trim(), districtId: String(i?.districtId ?? '') }));
  const bad = wanted.filter((i) => !PIN.test(i.code) || !isId(i.districtId));
  if (!wanted.length || bad.length) throw new GeoError(400, bad.length ? `Check ${bad[0].code || 'the pincode'}: a pincode is 6 digits and needs a district.` : 'Nothing to add.');
  const districts = new Set((await District.find({ _id: { $in: [...new Set(wanted.map((i) => i.districtId))] } }).select('_id').lean()).map(idOf));
  const unknown = wanted.find((i) => !districts.has(i.districtId));
  if (unknown) throw new GeoError(400, `The district for ${unknown.code} no longer exists.`);
  const existing = new Set((await Pincode.find({ code: { $in: wanted.map((i) => i.code) } }).select('code').lean()).map((p) => p.code));
  const fresh = [...new Map(wanted.filter((i) => !existing.has(i.code)).map((i) => [i.code, i])).values()];
  if (fresh.length) await Pincode.insertMany(fresh.map((i) => ({ code: i.code, district: i.districtId, status: 'active' })), { ordered: false });
  return { added: fresh.length, skipped: wanted.length - fresh.length };
};
