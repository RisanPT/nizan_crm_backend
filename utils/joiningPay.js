// Pay for someone who joins part-way through a payroll period (owner 2027-01-01):
// calendar days from the joining date, like the final settlement counts up to
// the last working day. Pure functions, no database: tests/joiningPay.test.js.
import { istDayKey } from './istDate.js';

const dayNo = (key) => Math.round(Date.parse(`${key}T00:00:00Z`) / 86400000);

/**
 * How much of the period 'YYYY-MM-DD'..'YYYY-MM-DD' the person was employed.
 * No (or an unreadable) joining date counts as employed all along.
 * @returns {{ days: number, total: number, joined: string|null }} `joined` is
 *          set only when the joining date falls after the first day.
 */
export function employedShare(dateOfJoining, from, to) {
  const total = dayNo(to) - dayNo(from) + 1;
  const d = dateOfJoining ? new Date(dateOfJoining) : null;
  if (!d || Number.isNaN(d.getTime())) return { days: total, total, joined: null };
  const joined = istDayKey(d);
  if (joined <= from) return { days: total, total, joined: null };
  return { days: Math.max(0, dayNo(to) - dayNo(joined) + 1), total, joined };
}

/// The part of `amount` (a whole period's pay) for the days before joining.
export const beforeJoining = (amount, { days, total }) => {
  const n = Number(amount) || 0;
  return n > 0 && total > 0 ? n - Math.round((n * days) / total) : 0;
};

/// Slip note. It starts with "Attendance " so an attendance payroll run
/// replaces it together with the attendance deduction.
export const joiningNote = ({ days, total, joined }, deduction) =>
  `Attendance from the joining date ${joined.split('-').reverse().join('/')}: ${days} of ${total} days. ` +
  `Deduction for the days before joining ₹${deduction}.`;
