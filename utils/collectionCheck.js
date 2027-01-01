// Artist Finance → "Month check" (2026-12-04, pure; tests/collectionCheck.test.js): every work of a month and the balance its
// artists should bring back — logged or not, checked or not — so Accounts can see in one screen who has not logged, what is
// waiting for a check, what came in short, and what is still to come (the forecast).
//
// The rules:
//  • A booking's balance is due on its LAST work day; the booking is in the month of that day (each booking in one month only).
//  • Expected = price − discount − advance (what the artists should collect; ≤ ₹0.50 = nothing to collect).
//  • Every collection logged against the booking counts, whatever its date (part may be collected on an earlier day).
//    Pending + verified = logged; rejected ones are listed but never counted.
//  • The state, first match wins:
//      waiting      a collection is logged and not checked yet — Accounts to verify
//      nothing_due  nothing to collect (paid in full up front)
//      settled      verified covers the expected balance
//      upcoming     the due day is still ahead (the forecast) — whatever is logged so far is counted
//      not_logged   the due day has passed and nothing is logged (rejected only counts as nothing)
//      short        the due day has passed, verified is less than expected
//  • Who should log: the booking's lead artist(s) (all its artists when no lead is marked). The month's per-artist table counts a
//    work under its FIRST lead only, so its figures add up to the month's.
import { artistsOf } from './workArtists.js';
import { eventDaysOf } from './crmCare.js';
import { collectorKey, collectorName } from './collector.js';

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const PAISA = 0.5; // a difference under 50 paise is no difference
const lc = (v) => String(v ?? '').trim().toLowerCase();
const idOf = (v) => (v == null ? '' : String(v._id ?? v));

/// Bookings with no balance to collect on their days: not confirmed, called off, or moved to a date not known yet.
const NOT_DUE = new Set(['cancelled', 'canceled', 'rejected', 'lost', 'draft', 'pending', 'postponed']);
export const isCollectable = (booking) => !NOT_DUE.has(lc(booking?.status));

export const STATES = ['waiting', 'not_logged', 'short', 'upcoming', 'settled', 'nothing_due'];

/// The day the balance is due: the booking's last work day ('' when it has none).
export const dueDayOf = (booking) => {
  const days = eventDaysOf(booking);
  return days.length ? days[days.length - 1] : '';
};

/// What the artists should collect on the work: price − discount − advance, never below 0.
export const expectedOf = (booking) =>
  Math.max(0, round2((Number(booking?.totalPrice) || 0) - (Number(booking?.discountAmount) || 0) - (Number(booking?.advanceAmount) || 0)));

const dayDiff = (a, b) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000);

/**
 * The state of one work from its figures. [due] and [today] are IST days.
 * → { state, remaining, overBy, daysLate }
 */
export const stateOf = ({ expected, pending, verified, due, today }) => {
  const logged = round2(pending + verified);
  const remaining = Math.max(0, round2(expected - logged));
  const overBy = logged - expected > PAISA ? round2(logged - expected) : 0;
  const past = due !== '' && due <= today;
  const daysLate = past ? Math.max(0, dayDiff(today, due)) : 0;
  let state;
  if (pending > 0) state = 'waiting';
  else if (expected <= PAISA) state = 'nothing_due';
  else if (verified >= expected - PAISA) state = 'settled';
  else if (!past) state = 'upcoming';
  else if (verified <= 0) state = 'not_logged';
  else state = 'short';
  return { state, remaining, overBy, daysLate };
};

/// Who should log the balance: the lead artist(s), else everyone on the work.
export const responsibleOf = (booking) => {
  const team = artistsOf(booking);
  const leads = team.filter((a) => a.roleType === 'lead');
  return leads.length ? leads : team;
};

/**
 * ONE BALANCE FOR THE WHOLE TEAM (the owner, 2027-01-01): what anybody has entered for a work, checked or still waiting, never the
 * rejected. → { state: 'none' | 'part' | 'full', left, by: [{ key, name }], waiting }. It says THAT it is entered and by whom, not how much.
 * The booking's own collectedAmount (the verified total) counts when it is more than the verified entries found.
 */
