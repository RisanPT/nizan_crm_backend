// One-time import (2026-12-02): the Finance Manager 6-day orientation plan,
// typed from "Finance_Manager_6_Day_Orientation_Plan.pdf", as an editable
// orientation plan (Training & LMS → Orientation Plan).
//
//   node scripts/importFinanceOrientationPlan.js            → dry run: prints what it would do, writes nothing
//   node scripts/importFinanceOrientationPlan.js --apply    → creates the plan, or updates it if it exists
//   --department="Finance"                                  → the department name exactly as in the CRM (default Finance)
//
// Matches an existing plan by role "Finance Manager" + department (case-insensitive)
// and only replaces its days / overview / checklist / follow-ups. Its uploaded PDF,
// trainer and status are kept. Orientations already running are not touched.
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import connectDB from '../config/db.js';
import OrientationPlan from '../models/OrientationPlan.js';
import { normalizePlanDays, normalizeChecklist, normalizeFollowUps } from '../utils/orientationAssign.js';
import { escapeRegex } from '../utils/escapeRegex.js';

dotenv.config();

const ROLE = 'Finance Manager';
const day = (title, objective, rows) => ({
  title,
  objective,
  sessions: rows.map(([time, activity, facilitator]) => ({ time, activity, facilitator })),
  mandatorySignOff: true,
});
const recap = (n) => ['17:30 – 18:00', `Day ${n} recap, Q&A and notes`, 'HR Department'];
const lunch = ['13:00 – 14:00', 'Lunch', '—'];

export const FINANCE_PLAN = {
  roleTitle: ROLE,
  trainerName: 'HR Department & Finance Team',
  overview:
    "This one-week orientation onboards the newly joined Finance Manager into Nizan Beauty Ventures' finance function — financial records, revenue and collections, payroll, statutory compliance, systems, budgeting, reporting and cross-department collaboration — so the Finance Manager can lead the function independently from Day 8 onward.\n\n"
    + 'Duration: 6 working days (Monday–Saturday), 9:30 AM – 6:00 PM daily. Mode: system walkthroughs, shadowing, department introductions and hands-on practice. '
    + 'Owner: HR Department, with Management, Finance Team, CTO/Tech Team, Sales, CRM, Marketing and Operations. '
    + 'Outcome: the Finance Manager can lead the finance function independently and presents a 30-day action plan.',
  days: [
    day('Monday: Company Welcome, Vision & Finance Introduction', 'Build organizational context and clarify the Finance Manager role.', [
      ['09:30 – 10:30', 'Welcome, ID and access setup, workstation and tools handover', 'HR Department'],
      ['10:30 – 11:45', 'Company overview: Nizan Beauty Ventures journey, PAN INDIA 2025 and Vision 2030 goals', 'HR / Founder / Management'],
      ['11:45 – 13:00', 'Organizational structure, departments and reporting lines', 'HR Department'],
      lunch,
      ['14:00 – 15:30', 'Introduction round with department heads', 'Respective Department Heads'],
      ['15:30 – 16:30', 'HR policies, code of conduct, attendance, reporting norms and documentation', 'HR Department'],
      ['16:30 – 17:30', 'Finance Department structure, role and management expectations', 'Management / Finance Team'],
      recap(1),
    ]),
    day('Tuesday: Financial Processes & Documentation', 'Understand existing financial records, income, expenses and receivables.', [
      ['09:30 – 10:30', 'Review of existing financial records and documentation', 'Finance Team'],
      ['10:30 – 11:45', 'Income and expense management', 'Finance Team'],
      ['11:45 – 13:00', 'Revenue receivables and collection process', 'Finance Team / Sales'],
      lunch,
      ['14:00 – 15:30', 'Customer payments, advances and refunds', 'Finance Team / Booking Manager'],
      ['15:30 – 16:30', 'Booking-to-collection handoff walkthrough', 'Booking Manager / CRM Executive'],
      ['16:30 – 17:30', 'Practice: trace one booking from advance to final collection', 'Finance Team'],
      recap(2),
    ]),
    day('Wednesday: Payroll & Statutory Compliance', 'Understand payroll processing and compliance responsibilities.', [
      ['09:30 – 10:30', 'Monthly payroll process and timelines', 'Finance Team / HR'],
      ['10:30 – 11:45', 'Salary structures, incentives and deductions', 'Finance Team / HR'],
      ['11:45 – 13:00', 'Attendance, leave and overtime data used for payroll', 'HR Department'],
      lunch,
      ['14:00 – 15:30', 'EPF, ESI, TDS, GST and other applicable statutory requirements', 'Finance Team'],
      ['15:30 – 16:30', 'Employee reimbursement and payment procedures', 'Finance Team'],
      ['16:30 – 17:30', 'Practice: review a sample payroll and compliance calendar', 'Finance Team'],
      recap(3),
    ]),
    day('Thursday: Financial Systems & Reporting', 'Gain familiarity with financial systems, reporting and monitoring.', [
      ['09:30 – 10:30', 'ERP and accounting software walkthrough', 'CTO / Tech Team'],
      ['10:30 – 11:45', 'Daily financial transaction entries and ledgers', 'Finance Team'],
      ['11:45 – 13:00', 'Bank reconciliation and cash management', 'Finance Team'],
      lunch,
      ['14:00 – 15:30', 'Budgeting, expense tracking and cash flow forecasting', 'Finance Team / Management'],
      ['15:30 – 16:30', 'Financial statements and MIS reports', 'Finance Team'],
      ['16:30 – 17:30', 'Practice: reconcile a sample entry set and draft an MIS summary', 'Finance Team'],
      recap(4),
    ]),
    day('Friday: Business & Financial Coordination', 'Understand the financial requirements of different business operations.', [
      ['09:30 – 10:30', 'Sales revenue, targets and collection coordination', 'Sales Head / CRM Executive'],
      ['10:30 – 11:45', 'Marketing budgets, digital campaigns and influencer collaboration costs', 'Marketing Manager'],
      ['11:45 – 13:00', 'Operational expenses and event-related expenses', 'Operations Team'],
      lunch,
      ['14:00 – 15:30', 'Makeup artist team and freelance payments', 'Operations / Finance Team'],
      ['15:30 – 16:30', 'Technology and system requirements', 'CTO / Tech Team'],
      ['16:30 – 17:30', 'Identify areas for cost control and financial improvement', 'Finance Team'],
      recap(5),
    ]),
    day('Saturday: Review & Action Planning', 'Consolidate learning and agree priorities for the Finance Department.', [
      ['09:30 – 10:30', 'Review of processes learned during the week', 'Finance Team'],
      ['10:30 – 11:45', 'Identify financial challenges, risks and gaps', 'Finance Team'],
      ['11:45 – 13:00', 'Discuss pending liabilities, outstanding collections and priorities', 'Finance Team / Management'],
      lunch,
      ['14:00 – 15:30', 'Prepare 30-day financial improvement plan', 'Finance Manager'],
      ['15:30 – 16:30', 'Week 1 review: present observations and recommendations', 'HR / Management'],
      ['16:30 – 17:30', 'Set monthly reporting, KPIs and 30/60/90-day expectations', 'HR / Management'],
      recap(6),
    ]),
  ],
  successChecklist: [
    'Understands the existing financial management system end-to-end',
    'Clear on current financial status and pending liabilities',
    'Can review the outstanding receivables report',
    'Familiar with payroll process and statutory compliance requirements',
    'Can access accounting software and MIS reports',
    'Has met all key stakeholders',
    'Has identified key financial risks and operational challenges',
    'Has submitted recommendations and a 30-day action plan',
  ],
  followUps: [
    { day: 8, note: 'Finance Manager begins independent finance operations' },
    { day: 15, note: 'HR check-in, first review of independent performance' },
    { day: 30, note: 'Formal 30-day performance and feedback review with Management' },
  ],
};

