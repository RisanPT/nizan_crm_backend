// THE CRM REGISTERS — the row-level lists behind the CRM Weekly & Monthly Report (the user's "CRM Report" PDF, 2026-12-14). Pure — no
// database (tests/crmRegisters.test.js); the loading is services/crmRegisterData.js.
//
// Eleven registers. Where the ERP already holds the record, its rows fill in by themselves (AUTO) and the CRM only adds what the ERP does
// not know — a trial's complaint and the action taken, when the starting message went, a pending reason… (stored as a CrmRegisterRow with
// the record's id in refId, so the record itself is never touched). Every register except two also takes rows typed by hand ("Add row")
// for what the records missed. Bookings and Leave are the ERP's own lists: a booking is added in Bookings, leave is decided by HR.
//
//   support       Client support log        AUTO from the CRM's own work (chat answers, request decisions, case work) + typed
//   trials        Trial register            AUTO from Trials; the CRM adds complaint / action / resolved
//   verification  Verification forms       typed (the ERP sends no form)
//   reviews       Review updates            AUTO from submitted review forms; the CRM can set negative / team member / action
//   bookings      Bookings & starting msgs  AUTO from Bookings; the CRM sets the company and when the starting message went. By hand only
//                                           Nizan's works (never in this ERP) and starting messages typed as a number (handBooking,
//                                           the user 2026-12-28)
//   photos        Bride photo collection    AUTO: every work done; the CRM sets requested / received / pending reason
//   outsource     Outsource assignments     AUTO from the works' associate (outside) artists; whole or partial, the part given
//   shoots        Shoot register            AUTO from the Shoot Planner + typed
//   leave         Leave register            AUTO from HR leave of the makeover team (read only — HR decides)
//   changes       Cancelled & postponed     AUTO from bookings cancelled / postponed; the CRM sets the new date / reason
//   staff         Staff requirement requests typed; management decides

import { isRealDay, istDayKey } from './istDate.js';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const str = (v) => String(v ?? '').trim();
const dayOf = (d) => {
  if (!d) return '';
  if (typeof d === 'string' && DAY_RE.test(d.slice(0, 10)) && d.length <= 10) return d.slice(0, 10);
  const t = new Date(d).getTime();
  return Number.isFinite(t) ? istDayKey(new Date(t)) : '';
};

export const COMPANIES = ['nizan', 'team_n'];
export const companyLabel = (c) => (c === 'nizan' ? 'Nizan' : 'Team N');
export const companyOf = (label) => (str(label).toLowerCase().startsWith('nizan') ? 'nizan' : 'team_n');

export const SUPPORT_TYPES = ['New enquiry', 'Follow-up', 'Support / issue'];
export const PHOTO_PENDING_REASONS = ['Awaiting reply', 'Travelling', 'Privacy / not willing', 'Waiting for album', 'Other'];
export const STAFF_DECISIONS = ['Pending', 'Approved', 'Rejected'];
export const CANCEL_REASON_LABEL = { price: 'Budget', date_changed: 'Date change', competitor: 'Went elsewhere', family: 'Family reasons', other: 'Other' };

// A column: key, label, type (date | text | number | bool | select), options (select), crm: true = the CRM's own column (typed on an AUTO
// row too); max (text length / number). required: a typed row must have it.
const col = (key, label, type = 'text', extra = {}) => ({ key, label, type, crm: false, ...extra });