export const teamEntered = (booking, collections) => {
  const live = (collections ?? []).filter((c) => c.status !== 'rejected');
  const sum = (list) => round2(list.reduce((s, c) => s + (Number(c.amount) || 0), 0));
  const isPending = (c) => (c.status || 'pending') === 'pending';
  const entered = round2(sum(live.filter(isPending)) + Math.max(sum(live.filter((c) => !isPending(c))), Number(booking?.collectedAmount) || 0));
  const left = Math.max(0, round2(expectedOf(booking) - entered));
  const by = new Map();
  for (const c of live) if ((Number(c.amount) || 0) > 0 && !by.has(collectorKey(c))) by.set(collectorKey(c), { key: collectorKey(c), name: collectorName(c) });
  return { state: entered <= PAISA ? 'none' : left > PAISA ? 'part' : 'full', left, by: [...by.values()], waiting: live.some(isPending) };
};

/// Their names for the one who asks: ['you', 'Malu'].
export const enteredByNames = (by, me) => [...new Set(by.map((p) => (me && p.key === idOf(me) ? 'you' : p.name)).filter(Boolean))];

/// Why an artist cannot enter a work's payment again ('' = they can).
export const enteredAlready = (entered, me) => {
  if (entered.state !== 'full') return '';
  const names = enteredByNames(entered.by, me);
  const who = names.length ? ` by ${names.join(' and ')}` : '';
  return `The payment of this work is already entered${who}${entered.waiting ? ', waiting for a check by Accounts' : ''}. If the client paid again, tell Accounts.`;
};

const collectionLine = (c) => ({
  id: idOf(c._id),
  amount: round2(c.amount),
  date: c.date ?? null,
  mode: c.paymentMode || 'cash',
  status: c.status || 'pending',
  employeeId: collectorKey(c), // 'assoc_<id>' when an associate brought it
  by: collectorName(c),
  associate: Boolean(c.associateId),
  feeKept: round2(c.feeKept),
  verifiedByName: String(c.verifiedBy?.name ?? '').trim(),
  receipt: Boolean(c.attachmentUrl),
  notes: c.notes ?? '',
});

/**
 * One row per booking whose due day is in [from, to] (IST days, inclusive).
 * [collections] are every collection logged against those bookings (any date). [reminded] maps a booking id → when its artists were
 * last reminded (optional).
 */
export const checkRows = ({ bookings, collections, from, to, today, reminded = new Map() }) => {
  const byBooking = new Map();
  for (const c of collections ?? []) {
    const k = idOf(c.bookingId);
    if (!k) continue;
    if (!byBooking.has(k)) byBooking.set(k, []);
    byBooking.get(k).push(c);
  }
  const rows = [];
  for (const b of bookings ?? []) {
    if (!isCollectable(b)) continue;
    const due = dueDayOf(b);
    if (!due || due < from || due > to) continue;
    const id = idOf(b._id);
    const list = (byBooking.get(id) ?? []).slice().sort((x, y) => new Date(x.date ?? 0) - new Date(y.date ?? 0));
    const sum = (status) => round2(list.filter((c) => (c.status || 'pending') === status).reduce((s, c) => s + (Number(c.amount) || 0), 0));
    const pending = sum('pending');
    const verified = sum('verified');
    const rejected = sum('rejected');
    const expected = expectedOf(b);
    const { state, remaining, overBy, daysLate } = stateOf({ expected, pending, verified, due, today });
    const team = artistsOf(b);
    rows.push({
      bookingId: id,
      bookingNumber: b.bookingNumber ?? '',
      customerName: b.customerName ?? '',
      phone: b.phone ?? '',
      service: b.service ?? '',
      status: b.status ?? '',
      days: eventDaysOf(b),
      dueDay: due,
      price: round2(b.totalPrice),
      discount: round2(b.discountAmount),
      advance: round2(b.advanceAmount),
      expected,
      pending,
      verified,
      rejected,
      logged: round2(pending + verified),
      remaining,
      overBy,
      state,
      daysLate,
      team,
      responsible: responsibleOf(b),
      collections: list.map(collectionLine),
      remindedAt: reminded.get(id) ?? null,
    });
  }
  return rows.sort((a, b) => a.dueDay.localeCompare(b.dueDay) || a.customerName.localeCompare(b.customerName));
};

