// The CEO dashboard's rules (pure — tests/ceoBooks.test.js): fiscal years, which year a request may see, the cash flow month by month
// and the top expenses. The figures themselves come from services/ceoBooks.js.
import { CEO_BOOKS_SECTIONS } from '../models/CeoBooksSetting.js';

const pad = (n) => String(n).padStart(2, '0');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const lastDayOf = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m 1-12

/** The fiscal year [fy] (the calendar year it starts in) for a year starting in [startMonth]: its days and its name. */
export const fyRange = (fy, startMonth = 4) => {
  const endYear = startMonth === 1 ? fy : fy + 1;
  const endMonth = startMonth === 1 ? 12 : startMonth - 1;
  return {
    fy,
    from: `${fy}-${pad(startMonth)}-01`,
    to: `${endYear}-${pad(endMonth)}-${pad(lastDayOf(endYear, endMonth))}`,
    label: startMonth === 1 ? `FY ${fy}` : `FY ${fy}-${String(fy + 1).slice(2)}`,
  };
};

/** The fiscal year a day (YYYY-MM-DD) falls in. */
export const fiscalYearOf = (day, startMonth = 4) => {
  const y = Number(String(day).slice(0, 4));
  const m = Number(String(day).slice(5, 7));
  return fyRange(m >= startMonth ? y : y - 1, startMonth);
};