export const REGISTERS = {
  support: {
    title: 'Client support log',
    dayKey: 'date',
    typed: true,
    columns: [
      col('date', 'Date', 'date', { required: true }),
      col('client', 'Client', 'text', { required: true, max: 120 }),
      col('type', 'Type', 'select', { options: SUPPORT_TYPES, required: true, crm: true }),
      col('handledBy', 'Handled by', 'text', { max: 80 }),
      col('status', 'Status', 'select', { options: ['Open', 'Closed'], crm: true }),
    ],
  },
  trials: {
    title: 'Trial register and complaints',
    dayKey: 'trialDate',
    typed: false,
    columns: [
      col('bookedOn', 'Booked on', 'date'),
      col('trialDate', 'Trial date', 'date'),
      col('bride', 'Bride'),
      col('artist', 'Artist'),
      col('status', 'Status'),
      col('complaint', 'Complaint', 'text', { crm: true, max: 300 }),
      col('action', 'Action taken', 'text', { crm: true, max: 300 }),
      col('resolved', 'Resolved', 'bool', { crm: true }),
    ],
  },
  verification: {
    title: 'Verification forms',
    dayKey: 'sentOn',
    typed: true,
    columns: [
      col('client', 'Client', 'text', { required: true, max: 120, crm: true }),
      col('sentOn', 'Form sent date', 'date', { required: true, crm: true }),
      col('filled', 'Filled?', 'bool', { crm: true }),
      col('filledOn', 'Filled date', 'date', { crm: true }),
      col('sentBy', 'Sent by', 'text', { max: 80, crm: true }),
      col('pendingReason', 'Pending reason', 'text', { max: 300, crm: true }),
    ],
  },
  reviews: {
    title: 'Review updates',
    dayKey: 'date',
    typed: true,
    columns: [
      col('date', 'Date', 'date', { required: true }),
      col('client', 'Client', 'text', { required: true, max: 120 }),
      col('stars', 'Stars', 'number', { required: true, min: 1, max: 5 }),
      col('comment', 'Comment', 'text', { max: 500 }),
      col('negative', 'Negative?', 'bool', { crm: true }),
      col('member', 'Team member', 'text', { max: 80, crm: true }),
      col('action', 'Action', 'text', { max: 300, crm: true }),
    ],
  },
  bookings: {
    title: 'Bookings, completions and starting messages',
    dayKey: 'workDate',
    // a row added by hand has one day: a Nizan work's work date or the day it was booked, or the day a starting message was sent
    handDayKeys: ['bookedOn', 'startMsgOn'],
    typed: false,
    autoOnly: true,
    columns: [
      col('workDate', 'Work date', 'date'),
      col('bride', 'Bride', 'text', { max: 120 }),
      col('owner', 'Owner (Nizan / Team)', 'select', { options: ['Nizan', 'Team N'], crm: true }),
      col('bookedOn', 'Booked on', 'date'),
      col('startMsgOn', 'Starting message sent', 'date', { crm: true }),
      col('workStatus', 'Work status'),
    ],
  },
  photos: {
    title: 'Bride photo collection',
    dayKey: 'workDate',
    typed: true,
    columns: [
      col('bride', 'Bride', 'text', { required: true, max: 120 }),
      col('workDate', 'Work date', 'date', { required: true }),
      col('requestedOn', 'Requested on', 'date', { crm: true }),
      col('received', 'Photos received?', 'bool', { crm: true }),
      col('receivedOn', 'Received on', 'date', { crm: true }),
      col('pendingReason', 'Pending reason', 'select', { options: PHOTO_PENDING_REASONS, crm: true }),
    ],
  },
  outsource: {
    title: 'Outsource assignments',
    dayKey: 'workDate',
    typed: true,
    columns: [
      col('workDate', 'Work date', 'date', { required: true }),
      col('client', 'Client', 'text', { required: true, max: 120 }),
      col('artist', 'Outsource artist', 'text', { required: true, max: 80 }),
      col('scope', 'Whole / Partial', 'select', { options: ['Whole', 'Partial'], required: true, crm: true }),
      col('part', 'Part given', 'text', { max: 120, crm: true }),
      col('remarks', 'Remarks', 'text', { max: 300, crm: true }),
    ],
  },
  shoots: {
    title: 'Shoot register',
    dayKey: 'date',
    typed: true,
    columns: [
      col('date', 'Shoot date', 'date', { required: true }),
      col('type', 'Shoot type', 'text', { required: true, max: 80 }),
      col('client', 'Client / brand', 'text', { max: 120 }),
      col('staff', 'Staff', 'text', { max: 200 }),
      col('status', 'Status', 'select', { options: ['Done', 'Planned', 'Cancelled'] }),
    ],
  },
  leave: {
    title: 'Leave register',
    dayKey: 'appliedOn',
    typed: false,
    autoOnly: true,
    columns: [
      col('appliedBy', 'Applied by'),
      col('appliedOn', 'Applied on', 'date'),
      col('from', 'From', 'date'),
      col('to', 'To', 'date'),
      col('reason', 'Reason'),
      col('decision', 'HR decision'),
      col('decidedOn', 'Decided on', 'date'),
    ],
  },
  changes: {
    title: 'Cancelled and postponed works',
    dayKey: 'changedOn',
    typed: true,
    columns: [
      col('client', 'Client', 'text', { required: true, max: 120 }),
      col('originalDate', 'Original date', 'date', { required: true }),
      col('type', 'Type', 'select', { options: ['Cancelled', 'Postponed'], required: true }),
      col('newDate', 'New date', 'date', { crm: true }),
      col('dateNotFixed', 'Date not fixed', 'bool', { crm: true }),
      col('reason', 'Reason', 'text', { max: 300, crm: true }),
      col('updatedBy', 'Updated by', 'text', { max: 80 }),
      col('changedOn', 'Changed on', 'date', { required: true }),
    ],
  },
  staff: {
    title: 'Staff requirement requests',
    dayKey: 'raisedOn',
    typed: true,
    columns: [
      col('raisedOn', 'Raised on', 'date', { required: true, crm: true }),
      col('role', 'Role', 'text', { required: true, max: 80, crm: true }),
      col('count', 'Number needed', 'number', { required: true, min: 1, max: 100, crm: true }),
      col('reason', 'Reason', 'text', { required: true, max: 300, crm: true }),
      col('neededBy', 'Needed by', 'date', { crm: true }),
      col('decision', 'Management decision', 'select', { options: STAFF_DECISIONS, crm: true, management: true }),
    ],
  },
};

