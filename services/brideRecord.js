import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import CrmBookingCare from '../models/CrmBookingCare.js';
import CrmRegisterRow from '../models/CrmRegisterRow.js';
import Employee from '../models/Employee.js';
import Review from '../models/Review.js';
import Trial from '../models/Trial.js';
import { brideTeamOf, cleanBrideRecord, teamChoices, teamLine, trialOfBride } from '../utils/brideTeam.js';
import { workDaysOf } from '../utils/crmRegisters.js';
import { todayIst } from '../utils/istDate.js';
import { roleGroupOf } from '../utils/userAccess.js';

// THE BRIDE RECORD (the CRM report's "Other points", 2026-12-14) on her booking: what the CRM types — her Instagram ID, the outfit and
// ornaments links, who does which part when the allocation's guess is wrong — and what the ERP already knows: the review she gave, whether
// her photos came, and her team (utils/brideTeam.js). loadBrideTeams gives the team of many bookings at once (the client list, the calendar).

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const last10 = (p) => String(p ?? '').replace(/\D/g, '').slice(-10);
const lc = (s) => String(s ?? '').toLowerCase();
/** Matches a stored phone ending in these 10 digits, whatever spaces or dashes it was typed with ("+91 98951 00001"). */
const phoneRe = (ten) => new RegExp(`${ten.split('').join('\\D*')}\\D*$`);

/** Who may type on a bride record: management, the CRM team and sales. Everyone else who sees bookings reads it. */
export const mayEditBrideRecord = (user) => {
  const role = lc(user?.role);
  return role === 'admin' || role === 'manager' || ['crm', 'sales'].includes(roleGroupOf(role));
};

const STAFF_FIELDS = 'assignedStaff bookingItems.assignedStaff';

/** The employees named on [bookings] and [trials] → Map(id → { name, skills, isAssociate, type }). */
const employeesOf = async (bookings, trials = []) => {
  const ids = new Set();
  for (const b of bookings) {
    for (const s of [...(b.assignedStaff ?? []), ...(b.bookingItems ?? []).flatMap((it) => it?.assignedStaff ?? [])]) if (s?.employeeId) ids.add(idOf(s.employeeId));
  }
  for (const t of trials) for (const s of t.assignedStaff ?? []) if (s?.employeeId) ids.add(idOf(s.employeeId));
  const valid = [...ids].filter((id) => mongoose.isValidObjectId(id));
  if (!valid.length) return new Map();
  const rows = await Employee.find({ _id: { $in: valid } }).select('name skills isAssociate type').lean();
  return new Map(rows.map((e) => [idOf(e), e]));
};

/** The trials of [bookings]: linked to the booking, else the bride's by phone → Map(bookingId → [trial]). */
const trialsOf = async (bookings) => {
  const out = new Map(bookings.map((b) => [idOf(b), []]));
  if (!bookings.length) return out;
  const ids = bookings.map((b) => b._id);
  const phones = [...new Set(bookings.map((b) => last10(b.phone)).filter((p) => p.length === 10))];
  const or = [{ bookingId: { $in: ids } }];
  if (phones.length) or.push({ phone: { $in: phones.map(phoneRe) } });
  const trials = await Trial.find({ $or: or }).select('bookingId phone trialDate status assignedStaff createdAt').lean();
  for (const b of bookings) {
    const id = idOf(b);
    const linked = trials.filter((t) => idOf(t.bookingId) === id);
    // a trial linked to another booking is that booking's, not this bride's by phone
    const byPhone = last10(b.phone).length === 10 ? trials.filter((t) => !t.bookingId && last10(t.phone) === last10(b.phone)) : [];
    out.set(id, linked.length ? linked : byPhone);
  }
  return out;
};

/** The teams of many bookings at once → Map(bookingId → team). [bookings] need _id, phone, assignedStaff, bookingItems, brideRecord. */
export const loadBrideTeams = async (bookings) => {
  const list = (bookings ?? []).filter(Boolean);
  if (!list.length) return new Map();
  const trials = await trialsOf(list);
  const employees = await employeesOf(list, [...trials.values()].flat());
  return new Map(list.map((b) => [idOf(b), brideTeamOf(b, { employees, trial: trialOfBride(trials.get(idOf(b))) })]));
};

/** The fields loadBrideTeams needs, to select on a booking query. */
export const BRIDE_TEAM_FIELDS = `phone ${STAFF_FIELDS} brideRecord`;

/** The review she gave for the booking: none | waiting (sent, not filled) | expired | given (with her stars). */
const reviewStatusOf = (r) => {
  if (!r) return { state: 'none', label: 'Not asked yet', stars: null, at: null };
  if (r.status === 'submitted') return { state: 'given', label: `Given · ${r.overall || '—'}★`, stars: r.overall || null, at: r.submittedAt ?? null };
  if (r.status === 'expired') return { state: 'expired', label: 'Link expired, not given', stars: null, at: r.sentAt ?? null };
  return { state: 'waiting', label: 'Asked, waiting', stars: null, at: r.sentAt ?? null };
};

/** Her photos: not due until the first work day; then received (the CRM's tick or the register's) or pending with the reason. */
const photoStatusOf = (b, { ticked, note, today }) => {
  const first = workDaysOf(b)[0] ?? '';
  const cells = note?.cells ?? {};
  const received = cells.received ?? ticked;
  if (received === true) return { state: 'received', label: cells.receivedOn ? `Received ${cells.receivedOn}` : 'Received', reason: '' };
  if (!first || first > today) return { state: 'not_due', label: 'Not due yet (after the work)', reason: '' };
  const reason = String(cells.pendingReason ?? '').trim();
  return { state: 'pending', label: reason ? `Pending — ${reason}` : 'Pending', reason };
};

