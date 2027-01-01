// FIXED EXPENSES (Administrative Expenses → Fixed expenses; the user, 2026-12-31: "fixed forcast expense of adminstration").
// A cost entered once (rent, electricity, internet…) and what it is expected to be in each month, against the bills really recorded.
// Pure rules — tests/fixedExpenses.test.js; services/fixedExpenses.js loads and saves.
//
//   AMOUNT of a month   that month's own amount when somebody set one (0 = not due that month); else
//                       'fixed'   → the amount in force that month (a rise counts from its month on, earlier months keep theirs)
//                       'average' → the average of the last 3 bills before it; the typed estimate until there is a bill
//   A BILL COUNTS       when it was recorded from the month's row or picked for it; else by itself when it has the same expense head and
//                       the same vendor (two fixed expenses with both the same: the one of the bill's department, else the one named in
//                       its title, else none: a cost wrongly shown as paid is worse than one shown as not paid yet)
//                       HRA (head 5010) is paid on the HRA screen: its payments count by themselves
//   STATUS              paid (an approved bill) · part (HRA only: it is paid person by person) · waiting (recorded, not approved yet) ·
//                       skipped (not due that month) · late (no bill and the due day has passed) · due
//   LEFT TO PAY         due / late: the expected amount · waiting: the bill's own amount · paid: only what is still not approved
//                       (HRA: what is left of the expected amount until the due day)
//   Money is what leaves the bank: a bill's amount plus its GST when the GST was recorded apart.

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const EVERY_MONTHS = [1, 2, 3, 6, 12];
export const HRA_HEAD = '5010';
/** Bills the average is taken from, and how far back it looks for them. */
export const AVERAGE_BILLS = 3;
export const AVERAGE_LOOKBACK = 12;
/** Months the Finance Head forecast (and the tab, by default) looks back for a cost that was never paid. */
export const LATE_MONTHS = 3;
export const MAX_WINDOW = 36;

// Heads already forecast from somewhere else: entered here as well, they would be counted twice.
const ELSEWHERE = new Map([
  ['SAL-01', 'Salaries are already forecast from the payroll, so they are not added here.'],
  ['5020', 'Incentives are paid with the salary, which is already forecast from the payroll.'],
  ['5030', 'Room rent allowance is paid with the salary, which is already forecast from the payroll.'],
  ['SUB-01', 'Add it on the Subscriptions screen instead: subscriptions are already forecast from there.'],
  ['SRT-01', 'A sales return is not a fixed expense.'],
]);
export const headRefusal = (code) => ELSEWHERE.get(code) ?? '';

const pad = (n) => String(n).padStart(2, '0');
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export const isMonth = (m) => MONTH_RE.test(String(m ?? ''));
const monthNum = (m) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;
export const addMonths = (m, n) => {
  const t = monthNum(m) + n;
  return `${Math.floor(t / 12)}-${pad((t % 12) + 1)}`;
};
export const monthsBetween = (a, b) => monthNum(b) - monthNum(a);
const lastDayOf = (m) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate();
export const dueDayIn = (m, dom) => `${m}-${pad(Math.min(dom, lastDayOf(m)))}`;
/** 'Kerala  State Elec. Board' and 'kerala state elec board' are the same vendor. */
export const nameKey = (v) => String(v ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Is [m] a month the expense comes in? (its first month, then every everyMonths, up to its last month) */
export const isDueMonth = (f, m) =>
  m >= f.startMonth && (!f.endMonth || m <= f.endMonth) && monthsBetween(f.startMonth, m) % (f.everyMonths || 1) === 0;

export const dueMonths = (f, from, to) => {
  const out = [];
  for (let m = from > f.startMonth ? from : f.startMonth; m <= to && (!f.endMonth || m <= f.endMonth); m = addMonths(m, 1)) if (isDueMonth(f, m)) out.push(m);
  return out;
};

/** The typed amount in force in [m]. */
export const rateAt = (rates, m) => {
  const list = [...(rates ?? [])].sort((a, b) => a.from.localeCompare(b.from));
  return ([...list].reverse().find((r) => r.from <= m) ?? list[0])?.amount ?? 0;
};

/** [amount] from month [from] on; the months before keep what they had. */
export const withRate = (rates, from, amount) => {
  const before = (rates ?? []).filter((r) => r.from < from).sort((a, b) => a.from.localeCompare(b.from)).map(({ from: f, amount: a }) => ({ from: f, amount: a }));
  if (before.length && before[before.length - 1].amount === amount) return before;
  return [...before, { from, amount }];
};

/** One month's own amount; null takes it away again. */
export const withOverride = (overrides, month, amount) => {
  const rest = (overrides ?? []).filter((o) => o.month !== month).map(({ month: m, amount: a }) => ({ month: m, amount: a }));
  return (amount == null ? rest : [...rest, { month, amount }]).sort((a, b) => a.month.localeCompare(b.month));
};

const amountOf = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : round2(v));