export const REGISTER_KEYS = Object.keys(REGISTERS);

/// The register's columns for the app: what to show, and on an AUTO row which ones the CRM may type.
export const registerSpec = (key) => {
  const r = REGISTERS[key];
  return r ? { key, title: r.title, typed: r.typed, autoOnly: r.autoOnly === true, columns: r.columns } : null;
};

/// The cells of [cells] that say something else than [was] (blank, "no" and not there are the same).
export const changedCells = (cells = {}, was = {}) => {
  const plain = (v) => (v == null || v === false ? '' : String(v).trim());
  return Object.keys(cells).filter((k) => plain(cells[k]) !== plain(was?.[k]));
};

const cleanCell = (c, raw) => {
  if (raw === undefined) return { skip: true };
  if (raw === null || raw === '') return { value: c.type === 'bool' ? false : c.type === 'number' ? null : '' };
  switch (c.type) {
    case 'date': {
      const d = str(raw).slice(0, 10);
      return isRealDay(d) ? { value: d } : { error: `${c.label}: choose a date.` };
    }
    case 'bool':
      if (typeof raw === 'boolean') return { value: raw };
      if (['yes', 'true'].includes(str(raw).toLowerCase())) return { value: true };
      if (['no', 'false'].includes(str(raw).toLowerCase())) return { value: false };
      return { error: `${c.label}: yes or no.` };
    case 'number': {
      const n = Number(raw);
      if (!Number.isFinite(n) || !Number.isInteger(n)) return { error: `${c.label}: a whole number.` };
      if (c.min != null && n < c.min) return { error: `${c.label}: at least ${c.min}.` };
      if (c.max != null && n > c.max) return { error: `${c.label}: at most ${c.max}.` };
      return { value: n };
    }
    case 'select': {
      const v = str(raw);
      const hit = (c.options ?? []).find((o) => o.toLowerCase() === v.toLowerCase());
      return hit ? { value: hit } : { error: `${c.label}: choose one of ${c.options.join(', ')}.` };
    }
    default: {
      const v = str(raw);
      if (c.max && v.length > c.max) return { error: `${c.label}: at most ${c.max} characters.` };
      return { value: v };
    }
  }
};

/**
 * The cells of a row as typed: only the register's columns — on an AUTO row ([auto] true) only the CRM's columns. A column only
 * management may set ([management] false) is refused. On a typed row the required columns must be there (merged with [existing]).
 * → { cells } | { error }
 */
export const cleanCells = (key, input, { auto = false, management = false, existing = {} } = {}) => {
  const r = REGISTERS[key];
  if (!r) return { error: 'No such register.' };
  if (auto && !r.columns.some((c) => c.crm)) return { error: 'This register is read only.' };
  const cells = {};
  for (const c of r.columns) {
    if (!(c.key in (input ?? {}))) continue;
    if (auto && !c.crm) continue;
    if (c.management && !management) {
      const was = str(existing?.[c.key]) || 'Pending';
      if (str(input[c.key]) && str(input[c.key]).toLowerCase() !== was.toLowerCase()) return { error: 'Only management decides a staff request.' };
      continue;
    }
    const out = cleanCell(c, input[c.key]);
    if (out.error) return { error: out.error };
    if (!out.skip) cells[c.key] = out.value;
  }
  if (!auto) {
    const merged = { ...existing, ...cells };
    for (const c of r.columns) {
      const v = merged[c.key];
      if (c.required && (v == null || v === '')) return { error: `${c.label} is needed.` };
    }
  }
  const merged = { ...existing, ...cells };
  const rule = rowRule(key, merged, changedCells(cells, existing));
  if (rule) return { error: rule };
  if (key === 'bookings' && !auto) return handBooking(merged);
  return { cells };
};

