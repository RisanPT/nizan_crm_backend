import Booking from '../models/Booking.js';
import Conversation from '../models/Conversation.js';
import CrmBookingCare from '../models/CrmBookingCare.js';
import CrmCase from '../models/CrmCase.js';
import CrmRegisterRow from '../models/CrmRegisterRow.js';
import Employee from '../models/Employee.js';
import LeaveRequest from '../models/LeaveRequest.js';
import MarketingShoot from '../models/MarketingShoot.js';
import Message from '../models/Message.js';
import Review from '../models/Review.js';
import Trial from '../models/Trial.js';
import { workRows } from '../utils/associateWorks.js';
import Associate from '../models/Associate.js';
import { outsideWorks } from './associates.js';
import { clientKey } from '../utils/crmWeekly.js';
import {
  REGISTERS,
  bookedSince,
  bookingRows,
  changeRows,
  isBooked,
  leaveRows,
  mergeRows,
  outsourceRows,
  photoRows,
  reviewRows,
  rowDay,
  shootRows,
  supportRows,
  trialRows,
  twinOf,
  workDaysOf,
} from '../utils/crmRegisters.js';
import { addDays, isRealDay, istDayKey, istEnd, istStart } from '../utils/istDate.js';
import { normalizePhone } from '../utils/phone.js';

// THE CRM REGISTERS, loaded: the ERP records behind each AUTO register for a range of days, with the CRM's own columns (CrmRegisterRow
// notes) laid over them and the rows typed by hand added (utils/crmRegisters.js mergeRows). Ranges are IST days, inclusive.

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const lc = (v) => String(v ?? '').trim().toLowerCase();
const BOOKING_FIELDS =
  'bookingNumber customerName phone status company createdAt serviceStart bookingDate selectedDates bookingItems.selectedDates bookingItems.assignedStaff ' +
  'bookingItems.service assignedStaff service district region cancelReason cancelledAt statusHistory updatedAt';

const daysFrom = (from, to) => {
  const out = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
};
const timeRange = (from, to) => ({ $gte: istStart(from), $lte: istEnd(to) });

/// Bookings worked in, booked in, or (for the CRM's notes) given a starting message in [from, to] — plus those cancelled / postponed then.
const loadBookings = async (from, to) => {
  const days = daysFrom(from, to);
  const noted = await CrmRegisterRow.find({ register: 'bookings', refId: { $gt: '' }, 'cells.startMsgOn': { $gte: from, $lte: to } }).select('refId').lean();
  const extra = noted.map((n) => n.refId).filter((id) => /^[0-9a-f]{24}$/i.test(id));
  return Booking.find({
    $or: [
      { createdAt: timeRange(from, to) },
      { serviceStart: timeRange(from, to) },
      { selectedDates: { $in: days } },
      { 'bookingItems.selectedDates': { $in: days } },
      { cancelledAt: timeRange(from, to) },
      { 'statusHistory.at': timeRange(from, to) },
      ...(extra.length ? [{ _id: { $in: extra } }] : []),
    ],
  })
    .select(BOOKING_FIELDS)
    .lean();
};

