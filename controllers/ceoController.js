import { loadCeoInbox, loadCeoSignals } from '../services/ceoInbox.js';
import { loadCeoSalesOptions, loadCeoSalesOverview, loadCeoSalesReports, loadCeoSalesSummary } from '../services/ceoSales.js';
import { overviewPeriod, parseSalesFilter, reportWindow } from '../utils/ceoSales.js';
import { todayIst } from '../utils/istDate.js';
import { LEADERSHIP_ROLES } from '../utils/leadership.js';

// The CEO home. Everyone who may open the CEO screen sees the same company-wide numbers.
const VIEW_ROLES = [...LEADERSHIP_ROLES, 'admin', 'manager'];
const canView = (u) => VIEW_ROLES.includes(String(u?.role ?? '').trim().toLowerCase());

// @desc    What needs the CEO, and what is waiting (and for how long) with the team
// @route   GET /api/ceo/inbox
// @returns { items: [{ key, label, owner: 'you'|'team', withWhom, count, amount, oldestDays, route }], needsYou, withTeam, oldestTeamDays }
export const getCeoInbox = async (req, res) => {
  if (!canView(req.user)) return res.status(403).json({ message: 'The CEO screen is for the CEO.' });
  try {
    res.json(await loadCeoInbox());
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    The watch list: projects past their end date, blocked objectives, milestones at risk, low stock, cancellations, NPS
// @route   GET /api/ceo/signals
// @returns [{ key, label, value, previous?, severity: 'ok'|'watch'|'alert', route }]
export const getCeoSignals = async (req, res) => {
  if (!canView(req.user)) return res.status(403).json({ message: 'The CEO screen is for the CEO.' });
  try {
    res.json(await loadCeoSignals());
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    The CEO's sales dashboard, Overview: new leads today, first reply, who is waiting for a first contact, open alerts, leads
//          by place, the funnel and the sales over ?period (today | week | month | 7d | 30d | custom &from&to; default this week)
//          against the period before it. Filters: ?place&source&salesperson&eventType&priority (comma lists). Read-only.
// @route   GET /api/ceo/sales
export const getCeoSales = async (req, res) => {
  if (!canView(req.user)) return res.status(403).json({ message: 'The CEO screen is for the CEO.' });
  const period = overviewPeriod(req.query, todayIst());
  if (!period.ok) return res.status(400).json({ message: period.message });
  try {
    res.json(await loadCeoSalesOverview({ period, filter: parseSalesFilter(req.query) }));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    The CEO's sales dashboard, Reports: event days booked per month (this month + 6), the sales team, leads by source, how far
//          ahead of the event leads come, and sales by region — over ?from&to (IST days; default the last six months).
//          The same filters as the Overview.
// @route   GET /api/ceo/sales/reports?from&to  (or ?period, as the Overview's)
export const getCeoSalesReports = async (req, res) => {
  if (!canView(req.user)) return res.status(403).json({ message: 'The CEO screen is for the CEO.' });
  // ?period (as the Overview's) sets the dates, so the three tabs show one period; else ?from&to
  const p = req.query.period ? overviewPeriod(req.query, todayIst()) : null;
  if (p && !p.ok) return res.status(400).json({ message: p.message });
  const w = p ? { ok: true, from: p.from, to: p.to } : reportWindow(req.query, todayIst());
  if (!w.ok) return res.status(400).json({ message: w.message });
  try {
    res.json(await loadCeoSalesReports({ from: w.from, to: w.to, filter: parseSalesFilter(req.query) }));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    The CEO's sales dashboard, Overview (after the user's mockup, 2026-12-08): leads today and in the ?period (default this
//          month) against the one before, conversions and the conversion rate, revenue (bookings made), the chart's columns (weeks of
//          the month, days of the week…), revenue today / this week / this month, the four lead sources, the month's target and a few
//          sentences. The same filters as the other tabs. Read-only.
// @route   GET /api/ceo/sales/summary?period
export const getCeoSalesSummary = async (req, res) => {
  if (!canView(req.user)) return res.status(403).json({ message: 'The CEO screen is for the CEO.' });
  const period = overviewPeriod({ period: 'month', ...req.query }, todayIst());
  if (!period.ok) return res.status(400).json({ message: period.message });
  try {
    res.json(await loadCeoSalesSummary({ period, filter: parseSalesFilter(req.query) }));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    What the sales dashboard's filters can offer: places, sources, salespeople, event types (from the last year's leads), priorities.
// @route   GET /api/ceo/sales/options
export const getCeoSalesOptions = async (req, res) => {
  if (!canView(req.user)) return res.status(403).json({ message: 'The CEO screen is for the CEO.' });
  try {
    res.json(await loadCeoSalesOptions());
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};