/**
 * A row added by hand to the bookings register is one count, never a booking:
 *   · a work of Nizan's own (never in this ERP): completed (its work date) or booked (the day it was booked);
 *   · a starting message typed as a number, Nizan's or Team N's (the day it was sent).
 * Team N's works come from Bookings. → { cells } | { error }
 */
const handBooking = ({ bride, owner, workDate, bookedOn, startMsgOn }) => {
  const days = { workDate: str(workDate), bookedOn: str(bookedOn), startMsgOn: str(startMsgOn) };
  const given = Object.keys(days).filter((k) => days[k]);
  const message = given.length === 1 && given[0] === 'startMsgOn';
  if (message && !owner) return { error: 'Whose starting message: Nizan or Team N?' };
  if (!message && owner !== 'Nizan') return { error: 'Bookings come from the ERP — add the booking in Bookings. Only a Nizan work can be added here.' };
  if (!str(bride)) return { error: 'Bride is needed.' };
  if (!given.length) return { error: 'Give the day the work was completed, or the day it was booked.' };
  if (given.length > 1) return { error: 'One row is one count: give the day it was completed, the day it was booked or the day the message was sent, not more than one.' };
  return { cells: { ...days, bride: str(bride), owner, workStatus: message ? 'Message sent' : days.workDate ? 'Completed' : 'Booked' } };
};

/// The rules a single row must keep whenever it is saved (the ones that need a whole week are in utils/crmReportFigures.js) — each only when
/// one of its columns was changed ([touched]), so an older row does not stop another column being filled in.
const rowRule = (key, cells, touched) => {
  const did = (...keys) => keys.some((k) => touched.includes(k));
  if (key === 'outsource' && did('scope', 'part') && cells.scope === 'Partial' && !str(cells.part)) return 'Partial outsource work needs the part given.';
  if (key === 'verification' && did('filledOn', 'sentOn') && cells.filledOn && cells.sentOn && cells.filledOn < cells.sentOn) return 'The filled date is before the sent date.';
  if (key === 'photos' && did('receivedOn', 'requestedOn') && cells.receivedOn && cells.requestedOn && cells.receivedOn < cells.requestedOn) return 'Received before it was requested.';
  if (key === 'changes' && did('newDate', 'originalDate', 'type') && cells.newDate && cells.originalDate && cells.type === 'Postponed' && cells.newDate <= cells.originalDate) {
    return 'A postponed work\'s new date is after its original date.';
  }
  return '';
};

/// The day a row belongs to (its register's date column), for the period and for the week's lock.
export const rowDay = (key, cells) => {
  const r = REGISTERS[key];
  return ([r?.dayKey, ...(r?.handDayKeys ?? [])].map((k) => str(cells?.[k])).find(Boolean) ?? '').slice(0, 10);
};

// ── AUTO rows from the records ─────────────────────────────────────────────────────────────────────────────────────────────────────────
// Each builder → [{ refId, cells, link? }]. The CRM's typed columns are laid over them later (mergeRows).

const NOT_WORK = new Set(['cancelled', 'canceled', 'rejected', 'lost', 'draft', 'pending']);
const lc = (v) => str(v).toLowerCase();

/// A booking's work days (its dates, from the booking or its package items; else its first day).
export const workDaysOf = (b) => {
  const raw = [...(b?.selectedDates ?? []), ...(b?.bookingItems ?? []).flatMap((i) => i?.selectedDates ?? [])];
  const days = [...new Set(raw.map((d) => String(d).slice(0, 10)).filter((d) => DAY_RE.test(d)))].sort();
  if (days.length) return days;
  const first = dayOf(b?.serviceStart ?? b?.bookingDate);
  return first ? [first] : [];
};

/// "Completed" (a live booking whose first day has come, or marked completed), "Booked", "Postponed", "Cancelled".
export const workStatusOf = (b, today) => {
  const s = lc(b?.status);
  if (s === 'cancelled' || s === 'canceled') return 'Cancelled';
  if (s === 'postponed') return 'Postponed';
  if (s === 'completed') return 'Completed';
  const first = workDaysOf(b)[0] ?? '';
  return first && first <= today ? 'Completed' : 'Booked';
};