const arg = (name) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3).replace(/^"|"$/g, '') : null;
};

const main = async () => {
  const apply = process.argv.includes('--apply');
  const department = (arg('department') || 'Finance').trim();
  const days = normalizePlanDays(FINANCE_PLAN.days);
  const successChecklist = normalizeChecklist(FINANCE_PLAN.successChecklist);
  const followUps = normalizeFollowUps(FINANCE_PLAN.followUps);

  await connectDB();
  const existing = await OrientationPlan.findOne({
    roleTitle: new RegExp(`^${escapeRegex(ROLE)}$`, 'i'),
    department: new RegExp(`^${escapeRegex(department)}$`, 'i'),
  });
  console.log(`${apply ? 'APPLY' : 'DRY RUN'} — ${ROLE} / ${department}: ${days.length} days, `
    + `${days.reduce((n, d) => n + d.sessions.length, 0)} sessions, ${successChecklist.length} checklist items, ${followUps.length} follow-ups`);
  console.log(existing ? `Would UPDATE existing plan ${existing._id} (PDF, trainer and status kept)` : 'Would CREATE a new plan');

  if (apply) {
    if (existing) {
      existing.days = days;
      existing.overview = FINANCE_PLAN.overview;
      existing.successChecklist = successChecklist;
      existing.followUps = followUps;
      await existing.save();
      console.log(`Updated ${existing._id}`);
    } else {
      const row = await OrientationPlan.create({
        roleTitle: ROLE,
        department,
        trainerName: FINANCE_PLAN.trainerName,
        overview: FINANCE_PLAN.overview,
        days,
        successChecklist,
        followUps,
        status: 'Active',
      });
      console.log(`Created ${row._id}`);
    }
  } else {
    console.log('Nothing written. Re-run with --apply to save.');
  }
  await mongoose.disconnect();
};

if (process.argv[1] && process.argv[1].endsWith('importFinanceOrientationPlan.js')) {
  main().catch(async (err) => {
    console.error(err);
    await mongoose.disconnect().catch(() => {});
    process.exit(1);
  });
}