/// The month's figures over [rows].
export const checkTotals = (rows) => {
  const t = {
    works: rows.length,
    expected: 0,
    verified: 0,
    pending: 0,
    logged: 0,
    notLogged: 0, // the balance of works whose day passed with nothing logged
    short: 0, // what is missing on works that came in short
    upcoming: 0, // still to come on works ahead (the forecast)
    over: 0,
    counts: Object.fromEntries(STATES.map((s) => [s, 0])),
    pendingCollections: 0,
    pendingByMode: {},
  };
  for (const r of rows) {
    t.expected = round2(t.expected + r.expected);
    t.verified = round2(t.verified + r.verified);
    t.pending = round2(t.pending + r.pending);
    t.logged = round2(t.logged + r.logged);
    t.over = round2(t.over + r.overBy);
    t.counts[r.state] += 1;
    if (r.state === 'not_logged') t.notLogged = round2(t.notLogged + r.remaining);
    if (r.state === 'short') t.short = round2(t.short + r.remaining);
    if (r.state === 'upcoming') t.upcoming = round2(t.upcoming + r.remaining);
    for (const c of r.collections) {
      if (c.status !== 'pending') continue;
      t.pendingCollections += 1;
      const m = (t.pendingByMode[c.mode] ??= { count: 0, amount: 0 });
      m.count += 1;
      m.amount = round2(m.amount + c.amount);
    }
  }
  // Of what was expected, how much is verified (0–100; null when nothing was expected).
  t.verifiedPct = t.expected > 0 ? Math.min(100, Math.round((t.verified / t.expected) * 100)) : null;
  return t;
};

/// Per artist: each work under its first responsible artist ('' = nobody assigned), the ones with most not logged first.
export const checkByArtist = (rows) => {
  const map = new Map();
  for (const r of rows) {
    const who = r.responsible[0] ?? { employeeId: '', name: '' };
    const k = who.employeeId || '';
    if (!map.has(k)) {
      map.set(k, { employeeId: k, name: who.name || (k ? 'Artist' : 'No artist assigned'), works: 0, expected: 0, verified: 0, pending: 0, notLoggedCount: 0, notLogged: 0, shortCount: 0, waitingCount: 0 });
    }
    const a = map.get(k);
    a.works += 1;
    a.expected = round2(a.expected + r.expected);
    a.verified = round2(a.verified + r.verified);
    a.pending = round2(a.pending + r.pending);
    if (r.state === 'not_logged') {
      a.notLoggedCount += 1;
      a.notLogged = round2(a.notLogged + r.remaining);
    }
    if (r.state === 'short') a.shortCount += 1;
    if (r.state === 'waiting') a.waitingCount += 1;
  }
  return [...map.values()].sort((x, y) => y.notLoggedCount - x.notLoggedCount || y.notLogged - x.notLogged || y.works - x.works || x.name.localeCompare(y.name));
};

/// Does [row] belong to artist [employeeId] (on the team, or logged one of its collections)?
export const rowHasArtist = (row, employeeId) =>
  !employeeId || row.team.some((a) => a.employeeId === employeeId) || row.collections.some((c) => c.employeeId === employeeId);

/**
 * The accounts each pending collection goes to in "Verify all": [accounts] maps a payment mode → a Bank & Cash account id; a mode
 * with none chosen falls back to accounts.other, then to nothing (the server's old cash / bank rule).
 */
export const accountForMode = (accounts, mode) => {
  const a = accounts && typeof accounts === 'object' ? accounts : {};
  return String(a[mode] || a.other || '');
};