/** The 12 months of a fiscal year, as 'YYYY-MM', in order. */
export const fyMonths = (range) => {
  const out = [];
  let y = Number(range.from.slice(0, 4));
  let m = Number(range.from.slice(5, 7));
  for (let i = 0; i < 12; i += 1) {
    out.push(`${y}-${pad(m)}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
};

/** "Apr 2026" for '2026-04'. */
export const monthLabel = (key) => `${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;

/** The setup as the screens read it, whatever is (or is not) stored: April, locked, every section on. */
export const settingView = (s = {}) => ({
  fyStartMonth: Number.isInteger(s?.fyStartMonth) && s.fyStartMonth >= 1 && s.fyStartMonth <= 12 ? s.fyStartMonth : 4,
  lockFy: s?.lockFy !== false,
  sections: Object.fromEntries(CEO_BOOKS_SECTIONS.map((k) => [k, s?.sections?.[k] !== false])),
  companyName: String(s?.companyName ?? '').trim(),
  updatedByName: s?.updatedByName || '',
  updatedAt: s?.updatedAt ?? null,
});

/** A setup sent by a screen → { value } (only what may be set) or { error }. Every part is optional: what is left out stays. */
export const cleanSetting = (body = {}) => {
  const value = {};
  if (body.fyStartMonth !== undefined) {
    const m = Number(body.fyStartMonth);
    if (!Number.isInteger(m) || m < 1 || m > 12) return { error: 'Choose the month the fiscal year starts.' };
    value.fyStartMonth = m;
  }
  if (body.companyName !== undefined) {
    if (typeof body.companyName !== 'string' || body.companyName.trim().length > 120) return { error: 'The company name is up to 120 letters.' };
    value.companyName = body.companyName.trim();
  }
  if (body.lockFy !== undefined) {
    if (typeof body.lockFy !== 'boolean') return { error: 'Say whether the fiscal year is locked.' };
    value.lockFy = body.lockFy;
  }
  if (body.sections !== undefined) {
    if (!body.sections || typeof body.sections !== 'object' || Array.isArray(body.sections)) return { error: 'Choose the sections to show.' };
    for (const [k, v] of Object.entries(body.sections)) {
      if (!CEO_BOOKS_SECTIONS.includes(k)) return { error: 'Choose the sections from the list.' };
      if (typeof v !== 'boolean') return { error: 'Say whether each section shows.' };
      value[`sections.${k}`] = v;
    }
  }
  return { value };
};

/**
 * The fiscal year a request sees. Locked: this fiscal year, whatever was asked. Unlocked: the year asked (`fy`, the year it starts) among
 * this one and the two before it, else this one. → { range, locked, options: [range…] } — `options` is what the screen may offer.
 */
export const resolveFy = ({ fy, setting, today }) => {
  const s = settingView(setting);
  const current = fiscalYearOf(today, s.fyStartMonth);
  if (s.lockFy) return { range: current, locked: true, options: [current] };
  const options = [current, fyRange(current.fy - 1, s.fyStartMonth), fyRange(current.fy - 2, s.fyStartMonth)];
  const asked = Number(fy);
  return { range: options.find((o) => o.fy === asked) ?? current, locked: false, options };
};

/**
 * The cash flow of a fiscal year, month by month, like Zoho's: the balance at its start, each month's money in and out, the balance at
 * each month's end. The balances are worked BACK from today's cash + bank ([closingNow], what Banking shows) less what moved after the
 * year ([afterNet]), so the last figure is always today's balance (or the balance on the year's last day) and every line adds up.
 * [startDay]: the first day a balance is known for every bank and cash account (the balances entered on the Bank & Cash screen) — the
 * months before it are left unknown rather than guessed: the books then hold the money in, not the money out.
 * [moves]: Map 'YYYY-MM' → { in, out } (only what moved from [startDay]).
 * → { startsOn, opening, incoming, outgoing, closing, months: [{ key, label, known, opening, in, out, closing }] }
 */
export const cashFlowYear = ({ months, moves, closingNow, afterNet = 0, startDay = null }) => {
  const startKey = startDay ? startDay.slice(0, 7) : months[0];
  const known = (k) => k >= startKey;
  const net = months.filter(known).reduce((t, k) => t + (moves.get(k)?.in ?? 0) - (moves.get(k)?.out ?? 0), 0);
  const closing = round2(closingNow - afterNet);
  const opening = round2(closing - net);
  let bal = opening;
  const rows = months.map((key) => {
    if (!known(key)) return { key, label: monthLabel(key), known: false, opening: 0, in: 0, out: 0, closing: 0 };
    const m = moves.get(key) ?? { in: 0, out: 0 };
    const row = { key, label: monthLabel(key), known: true, opening: round2(bal), in: round2(m.in), out: round2(m.out) };
    bal += m.in - m.out;
    row.closing = round2(bal);
    return row;
  });
  const shown = rows.filter((r) => r.known);
  return {
    startsOn: startDay ?? `${months[0]}-01`,
    opening,
    incoming: round2(shown.reduce((t, r) => t + r.in, 0)),
    outgoing: round2(shown.reduce((t, r) => t + r.out, 0)),
    closing,
    months: rows,
  };
};

/** The top [n] expenses of the year (largest first) and the rest as "Others", each with its share of the total. */
export const topExpenses = (rows, n = 5) => {
  const list = (rows ?? []).filter((r) => r.amount > 0.5).sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
  const total = round2(list.reduce((t, r) => t + r.amount, 0));
  const share = (a) => (total > 0 ? Math.round((a / total) * 10000) / 100 : 0);
  const top = list.slice(0, n).map((r) => ({ name: r.name, amount: round2(r.amount), share: share(r.amount) }));
  const rest = round2(list.slice(n).reduce((t, r) => t + r.amount, 0));
  return { total, items: rest > 0 ? [...top, { name: 'Others', amount: rest, share: share(rest), others: true }] : top };
};

/** Every month of the year with its income and expense (0 for a month with none) and the year's totals. */
export const incomeExpenseYear = (months, byMonth) => {
  const rows = months.map((key) => ({ key, label: monthLabel(key), income: round2(byMonth.get(key)?.income ?? 0), expense: round2(byMonth.get(key)?.expense ?? 0) }));
  return { income: round2(rows.reduce((t, r) => t + r.income, 0)), expense: round2(rows.reduce((t, r) => t + r.expense, 0)), months: rows };
};