/// Bookings that were really booked (not a request nobody confirmed, not rejected / lost / a draft).
export const isBooked = (b) => !['rejected', 'lost', 'draft', 'pending'].includes(lc(b?.status));

// a status that says the booking was confirmed at some time (cancelled says nothing: a request nobody confirmed can be cancelled too)
const wasConfirmed = (s) => Boolean(lc(s)) && !NOT_WORK.has(lc(s));

/// A request that was cancelled without anybody confirming it: its history starts as a request and never says it was a booking. (A booking
/// from before the history was kept says nothing either way: it counts, as before.)
export const neverConfirmed = (b) => {
  const steps = b?.statusHistory ?? [];
  if (!['cancelled', 'canceled'].includes(lc(b?.status)) || !steps.length) return false;
  if (steps.some((h) => wasConfirmed(h.status) || wasConfirmed(h.from))) return false;
  return steps.some((h) => ['pending', 'draft'].includes(lc(h.status)) || ['pending', 'draft'].includes(lc(h.from)));
};

/// Since when a booking is one: when the request was confirmed, else the day it was made. null = it never was. (Before that day its client
/// is a new enquiry, after it a follow-up.)
export const bookedSince = (b) => {
  if (!isBooked(b) || neverConfirmed(b)) return null;
  const steps = b.statusHistory ?? [];
  const at = steps.findIndex((h) => wasConfirmed(h.status) || wasConfirmed(h.from));
  const made = b.createdAt ?? steps[0]?.at ?? null;
  // booked before its history starts, or made as a booking
  if (at < 0 || wasConfirmed(steps[at].from) || (at === 0 && !lc(steps[0].from))) return made;
  return steps[at].at ?? made;
};

export const bookingRows = (bookings, today) =>
  bookings.filter((b) => isBooked(b) && !neverConfirmed(b)).map((b) => ({
    refId: idOf(b),
    link: { bookingId: idOf(b), bookingNumber: b.bookingNumber ?? '' },
    cells: {
      workDate: workDaysOf(b)[0] ?? '',
      bride: str(b.customerName),
      owner: companyLabel(b.company),
      bookedOn: dayOf(b.createdAt),
      startMsgOn: '',
      workStatus: workStatusOf(b, today),
    },
  }));

/// Every work done (a live booking whose first day has come) — one row per bride, ticked received when the CRM's care tick says so.
export const photoRows = (bookings, today, photosTicked = () => false) =>
  bookings
    .filter((b) => !NOT_WORK.has(lc(b.status)) && lc(b.status) !== 'postponed' && (workDaysOf(b)[0] ?? '9999') <= today)
    .map((b) => ({
      refId: idOf(b),
      link: { bookingId: idOf(b), bookingNumber: b.bookingNumber ?? '' },
      cells: { bride: str(b.customerName), workDate: workDaysOf(b)[0] ?? '', requestedOn: '', received: photosTicked(idOf(b)) === true, receivedOn: '', pendingReason: '' },
    }));

const TRIAL_STATUS = { scheduled: 'Scheduled', completed: 'Completed', postponed: 'Postponed', cancelled: 'Cancelled' };
export const trialRows = (trials) =>
  trials.map((t) => {
    const names = (t.assignedStaff ?? []).filter((s) => s.roleType !== 'assistant').map((s) => str(s.artistName)).filter(Boolean);
    return {
      refId: idOf(t),
      link: { trialId: idOf(t), trialNumber: t.trialNumber ?? '' },
      cells: {
        bookedOn: dayOf(t.createdAt),
        trialDate: str(t.trialDate).slice(0, 10),
        bride: str(t.clientName),
        artist: [...new Set(names)].join(', '),
        status: TRIAL_STATUS[lc(t.status)] ?? 'Scheduled',
        complaint: '',
        action: '',
        resolved: false,
      },
    };
  });

/// A submitted review: its overall stars, the bride's own words, negative = 1–2 stars or marked a complaint, the lead artist.
export const reviewRows = (reviews) =>
  reviews.map((r) => {
    const stars = Number(r.overall) >= 1 ? Math.min(5, Math.round(Number(r.overall))) : null;
    return {
      refId: idOf(r),
      link: { reviewId: idOf(r), bookingId: idOf(r.booking), bookingNumber: r.bookingNumber ?? '' },
      cells: {
        date: dayOf(r.submittedAt ?? r.updatedAt),
        client: str(r.brideName),
        stars,
        comment: str(r.couldBeBetter) || str(r.likedMost) || str(r.testimonial),
        negative: (stars != null && stars <= 2) || r.complaint === true,
        member: str(r.artistName) || str(r.teamMember?.name),
        action: str(r.managerComments),
      },
    };
  });