/**
 * What the form sent, checked: { value } to save, or { error }. [prev] = the saved record on an edit; [thisMonth] = 'YYYY-MM'.
 * On an edit, a new amount counts from body.amountFrom (this month unless said).
 */
export const cleanFixedExpense = (body = {}, { prev = null, thisMonth } = {}) => {
  const pick = (k, d) => (body[k] !== undefined ? body[k] : prev ? prev[k] : d);
  const name = text(pick('name', ''), 80);
  if (!name) return { error: 'Give the fixed expense a name, such as Office rent.' };
  const expenseHead = text(pick('expenseHead', ''), 20);
  if (!expenseHead) return { error: 'Choose an expense head.' };
  const refused = headRefusal(expenseHead);
  if (refused) return { error: refused };
  const vendor = text(pick('vendor', ''), 80);
  if (!nameKey(vendor) && expenseHead !== HRA_HEAD) return { error: 'Say who is paid (the vendor on the bill). Bills are matched by it.' };
  const basis = pick('basis', 'fixed');
  if (!['fixed', 'average'].includes(basis)) return { error: 'Choose the same amount every time, or the average of the last bills.' };
  const everyMonths = Number(pick('everyMonths', 1));
  if (!EVERY_MONTHS.includes(everyMonths)) return { error: 'It can come every 1, 2, 3, 6 or 12 months.' };
  const dueDay = Number(pick('dueDay', 1));
  if (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31) return { error: 'The due day is a day of the month, 1 to 31.' };
  const startMonth = String(pick('startMonth', thisMonth) ?? '');
  if (!isMonth(startMonth)) return { error: 'Choose the first month.' };
  const endMonth = String(pick('endMonth', '') ?? '');
  if (endMonth && !isMonth(endMonth)) return { error: 'Choose the last month, or leave it empty.' };
  if (endMonth && endMonth < startMonth) return { error: 'The last month is before the first month.' };

  let rates = (prev?.rates ?? []).map(({ from, amount }) => ({ from, amount }));
  if (body.amount !== undefined || !prev) {
    const amount = amountOf(body.amount);
    if (amount == null || amount <= 0) return { error: basis === 'average' ? 'Type an estimate. It is used until there are bills to average.' : 'Type the amount.' };
    if (amount > 1e9) return { error: 'That amount is too large.' };
    if (!prev) rates = [{ from: startMonth, amount }];
    else {
      const asked = body.amountFrom === undefined || body.amountFrom === '' ? thisMonth : String(body.amountFrom);
      if (!isMonth(asked)) return { error: 'Choose the month the new amount counts from.' };
      const from = asked < startMonth ? startMonth : asked;
      if (rateAt(rates, from) !== amount || rates.some((r) => r.from > from)) rates = withRate(rates, from, amount);
    }
  }
  return {
    value: {
      name,
      department: text(pick('department', 'General'), 60) || 'General',
      expenseHead,
      vendor,
      basis,
      everyMonths,
      dueDay,
      startMonth,
      endMonth,
      rates,
      notes: text(pick('notes', ''), 300),
    },
  };
};

// ── the bills ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What a bill took from the bank: its amount, plus the GST when that was recorded apart. */
export const billMoney = (e) => round2((Number(e.amount) || 0) + (e.gstType === 'gst' ? Number(e.gstAmount) || 0 : 0));

/** The month of the expense a bill of [m] is for: its own month, or the due month before it when it does not come every month. */
const slotOf = (f, m) => {
  if (m < f.startMonth || (f.everyMonths || 1) === 1) return m;
  const n = monthsBetween(f.startMonth, m);
  return addMonths(f.startMonth, n - (n % f.everyMonths));
};

/** Which fixed expense an unlinked bill is for, or null (see "A BILL COUNTS" above). */
const ownerOf = (fixed, e) => {
  if (e.fixedOff) return null;
  const hra = e.source === 'hra';
  const key = nameKey(e.vendor);
  if (!hra && !key) return null;
  let list = fixed.filter((f) => (hra ? f.expenseHead === HRA_HEAD : f.expenseHead === e.expenseHead && nameKey(f.vendor) === key));
  // HRA is paid per person: one line for everybody ('General') takes every department that has no line of its own
  if (hra) {
    const own = list.filter((f) => f.department === e.department);
    list = own.length ? own : list.filter((f) => f.department === 'General');
    return list.length === 1 ? list[0] : null;
  }
  if (list.length > 1) {
    const dept = list.filter((f) => f.department === e.department);
    if (dept.length) list = dept;
  }
  if (list.length > 1) {
    const title = nameKey(e.title);
    list = list.filter((f) => title.includes(nameKey(f.name)));
  }
  return list.length === 1 ? list[0] : null;
};

/**
 * The recorded bills of each fixed expense: Map(fixed id → Map('YYYY-MM' → [bill])).
 * expenses: AdminExpense rows with `day` (IST). A rejected one never counts. bill = { id, title, vendor, day, amount, status, linked, hra }.
 */
