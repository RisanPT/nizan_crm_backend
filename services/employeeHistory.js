// Has this person done any WORK in the ERP? (controllers/employeeController.js deleteEmployee.) A record with history — works on a
// booking, attendance, payroll, leave, timesheets, expenses, payouts, money collected — is marked Inactive or offboarded, never deleted:
// deleting it would leave those records pointing at nobody. A record with none was entered by mistake, and HR may delete it.
import Booking from '../models/Booking.js';
import Attendance from '../models/Attendance.js';
import Salary from '../models/Salary.js';
import SalaryIncrement from '../models/SalaryIncrement.js';
import HraRecord from '../models/HraRecord.js';
import LeaveRequest from '../models/LeaveRequest.js';
import Timesheet from '../models/Timesheet.js';
import Expense from '../models/Expense.js';
import ExpenseClaim from '../models/ExpenseClaim.js';
import FuelExpense from '../models/FuelExpense.js';
import ArtistPayout from '../models/ArtistPayout.js';
import Collection from '../models/Collection.js';

/** What counts as history: a label HR reads, the collection, and how it names the person. */
export const EMPLOYEE_HISTORY = [
  { label: 'bookings', model: Booking, filter: (id) => ({ $or: [{ 'assignedStaff.employeeId': id }, { 'bookingItems.assignedStaff.employeeId': id }] }) },
  { label: 'attendance', model: Attendance, filter: (id) => ({ employeeId: id }) },
  { label: 'payroll', model: Salary, filter: (id) => ({ employeeId: id }) },
  { label: 'payroll', model: SalaryIncrement, filter: (id) => ({ employeeId: id }) },
  { label: 'payroll', model: HraRecord, filter: (id) => ({ employeeId: id }) },
  { label: 'leave', model: LeaveRequest, filter: (id) => ({ employeeId: id }) },
  { label: 'timesheets', model: Timesheet, filter: (id) => ({ employeeId: id }) },
  { label: 'expenses', model: Expense, filter: (id) => ({ employeeId: id }) },
  { label: 'expenses', model: ExpenseClaim, filter: (id) => ({ employeeId: id }) },
  { label: 'expenses', model: FuelExpense, filter: (id) => ({ driverId: id }) },
  { label: 'payouts', model: ArtistPayout, filter: (id) => ({ employeeId: id }) },
  { label: 'money collected', model: Collection, filter: (id) => ({ employeeId: id }) },
];

/** The kinds of history [employeeId] has (each label once, in the list's order); [] = none. */
export const workHistoryOf = async (employeeId) => {
  const hits = await Promise.all(EMPLOYEE_HISTORY.map(async (h) => ((await h.model.exists(h.filter(employeeId))) ? h.label : null)));
  return [...new Set(hits.filter(Boolean))];
};