/// [rows] from utils/associateWorks.js workRows; [inHouseOn](bookingId) → does an in-house artist work on it too (then the work is partial).
export const outsourceRows = (rows, inHouseOn = () => false) =>
  rows.map((w) => {
    const whole = !inHouseOn(w.bookingId);
    const part = whole ? 'Full work' : [str(w.role), ...(w.services ?? []).map(str)].filter(Boolean)[0] ?? '';
    return {
      refId: `${w.bookingId}|${w.associateId}`,
      link: { bookingId: w.bookingId, bookingNumber: w.bookingNumber ?? '' },
      cells: { workDate: w.firstDay, client: str(w.customerName), artist: str(w.associateName), scope: whole ? 'Whole' : 'Partial', part, remarks: '' },
    };
  });

export const shootRows = (shoots, today) =>
  shoots.map((s) => {
    const st = lc(s.status);
    const status = st === 'cancelled' ? 'Cancelled' : st === 'completed' || s.shootDate <= today ? 'Done' : 'Planned';
    return {
      refId: idOf(s),
      link: { shootId: idOf(s) },
      cells: {
        date: s.shootDate,
        type: str(s.shootType) || 'Shoot',
        client: str(s.title),
        staff: [...new Set((s.crew ?? []).map((c) => str(c.name)).filter(Boolean))].join(', '),
        status,
      },
    };
  });

const LEAVE_DECISION = { approved: 'Sanctioned', rejected: 'Rejected', pending: 'Pending', cancelled: 'Cancelled' };
export const leaveRows = (leaves) =>
  leaves.map((l) => ({
    refId: idOf(l),
    cells: {
      appliedBy: str(l.employeeName),
      appliedOn: dayOf(l.createdAt),
      from: dayOf(l.fromDate),
      to: dayOf(l.toDate),
      reason: str(l.reason) || str(l.leaveTypeName),
      decision: LEAVE_DECISION[lc(l.status)] ?? 'Pending',
      decidedOn: dayOf(l.decidedAt),
    },
  }));

/// The day a booking became cancelled / postponed, and by whom: the last such step in its history, else cancelledAt / updatedAt.
export const changeOf = (b) => {
  const want = lc(b.status) === 'postponed' ? 'postponed' : 'cancelled';
  const steps = (b.statusHistory ?? []).filter((h) => lc(h.status) === want || (want === 'cancelled' && lc(h.status) === 'canceled'));
  const last = steps[steps.length - 1];
  return { day: dayOf(last?.at ?? (want === 'cancelled' ? b.cancelledAt : null) ?? b.updatedAt), by: str(last?.byName) };
};

const changeType = (s) => (lc(s) === 'postponed' ? 'Postponed' : ['cancelled', 'canceled'].includes(lc(s)) ? 'Cancelled' : '');

/**
 * Every time a work was postponed, and its cancelling if it is cancelled now — oldest first. A postponed work stays in the month it was
 * postponed in after its new date is fixed (the booking is confirmed again, or even cancelled later); one put back on the same day was not
 * postponed. → [{ type, day, by, originalDate, newDate, dateNotFixed }] — originalDate '' = the booking no longer says it (postponed before
 * 2027-01-01, when the day was not kept in the history).
 */
export const changeStepsOf = (b) => {
  const now = changeType(b?.status);
  const first = workDaysOf(b)[0] ?? '';
  const history = b?.statusHistory ?? [];
  const put = history.filter((h) => changeType(h.status) === 'Postponed');
  const steps = [];
  put.forEach((h, i) => {
    const was = str(h.workDate).slice(0, 10);
    const open = now === 'Postponed' && i === put.length - 1; // it still waits for its new date
    const moved = i < put.length - 1 ? str(put[i + 1].workDate).slice(0, 10) : now === 'Cancelled' ? '' : first; // the day it went to
    if (!open && was && moved === was) return;
    const newDate = open && !(was && moved > was) ? '' : moved;
    steps.push({ type: 'Postponed', day: dayOf(h.at), by: str(h.byName), originalDate: was || (open ? first : ''), newDate, dateNotFixed: !open && !newDate });
  });
  if (now === 'Postponed' && !put.length) steps.push({ type: now, ...changeOf(b), originalDate: first, newDate: '', dateNotFixed: false });
  if (now === 'Cancelled' && !neverConfirmed(b)) steps.push({ type: now, ...changeOf(b), originalDate: first, newDate: '', dateNotFixed: false });
  // the same thing twice on a day is one
  return steps.filter((s, i) => !steps.slice(i + 1).some((x) => x.type === s.type && x.day === s.day));
};