/// The CRM's client work in [from, to] as support events (utils/crmRegisters.js supportRows).
const supportEvents = async (from, to) => {
  const range = timeRange(from, to);
  const [messages, decided, cases] = await Promise.all([
    Message.find({ senderType: 'staff', createdAt: range }).select('conversationId senderName createdAt').lean(),
    Booking.find({ requestDecidedAt: range }).select('phone customerName requestDecidedAt requestDecidedByName').lean(),
    CrmCase.find({ 'activities.at': range }).select('kind status phone customerName activities.type activities.at activities.by activities.byName').lean(),
  ]);
  const convoIds = [...new Set(messages.map((m) => idOf(m.conversationId)))];
  const convos = convoIds.length ? await Conversation.find({ _id: { $in: convoIds } }).select('clientName clientPhone awaitingSince').lean() : [];
  const convoOf = new Map(convos.map((c) => [idOf(c), c]));
  // a client who was already booked with us when the message went is a follow-up; anyone else in the chat is a new enquiry — so a new client
  // stays a new client after she books. [bookedAt]: the last ten digits → since when
  const tails = [...new Set(convos.map((c) => normalizePhone(c.clientPhone)).filter((p) => p.length >= 6))];
  const bookedAt = new Map();
  if (tails.length) {
    // bookings keep the number as it was typed, without spaces: 98951…, +91 98951…, 91…, 0…
    const written = tails.flatMap((p) => [p, `+91${p}`, `91${p}`, `0${p}`]);
    const booked = await Booking.find({ phone: { $in: written }, status: { $nin: ['pending', 'rejected', 'lost', 'draft'] } }).select('phone status createdAt statusHistory').lean();
    for (const b of booked) {
      const since = bookedSince(b);
      if (!since) continue;
      const tail = normalizePhone(b.phone);
      const t = new Date(since).getTime();
      if (!(bookedAt.get(tail) <= t)) bookedAt.set(tail, t);
    }
  }
  const events = [];
  for (const m of messages) {
    const c = convoOf.get(idOf(m.conversationId));
    const phone = normalizePhone(c?.clientPhone ?? '');
    events.push({
      at: m.createdAt,
      client: clientKey(c?.clientPhone, `chat:${idOf(m.conversationId)}`),
      name: c?.clientName || c?.clientPhone || '',
      type: bookedAt.get(phone) <= new Date(m.createdAt).getTime() ? 'Follow-up' : 'New enquiry',
      byName: m.senderName || '',
      open: Boolean(c?.awaitingSince),
    });
  }
  for (const b of decided) {
    events.push({ at: b.requestDecidedAt, client: clientKey(b.phone, `booking:${idOf(b)}`), name: b.customerName || '', type: 'New enquiry', byName: b.requestDecidedByName || '', open: false });
  }
  for (const c of cases) {
    for (const a of c.activities ?? []) {
      if (!a.by || a.type === 'assign' || !(a.at >= range.$gte && a.at <= range.$lte)) continue;
      events.push({
        at: a.at,
        client: clientKey(c.phone, `case:${idOf(c)}`),
        name: c.customerName || '',
        type: c.kind === 'complaint' ? 'Support / issue' : 'Follow-up',
        byName: a.byName || '',
        open: !['resolved', 'closed'].includes(c.status),
      });
    }
  }
  return events;
};

/// Is an in-house (not associate) person on the booking (its own team or any package item's)?
const inHouseOn = (booking, associateIds) => {
  const all = [...(booking.assignedStaff ?? []), ...(booking.bookingItems ?? []).flatMap((i) => i.assignedStaff ?? [])];
  return all.some((s) => s.roleType !== 'driver' && s.employeeId && !associateIds.has(idOf(s.employeeId)));
};

/// The AUTO rows of [key] for [from, to], before the CRM's notes. [cache] shares the bookings between registers.
const autoRowsOf = async (key, from, to, today, cache) => {
  const bookings = async () => (cache.bookings ??= await loadBookings(from, to));
  switch (key) {
    case 'support':
      return supportRows(await supportEvents(from, to));
    case 'trials': {
      const trials = await Trial.find({ $or: [{ trialDate: { $gte: from, $lte: to } }, { createdAt: timeRange(from, to) }] })
        .select('trialNumber clientName trialDate status assignedStaff createdAt')
        .lean();
      return trialRows(trials);
    }
    case 'reviews': {
      const reviews = await Review.find({ status: 'submitted', submittedAt: timeRange(from, to) })
        .select('booking bookingNumber brideName overall couldBeBetter likedMost testimonial complaint artistName teamMember managerComments submittedAt updatedAt')
        .lean();
      return reviewRows(reviews);
    }
    case 'bookings':
      return bookingRows(await bookings(), today);
    case 'photos': {
      const list = (await bookings()).filter((b) => {
        const first = workDaysOf(b)[0] ?? '';
        return first >= from && first <= to;
      });
      const cares = list.length ? await CrmBookingCare.find({ bookingId: { $in: list.map((b) => b._id) } }).select('bookingId photos').lean() : [];
      const ticked = new Set(cares.filter((c) => (c.photos ?? []).length).map((c) => idOf(c.bookingId)));
      return photoRows(list, today, (id) => ticked.has(id));
    }
    case 'outsource': {
      const own = await outsideWorks(from, to); // the Associates list; below, the ones still saved as staff
      const associates = await Employee.find({ isAssociate: true }).select('name phone').lean();
      const ids = associates.map((a) => a._id);
      const assocSet = new Set(ids.map(idOf));
      const list = (await bookings()).filter((b) => [...(b.assignedStaff ?? []), ...(b.bookingItems ?? []).flatMap((i) => i.assignedStaff ?? [])].some((s) => assocSet.has(idOf(s.employeeId))));
      const rows = workRows({ bookings: list, associates: associates.map((a) => ({ id: idOf(a), name: a.name, phone: a.phone })), canSeeFees: false }).filter(
        (w) => w.firstDay >= from && w.firstDay <= to
      );
      const byId = new Map((await bookings()).map((b) => [idOf(b), b]));
      return outsourceRows([...rows, ...own], (bookingId) => inHouseOn(byId.get(bookingId) ?? {}, assocSet));
    }
    case 'shoots': {
      const shoots = await MarketingShoot.find({ shootDate: { $gte: from, $lte: to } }).select('title shootType status shootDate crew.name').lean();
      return shootRows(shoots, today);
    }
    case 'leave': {
      const team = await Employee.find({ artistRole: { $in: ['artist', 'assistant'] }, isAssociate: { $ne: true } }).select('_id').lean();
      if (!team.length) return [];
      const leaves = await LeaveRequest.find({ employeeId: { $in: team.map((e) => e._id) }, createdAt: timeRange(from, to) })
        .select('employeeName leaveTypeName reason fromDate toDate status decidedAt createdAt')
        .lean();
      return leaveRows(leaves);
    }
    case 'changes':
      return changeRows(await bookings()).filter((r) => r.cells.changedOn >= from && r.cells.changedOn <= to);
    default:
      return []; // verification, staff: typed only
  }
};