export const matchBills = (fixed, expenses) => {
  const out = new Map(fixed.map((f) => [String(f._id), new Map()]));
  for (const e of expenses ?? []) {
    if (e.status === 'rejected' || !e.day) continue;
    const linked = !!e.fixedExpenseId;
    const f = linked ? fixed.find((x) => String(x._id) === String(e.fixedExpenseId)) : ownerOf(fixed, e);
    if (!f) continue;
    const month = linked && isMonth(e.fixedMonth) ? e.fixedMonth : slotOf(f, e.day.slice(0, 7));
    const months = out.get(String(f._id));
    if (!months.has(month)) months.set(month, []);
    months.get(month).push({
      id: String(e._id), title: e.title ?? '', vendor: e.vendor ?? '', day: e.day, amount: billMoney(e), status: e.status, linked, hra: e.source === 'hra',
    });
  }
  return out;
};

const sumOf = (rows) => round2(rows.reduce((s, r) => s + r.amount, 0));

/** The average of the last 3 months with a bill before [month] (this month's counts for the months after it): { amount, months } or null. */
export const averageBefore = (bills, month, thisMonth) => {
  const last = month <= thisMonth ? addMonths(month, -1) : thisMonth;
  const first = addMonths(last, 1 - AVERAGE_LOOKBACK);
  const months = [...(bills?.keys() ?? [])].filter((m) => m >= first && m <= last && sumOf(bills.get(m)) > 0).sort().slice(-AVERAGE_BILLS);
  if (!months.length) return null;
  return { amount: Math.round(months.reduce((s, m) => s + sumOf(bills.get(m)), 0) / months.length), months };
};

/** What the expense is expected to be in [month]: { amount, from: 'month' | 'fixed' | 'average' | 'estimate', months? }. */
export const expectedAmount = (f, month, bills, thisMonth) => {
  const own = (f.overrides ?? []).find((o) => o.month === month);
  if (own) return { amount: round2(own.amount), from: 'month' };
  if (f.basis === 'average') {
    const avg = averageBefore(bills, month, thisMonth);
    if (avg) return { amount: avg.amount, from: 'average', months: avg.months };
    return { amount: round2(rateAt(f.rates, month)), from: 'estimate' };
  }
  return { amount: round2(rateAt(f.rates, month)), from: 'fixed' };
};

/** HRA is paid per person: shown as one bill with how many, never the names (the CEO login reads this list too). */
const foldHra = (bills) => {
  const hra = bills.filter((b) => b.hra);
  if (!hra.length) return bills;
  const fold = (rows, status) =>
    rows.length ? [{ id: '', title: `House rent allowance (${rows.length} ${rows.length === 1 ? 'person' : 'people'})`, vendor: '', day: rows.map((r) => r.day).sort().pop(), amount: sumOf(rows), status, linked: false, hra: true }] : [];
  return [...bills.filter((b) => !b.hra), ...fold(hra.filter((b) => b.status === 'approved'), 'approved'), ...fold(hra.filter((b) => b.status !== 'approved'), 'pending')];
};

/**
 * Every month of every fixed expense from [from] to [to] ('YYYY-MM'), by due day.
 * line = { fixedId, month, day, forecast, basis, basedOn, status, left, actual, approved, bills, difference (actual − forecast, null without a bill) }
 */
export const linesFor = (fixed, matched, { from, to, today }) => {
  const thisMonth = today.slice(0, 7);
  const out = [];
  for (const f of fixed) {
    const bills = matched.get(String(f._id)) ?? new Map();
    for (const month of dueMonths(f, from, to)) {
      const exp = expectedAmount(f, month, bills, thisMonth);
      const list = [...(bills.get(month) ?? [])].sort((a, b) => a.day.localeCompare(b.day));
      const day = dueDayIn(month, f.dueDay);
      const actual = sumOf(list);
      const approved = sumOf(list.filter((b) => b.status === 'approved'));
      const hraLeft = f.expenseHead === HRA_HEAD && day >= today ? round2(Math.max(0, exp.amount - approved)) : 0;
      let status;
      let left;
      if (!list.length) {
        status = exp.from === 'month' && exp.amount === 0 ? 'skipped' : day < today ? 'late' : 'due';
        left = exp.amount;
      } else if (approved > 0 || list.some((b) => b.status === 'approved')) {
        left = Math.max(hraLeft, round2(actual - approved));
        status = hraLeft > 0 ? 'part' : 'paid';
      } else {
        left = Math.max(hraLeft, actual);
        status = 'waiting';
      }
      out.push({
        fixedId: String(f._id), month, day, forecast: exp.amount, basis: exp.from, basedOn: exp.months ?? [], status, left, actual, approved,
        bills: foldHra(list), difference: list.length ? round2(actual - exp.amount) : null,
      });
    }
  }
  return out.sort((a, b) => a.day.localeCompare(b.day) || b.forecast - a.forecast);
};