/// One row per change ([changeStepsOf]). The booking's first change has the booking's own id; a later one adds what and when.
export const changeRows = (bookings) =>
  bookings.flatMap((b) =>
    changeStepsOf(b).map((s, i) => ({
      refId: i === 0 ? idOf(b) : `${idOf(b)}|${s.type}|${s.day}`,
      link: { bookingId: idOf(b), bookingNumber: b.bookingNumber ?? '' },
      cells: {
        client: str(b.customerName),
        originalDate: s.originalDate,
        type: s.type,
        newDate: s.newDate,
        dateNotFixed: s.dateNotFixed,
        reason: s.type === 'Cancelled' ? (CANCEL_REASON_LABEL[b.cancelReason] ?? '') : '',
        updatedBy: s.by,
        changedOn: s.day,
      },
    }))
  );

/**
 * The CRM's client work as rows: one per client and day. [events]: { at, client (key), name, type (one of SUPPORT_TYPES), byName, open }.
 * A client met twice on a day keeps the weightiest type (a new enquiry, then an issue, then a follow-up) and is Open if any of it is.
 */
const TYPE_RANK = { 'New enquiry': 3, 'Support / issue': 2, 'Follow-up': 1 };
export const supportRows = (events) => {
  const byKey = new Map();
  for (const e of events) {
    if (!e?.client) continue;
    const day = dayOf(e.at);
    if (!day) continue;
    const key = `${day}|${e.client}`;
    const row = byKey.get(key);
    if (!row) {
      byKey.set(key, { refId: key, clientKey: e.client, cells: { date: day, client: str(e.name) || 'Client', type: e.type, handledBy: str(e.byName), status: e.open ? 'Open' : 'Closed' } });
      continue;
    }
    if ((TYPE_RANK[e.type] ?? 0) > (TYPE_RANK[row.cells.type] ?? 0)) row.cells.type = e.type;
    if (e.open) row.cells.status = 'Open';
    if (!row.cells.handledBy && e.byName) row.cells.handledBy = str(e.byName);
    if (row.cells.client === 'Client' && e.name) row.cells.client = str(e.name);
  }
  return [...byKey.values()];
};

// ── putting the CRM's typing over the records ──────────────────────────────────────────────────────────────────────────────────────────

/// A person's name for matching: lower case, single spaces.
const nameKey = (v) => str(v).toLowerCase().replace(/\s+/g, ' ');

/**
 * What makes a row added by hand the same as a row from the ERP in [key]'s register (the same person on the same day): one shared key is
 * enough — [] when the register has no ERP rows to match (verification, staff) or the row has no name or day. A hand row the ERP also has is
 * counted once (the ERP's row counts); the hand row stays in the register, marked.
 *   outsource  the artist too: two outside artists can share a bride
 *   bookings   a Nizan work or a starting message typed by hand, and the same bride's booking (the same owner): by what the row counts
 *   changes    a postponed work whose original day the booking no longer says: by the day it was changed on, or its new day
 */
export const dupKeysOf = (key, cells = {}) => {
  const k = (...parts) => (parts.every((p) => str(p)) ? [parts.map(nameKey).join('|')] : []);
  const d = (v) => str(v).slice(0, 10);
  switch (key) {
    case 'support':
    case 'reviews':
      return k(cells.client, d(cells.date));
    case 'photos':
      return k(cells.bride, d(cells.workDate));
    case 'outsource':
      return k(cells.client, d(cells.workDate), cells.artist);
    case 'shoots':
      return k(cells.client || cells.type, d(cells.date));
    case 'changes':
      return [
        ...k(cells.client, d(cells.originalDate)),
        ...(cells.type === 'Postponed' && !str(cells.originalDate) ? [...k('changed', cells.client, d(cells.changedOn)), ...k('moved', cells.client, d(cells.newDate))] : []),
      ];
    case 'bookings':
      return [
        ...(cells.workStatus === 'Completed' ? k('done', cells.owner, cells.bride, d(cells.workDate)) : []),
        ...k('booked', cells.owner, cells.bride, d(cells.bookedOn)),
        ...k('sent', cells.owner, cells.bride, d(cells.startMsgOn)),
      ];
    default:
      return [];
  }
};
/// The keys a row added by hand is looked up by (a postponed work also as if its original day were not known — see [dupKeysOf]).
const handKeysOf = (key, cells = {}) => [
  ...dupKeysOf(key, cells),
  ...(key === 'changes' && cells.type === 'Postponed' ? dupKeysOf(key, { ...cells, originalDate: '' }) : []),
];
/// The ERP's row that is the same as a hand row with [cells], among [autoRows]. → the row | null
export const twinOf = (key, cells, autoRows) => {
  const want = new Set(handKeysOf(key, cells));
  return want.size ? (autoRows.find((r) => dupKeysOf(key, r.cells).some((x) => want.has(x))) ?? null) : null;
};