/// The ERP's rows outside the range that a row added by hand in it can be the same as. Only a cancelled / postponed work needs them: it is
/// known by the work's day (or its new one), whatever day the change was typed on. [hand]: the cells of the rows added by hand.
const twinRows = async (key, hand) => {
  if (key !== 'changes') return [];
  const days = [...new Set(hand.flatMap((c) => [c?.originalDate, c?.newDate]).map((d) => String(d ?? '').slice(0, 10)).filter(isRealDay))];
  if (!days.length) return [];
  const bookings = await Booking.find({
    $and: [
      { $or: [{ status: { $in: ['cancelled', 'canceled', 'postponed'] } }, { 'statusHistory.status': 'postponed' }] },
      {
        $or: [
          { selectedDates: { $in: days } },
          { 'bookingItems.selectedDates': { $in: days } },
          { 'statusHistory.workDate': { $in: days } },
          ...days.map((d) => ({ serviceStart: timeRange(d, d) })),
        ],
      },
    ],
  })
    .select(BOOKING_FIELDS)
    .lean();
  return changeRows(bookings);
};

/**
 * The rows of [keys] for [from, to] (merged: the records, the CRM's notes over them, the typed rows). The staff requests are all loaded
 * (an open request counts until it is decided). → { [key]: rows }
 */
export const loadRegisters = async ({ keys = Object.keys(REGISTERS), from, to, today = istDayKey(new Date()) }) => {
  const cache = {};
  const out = {};
  for (const key of keys) {
    const auto = await autoRowsOf(key, from, to, today, cache);
    const refIds = auto.map((a) => a.refId);
    const [notes, typed] = await Promise.all([
      refIds.length ? CrmRegisterRow.find({ register: key, refId: { $in: refIds } }).lean() : [],
      CrmRegisterRow.find({ register: key, refId: '', ...(key === 'staff' ? {} : { day: { $gte: from, $lte: to } }) }).lean(),
    ]);
    const twins = typed.length ? await twinRows(key, typed.map((t) => t.cells)) : [];
    out[key] = mergeRows(key, auto, notes, typed, twins.filter((t) => !refIds.includes(t.refId)));
  }
  return out;
};

/// The ERP's row that is the same as a row about to be added by hand with [cells] — adding it would count it twice. → the row | null
export const erpTwin = async (key, cells, today = istDayKey(new Date())) => {
  const day = rowDay(key, cells);
  if (!day) return null;
  const near = await twinRows(key, [cells]);
  const loaded = await loadRegisters({ keys: [key], from: day, to: day, today });
  return twinOf(key, cells, [...(loaded[key] ?? []).filter((r) => r.auto), ...near]);
};

/// A row of the records as the register shows it now (the CRM's own columns laid over it), and its day. → { day, row | null }
export const recordRow = async (key, refId, today = istDayKey(new Date())) => {
  const day = await recordDay(key, refId);
  if (!day) return { day, row: null };
  const loaded = await loadRegisters({ keys: [key], from: day, to: day, today });
  return { day, row: (loaded[key] ?? []).find((r) => r.refId === refId) ?? null };
};

/// The change of a booking that [refId] names (its first one has the booking's own id, a later one "id|what|day").
const changeRow = async (refId) => {
  const id = String(refId ?? '').split('|')[0];
  const b = /^[0-9a-f]{24}$/i.test(id) ? await Booking.findById(id).select(BOOKING_FIELDS).lean() : null;
  return b ? (changeRows([b]).find((r) => r.refId === refId) ?? null) : null;
};

