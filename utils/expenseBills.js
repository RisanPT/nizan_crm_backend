// SEVERAL BILLS FOR ONE MEAL (the user, 2026-12-30: "artist expense need option multiple bills upload option for a meal"; "the amount for
// each bill do not exceed the limit amount"). Pure — tests/expenseBills.test.js.
//
//   • One expense stays one entry (a meal is billed once per work — utils/workBillRule.js), but it can carry 2 to 5 bills, each with its
//     own photo and amount: Expense.bills. With one bill, `bills` is empty and nothing is different from before.
//   • Expense.receiptImage = the FIRST bill's photo and Expense.amount = all the bills added up, always. So the books, the reports, the
//     "has a bill" filter and an older app all keep working from those two.
//   • An artist can't go over the team's limit for the meal, with one bill (the user, 2026-12-30: "yes refuse a single bill over the limit
//     also" — until then it was only flagged) or with several: it is the TOTAL that is checked, so one meal can't be cut into small bills to
//     get under it. Accounts can enter them.
export const MAX_BILLS = 5;

const BILL_URL = /^https?:\/\/\S+$/i;
const text = (v) => String(v ?? '').trim();
const paise = (n) => Math.round((Number(n) || 0) * 100);
const inr = (n) => `₹${(paise(n) / 100).toLocaleString('en-IN')}`;

/** An expense's bills when it has several, else []. */
export const billsOf = (e) => {
  const list = Array.isArray(e?.bills) ? e.bills : [];
  return list.length > 1 ? list.map((b) => ({ url: text(b?.url), amount: paise(b?.amount) / 100 })) : [];
};

/** Every bill photo on an expense, each once. */
export const photosOf = (e) => [...new Set([text(e?.receiptImage), ...(Array.isArray(e?.bills) ? e.bills : []).map((b) => text(b?.url))].filter(Boolean))];

/**
 * What a client sent as `bills` → null (not sent) | { error } | { bills, first?, total? }.
 *   bills = [] for none or one (one bill is kept the old way: `first` = its photo, `total` = its amount); 2 to 5 otherwise.
 */
export const cleanBills = (sent) => {
  if (sent === undefined || sent === null) return null;
  if (!Array.isArray(sent)) return { error: 'The bills did not arrive properly. Try again.' };
  if (sent.length > MAX_BILLS) return { error: `Up to ${MAX_BILLS} bills for one meal.` };
  const bills = [];
  for (const [i, b] of sent.entries()) {
    const which = sent.length > 1 ? `bill ${i + 1}` : 'the bill';
    const url = text(b?.url);
    if (!url) return { error: `Attach the photo of ${which}.` };
    if (!BILL_URL.test(url)) return { error: `The photo of ${which} did not upload. Attach it again.` };
    const n = typeof b?.amount === 'number' ? b.amount : Number(text(b?.amount) || NaN);
    if (!Number.isFinite(n) || paise(n) <= 0) return { error: `Enter the amount of ${which}.` };
    if (bills.some((x) => x.url === url)) return { error: 'The same photo is on two bills. Attach the photo of each bill.' };
    bills.push({ url, amount: paise(n) / 100 });
  }
  if (!bills.length) return { bills: [] };
  const total = bills.reduce((sum, b) => sum + paise(b.amount), 0) / 100;
  return { bills: bills.length > 1 ? bills : [], first: bills[0].url, total };
};

/** The same bills, in the same order, with the same amounts? */
export const sameBills = (a, b) => a.length === b.length && a.every((x, i) => x.url === b[i].url && paise(x.amount) === paise(b[i].amount));

/** "₹120 + ₹80" ('' when there is only one bill). */
export const billsLabel = (e) => billsOf(e).map((b) => inr(b.amount)).join(' + ');

/** For the bill's history: "120 (photo.jpg) + 80 (other.jpg)" — so a photo put in place of another shows as a change too. */
export const billsHistoryText = (bills) =>
  billsOf({ bills }).map((b) => `${paise(b.amount) / 100} (${b.url.split('/').pop().slice(-24)})`).join(' + ');

/**
 * An app from before this sends one photo and one amount. On an entry with several bills it can't say which one it means: refuse a real
 * change, and let everything else through (it sends the amount back rounded to a rupee, and the photo only when it was replaced).
 */
export const oldAppProblem = ({ before, amount, receiptImage }) => {
  const n = billsOf(before).length;
  if (!n) return null;
  const amountMoved = amount !== undefined && Math.abs(Number(amount) - Number(before.amount)) >= 1;
  const photoMoved = receiptImage !== undefined && text(receiptImage) !== text(before.receiptImage);
  return amountMoved || photoMoved ? `This meal has ${n} bills. Update the app to change their amounts or photos.` : null;
};

/**
 * [check] = the team's limit for the meal (utils/foodAllowance.js teamMealCheck) → null, or why an artist can't save it.
 *   bills    how many bills the entry has
 *   waiting  cameramen named on it who are not heads yet: no shoot that day lists them, so they count once Accounts approves the bill
 *            (utils/cameramen.js). Their share is let through — flagged as over, as before — or that approval could never be asked for.
 */
export const billsOverLimit = (check, mealName = '', { bills = 1, waiting = 0 } = {}) => {
  if (check?.status !== 'over') return null;
  const limit = (paise(check.limit) + waiting * paise(check.allowancePerHead)) / 100;
  const over = (paise(check.total) - paise(limit)) / 100;
  if (over <= 0) return null;
  const spent = check.alreadySpent > 0 ? ` (${inr(check.alreadySpent)} already logged)` : '';
  const [what, fix] = bills > 1 ? ['These bills come to', 'Remove a bill'] : ['This bill is', 'Check the amount'];
  return `${what} ${inr(check.thisAmount)}${spent}. The limit for ${mealName || 'the meal'} is ${inr(limit)}, so ${inr(over)} too much. ${fix}, or ask Accounts.`;
};