/**
 * The register's rows for the app: AUTO rows with the CRM's columns laid over them ([notes]: CrmRegisterRow docs with a refId), then the
 * rows typed by hand ([typed]: CrmRegisterRow docs without a refId). Newest first. Each row: { id, refId, auto, day, cells, link, by, at };
 * a hand row also carries who added it and why (addedBy, reason) and, when the ERP has the same row, dupOf (that row's refId — it is not
 * counted again). A support row typed for a client the ERP knows by another key takes the ERP's key, so the client counts once. [twins]:
 * ERP rows outside the range that a hand row in it may be the same as (they are not shown).
 * A blank in a note never hides what the record says, and photos the booking says were collected are received.
 */
export const mergeRows = (key, autoRows, notes = [], typed = [], twins = []) => {
  const r = REGISTERS[key];
  const noteOf = new Map(notes.map((n) => [n.refId, n]));
  const crmKeys = r.columns.filter((c) => c.crm).map((c) => c.key);
  const out = [];
  const autoByDup = new Map();
  const keyByName = new Map();
  for (const a of autoRows) {
    const n = noteOf.get(a.refId);
    const cells = { ...a.cells };
    for (const k of crmKeys) {
      const typedOver = n?.cells?.[k];
      if (typedOver === undefined || ((typedOver === '' || typedOver === null) && str(cells[k]))) continue;
      cells[k] = typedOver;
    }
    if (key === 'photos' && a.cells.received === true) cells.received = true;
    out.push({ id: n ? idOf(n) : '', refId: a.refId, auto: true, day: rowDay(key, cells), cells, link: a.link ?? null, clientKey: a.clientKey ?? '', by: n?.updatedByName ?? '', at: n?.updatedAt ?? null });
    for (const d of dupKeysOf(key, cells)) if (!autoByDup.has(d)) autoByDup.set(d, a.refId);
    if (key === 'support' && a.clientKey && nameKey(cells.client) && !keyByName.has(nameKey(cells.client))) keyByName.set(nameKey(cells.client), a.clientKey);
  }
  for (const a of twins) for (const d of dupKeysOf(key, a.cells)) if (!autoByDup.has(d)) autoByDup.set(d, a.refId);
  for (const t of typed) {
    const cells = { ...(t.cells ?? {}) };
    // one or two stars is negative, as it is for a review from the form
    if (key === 'reviews' && Number(cells.stars) >= 1 && Number(cells.stars) <= 2) cells.negative = true;
    out.push({
      id: idOf(t),
      refId: '',
      auto: false,
      day: rowDay(key, cells),
      cells,
      link: null,
      clientKey: key === 'support' ? (keyByName.get(nameKey(cells.client)) ?? '') : '',
      by: t.updatedByName || t.createdByName || '',
      at: t.updatedAt ?? null,
      addedBy: t.createdByName || t.updatedByName || '',
      addedAt: t.createdAt ?? null,
      reason: str(t.reason),
      dupOf: handKeysOf(key, cells).map((d) => autoByDup.get(d)).find(Boolean) ?? '',
    });
  }
  const name = (x) => String(x.cells.client ?? x.cells.bride ?? x.cells.appliedBy ?? x.cells.role ?? '');
  return out.sort((a, b) => b.day.localeCompare(a.day) || name(a).localeCompare(name(b)));
};

/// A typed row's client key (repeat contacts count once): its name, lower-cased.
export const typedClientKey = (name) => (str(name) ? `n:${str(name).toLowerCase().replace(/\s+/g, ' ')}` : '');

/// Rows whose day is in [from, to] (IST days, inclusive).
export const inRange = (rows, from, to, keyOf = (r) => r.day) => rows.filter((r) => {
  const d = keyOf(r);
  return d && d >= from && d <= to;
});