/// Is [refId] one of [key]'s own records (so a note can be laid over it)? A support row's id is "day|client".
export const recordExists = async (key, refId) => {
  const id = String(refId ?? '');
  const isOid = /^[0-9a-f]{24}$/i.test(id);
  switch (key) {
    case 'trials':
      return isOid && Boolean(await Trial.exists({ _id: id }));
    case 'reviews':
      return isOid && Boolean(await Review.exists({ _id: id, status: 'submitted' }));
    case 'bookings':
    case 'photos':
      return isOid && Boolean(await Booking.exists({ _id: id }));
    case 'changes':
      return Boolean(await changeRow(id));
    case 'outsource': {
      const [b, a] = id.split('|');
      return /^[0-9a-f]{24}$/i.test(b ?? '') && /^[0-9a-f]{24}$/i.test(a ?? '') && Boolean(
        (await Booking.exists({ _id: b, $or: [{ 'assignedStaff.employeeId': a }, { 'bookingItems.assignedStaff.employeeId': a }] })) ||
          ((await Associate.exists({ _id: a })) && (await Booking.exists({ _id: b })))
      );
    }
    case 'shoots':
      return isOid && Boolean(await MarketingShoot.exists({ _id: id }));
    case 'support':
      return /^\d{4}-\d{2}-\d{2}\|.{3,}$/.test(id);
    default:
      return false;
  }
};

/// The day a note's row belongs to (for the week's lock), worked out from the record.
export const recordDay = async (key, refId) => {
  const rows = await (async () => {
    if (key === 'support') return [{ cells: { date: String(refId).slice(0, 10) } }];
    if (key === 'changes') return [await changeRow(refId)].filter(Boolean);
    if (['bookings', 'photos'].includes(key)) {
      const b = await Booking.findById(refId).select(BOOKING_FIELDS).lean();
      if (!b) return [];
      if (key === 'photos') return photoRows([b], '9999-12-31');
      return bookingRows([b].filter(isBooked), istDayKey(new Date()));
    }
    if (key === 'trials') return trialRows(await Trial.find({ _id: refId }).select('trialNumber clientName trialDate status assignedStaff createdAt').lean());
    if (key === 'reviews') return reviewRows(await Review.find({ _id: refId }).select('brideName overall submittedAt updatedAt').lean());
    if (key === 'outsource') {
      const b = await Booking.findById(String(refId).split('|')[0]).select('serviceStart bookingDate selectedDates bookingItems.selectedDates').lean();
      return b ? [{ cells: { workDate: workDaysOf(b)[0] ?? '' } }] : [];
    }
    if (key === 'shoots') return (await MarketingShoot.find({ _id: refId }).select('shootDate').lean()).map((s) => ({ cells: { date: s.shootDate } }));
    return [];
  })();
  const dayKey = REGISTERS[key].dayKey;
  return String(rows[0]?.cells?.[dayKey] ?? '').slice(0, 10);
};

/**
 * Works from [today] for the next [days] days, each with "has staff on it": a booking's own team counts for all its days, a package
 * item's team for the item's dates. Postponed / dead bookings are not works. → [{ day, staffed }]
 */
export const upcomingWorks = async (today, days = 120) => {
  const list = daysFrom(today, addDays(today, days));
  const bookings = await Booking.find({
    status: { $nin: ['cancelled', 'canceled', 'rejected', 'lost', 'draft', 'pending', 'postponed'] },
    $or: [{ selectedDates: { $in: list } }, { 'bookingItems.selectedDates': { $in: list } }, { serviceStart: timeRange(today, list[list.length - 1]) }],
  })
    .select('status serviceStart bookingDate selectedDates assignedStaff bookingItems.selectedDates bookingItems.assignedStaff')
    .lean();
  const works = [];
  for (const b of bookings) {
    const own = (b.assignedStaff ?? []).some((s) => s.roleType !== 'driver');
    for (const day of workDaysOf(b)) {
      if (day < today) continue;
      const items = (b.bookingItems ?? []).filter((i) => (i.selectedDates ?? []).some((d) => String(d).slice(0, 10) === day));
      const itemStaffed = items.some((i) => (i.assignedStaff ?? []).some((s) => s.roleType !== 'driver'));
      works.push({ day, staffed: own || itemStaffed });
    }
  }
  return works;
};

export { lc };