/** The bride record of one booking for [user] → the card's data, or null when there is no such booking. */
export const brideRecordFor = async (bookingId, { user, today }) => {
  if (!mongoose.isValidObjectId(bookingId)) return null;
  const b = await Booking.findById(bookingId).select(`bookingNumber customerName status selectedDates bookingItems.selectedDates serviceStart serviceEnd bookingDate ${BRIDE_TEAM_FIELDS}`).lean();
  if (!b) return null;
  const [teams, review, care, note] = await Promise.all([
    loadBrideTeams([b]),
    Review.findOne({ booking: b._id }).sort({ sentAt: -1, createdAt: -1 }).select('status overall sentAt submittedAt').lean(),
    CrmBookingCare.findOne({ bookingId: b._id }).select('photos').lean(),
    CrmRegisterRow.findOne({ register: 'photos', refId: idOf(b) }).select('cells').lean(),
  ]);
  const employees = await employeesOf([b]);
  const r = b.brideRecord ?? {};
  return {
    bookingId: idOf(b),
    bookingNumber: b.bookingNumber ?? '',
    bride: b.customerName ?? '',
    instagramId: r.instagramId ?? '',
    outfitLink: r.outfitLink ?? '',
    ornamentsLink: r.ornamentsLink ?? '',
    review: reviewStatusOf(review),
    photos: photoStatusOf(b, { ticked: (care?.photos ?? []).length > 0, note, today }),
    team: teams.get(idOf(b)),
    choices: teamChoices(b, employees),
    canEdit: mayEditBrideRecord(user),
  };
};

/** Save what the CRM typed → the record again; { error, status } when it cannot be saved. */
export const saveBrideRecord = async (bookingId, body, { user, today }) => {
  if (!mayEditBrideRecord(user)) return { status: 403, error: 'Only the CRM team, sales and management can change a bride record.' };
  if (!mongoose.isValidObjectId(bookingId)) return { status: 404, error: 'Booking not found.' };
  const b = await Booking.findById(bookingId).select(`${STAFF_FIELDS} brideRecord`).lean();
  if (!b) return { status: 404, error: 'Booking not found.' };
  const teamIds = teamChoices(b).map((p) => p.id);
  const clean = cleanBrideRecord(body ?? {}, { teamIds });
  if (!clean.ok) return { status: 400, error: clean.message };
  const set = {};
  const unset = {};
  for (const k of ['instagramId', 'outfitLink', 'ornamentsLink']) if (clean.value[k] !== undefined) set[`brideRecord.${k}`] = clean.value[k];
  for (const [k, ids] of Object.entries(clean.value.parts ?? {})) {
    if (ids === null) unset[`brideRecord.parts.${k}`] = '';
    else set[`brideRecord.parts.${k}`] = ids.map((id) => new mongoose.Types.ObjectId(id));
  }
  if (Object.keys(set).length || Object.keys(unset).length) {
    set['brideRecord.updatedAt'] = new Date();
    set['brideRecord.updatedByName'] = user?.name ?? '';
    // a raw update: the booking's own save hooks (numbering, item checks) are not for this
    await Booking.collection.updateOne({ _id: b._id }, { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) });
  }
  return { record: await brideRecordFor(bookingId, { user, today }) };
};

/**
 * Each client's team, on her card and list row (the CRM report's "front view"): from her next work (else her latest booking), matched by
 * the last 10 digits of the phone as the list's event date is. Sets c.team, c.teamLine and c.teamBookingId; a client with no booking gets
 * none. One query for the bookings, one for the trials, one for the people — call it on one page of clients, never on all of them.
 */
export const attachBrideTeams = async (customers, { today } = {}) => {
  const list = (customers ?? []).filter(Boolean);
  const phones = [...new Set(list.map((c) => last10(c.phone)).filter((p) => p.length === 10))];
  if (!phones.length) return customers;
  const bookings = await Booking.find({
    status: { $nin: ['cancelled', 'canceled', 'rejected', 'Cancelled', 'Rejected'] },
    phone: { $in: phones.map(phoneRe) },
  })
    .select(`serviceStart bookingDate selectedDates bookingItems.selectedDates createdAt ${BRIDE_TEAM_FIELDS}`)
    .lean();
  const day = today ?? todayIst();
  const pick = new Map();
  for (const p of phones) {
    const hers = bookings.filter((b) => last10(b.phone) === p).map((b) => ({ b, first: workDaysOf(b).find((d) => d >= day) ?? '', last: workDaysOf(b).at(-1) ?? '' }));
    const next = hers.filter((x) => x.first).sort((a, b) => a.first.localeCompare(b.first))[0];
    const latest = hers.sort((a, b) => b.last.localeCompare(a.last) || String(b.b.createdAt ?? '').localeCompare(String(a.b.createdAt ?? '')))[0];
    const chosen = next ?? latest;
    if (chosen) pick.set(p, chosen.b);
  }
  const teams = await loadBrideTeams([...pick.values()]);
  for (const c of list) {
    const b = pick.get(last10(c.phone));
    if (!b) continue;
    const team = teams.get(idOf(b));
    c.team = team;
    c.teamLine = teamLine(team);
    c.teamBookingId = idOf(b);
  }
  return customers;
};
