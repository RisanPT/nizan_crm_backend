// What kind of work a booking is (2026-12-17). A CLIENT work is a sale. The other three bring no income:
//   influencer       an influencer collaboration — makeup given free for their posts
//   marketing_shoot  a shoot for Team N's own portfolio / ads (artists, slot and vehicle booked like any work)
//   complimentary    given free for any other reason (staff, family, charity, a make-good)
// A no-income work still takes artists, slots, vehicles, attendance and expenses like any work, but it is
// left out of every sales figure (utils/salesRules.js) and charged nothing: no price, advance, discount,
// dues, invoice or sales voucher. What it would have cost a client is kept as `valueGiven`, and its costs
// (artists, fleet, freelancers) count as marketing cost (Work Profit "Marketing work", Marketing Revenue).
// A work that pays a reduced price is a CLIENT work with a discount. Mirrored in the app by
// lib/core/config/work_type.dart.

export const WORK_TYPES = ['client', 'influencer', 'marketing_shoot', 'complimentary'];
export const NON_PAYING_WORK_TYPES = ['influencer', 'marketing_shoot', 'complimentary'];
export const WORK_TYPE_LABELS = {
  client: 'Client (paid)',
  influencer: 'Influencer collaboration',
  marketing_shoot: 'Marketing shoot',
  complimentary: 'Complimentary',
};

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** A known work type, else 'client' (an old booking has none). */
export const workTypeOf = (value) => {
  const v = String(value ?? '').trim().toLowerCase();
  return WORK_TYPES.includes(v) ? v : 'client';
};

/** True for a work that brings no income (takes the booking, or a work type). */
export const isNonPayingWork = (bookingOrType) =>
  NON_PAYING_WORK_TYPES.includes(
    typeof bookingOrType === 'string' ? bookingOrType : String(bookingOrType?.workType ?? ''),
  );

/**
 * The money a booking saves for its work type. A no-income work keeps what it would have cost a client as
 * `valueGiven` and is charged nothing; a client work keeps its money and has no value given.
 * @param {object} o
 * @param {string} o.workType
 * @param {number} o.totalPrice      the price worked out from its packages + add-ons
 * @param {number} [o.previousValue] the value given saved before — kept when an edit sends no prices
 * @returns {{ workType, valueGiven, charge: boolean }}  charge=false → zero price, advance and discount
 */
export const moneyForWorkType = ({ workType, totalPrice, previousValue = 0 }) => {
  const type = workTypeOf(workType);
  if (!isNonPayingWork(type)) return { workType: type, valueGiven: 0, charge: true };
  const price = round2(totalPrice);
  return { workType: type, valueGiven: price > 0 ? price : round2(previousValue), charge: false };
};

/** Zero every charge on a booking's packages (a no-income work). Returns new item objects. */
export const zeroItemCharges = (items = []) =>
  (Array.isArray(items) ? items : []).map((item) => {
    const plain = typeof item?.toObject === 'function' ? item.toObject() : { ...item };
    return { ...plain, totalPrice: 0, advanceAmount: 0 };
  });
