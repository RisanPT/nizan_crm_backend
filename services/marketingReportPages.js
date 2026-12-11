import {
  MarketingTeamMember, MarketingMemberRole, MarketingMemberMetric, MarketingMetric, MarketingRole, MarketingRoleMetric, MarketingCalendarSetting,
} from '../models/MarketingEod.js';
import MarketingDailyReport from '../models/MarketingDailyReport.js';
import { resolvePages, resolveBrands, defaultPagesFor } from '../utils/marketingDailyReport.js';

// Which Daily EOD pages each marketing team member files (utils/marketingDailyReport.js resolvePages), and whether a day counts as
// filed. Used by the Daily EOD screens (controllers/marketingDailyReportController.js), the evening reminders and Missed EODs.

const idOf = (v) => (v == null ? '' : String(v._id ?? v));

/**
 * For each member, in a month (YYYY-MM): Map<memberId, { pages, source, brands, brandsSet, roleId, roleName, codes }>.
 * Pages: the member's own setting, else their role's, else worked out from the metrics they count that month.
 */
export const reportPagesFor = async (members, month) => {
  const out = new Map();
  if (!members.length) return out;
  const ids = members.map((m) => m._id);
  const roleRows = await MarketingMemberRole.find({ memberId: { $in: ids }, fromMonth: { $lte: month } }).sort({ fromMonth: -1 }).populate('roleId').lean();
  const roleOf = new Map();
  for (const r of roleRows) if (!roleOf.has(idOf(r.memberId))) roleOf.set(idOf(r.memberId), r.roleId ?? null);
  const sets = await MarketingMemberMetric.find({ memberId: { $in: ids }, fromMonth: { $lte: month }, $or: [{ toMonth: null }, { toMonth: { $gte: month } }] }).lean();
  const metricIds = [...new Set(sets.map((s) => idOf(s.metricId)))];
  const metrics = metricIds.length ? await MarketingMetric.find({ _id: { $in: metricIds } }).select('code isActive').lean() : [];
  const codeOf = new Map(metrics.filter((m) => m.isActive !== false).map((m) => [idOf(m), m.code]));
  const codesBy = new Map();
  for (const s of sets) {
    const code = codeOf.get(idOf(s.metricId));
    if (code == null) continue;
    const key = idOf(s.memberId);
    if (!codesBy.has(key)) codesBy.set(key, []);
    codesBy.get(key).push(code);
  }
  for (const m of members) {
    const key = idOf(m);
    const role = roleOf.get(key) ?? null;
    const codes = codesBy.get(key) ?? [];
    const { pages, source } = resolvePages({ memberPages: Array.isArray(m.reportPages) ? m.reportPages : null, rolePages: Array.isArray(role?.reportPages) ? role.reportPages : null, codes });
    out.set(key, {
      pages,
      source,
      brands: resolveBrands(m.reportBrands),
      brandsSet: Array.isArray(m.reportBrands) && m.reportBrands.length > 0,
      roleId: role ? idOf(role) : null,
      roleName: role?.name ?? '',
      codes,
    });
  }
  return out;
};

/** One member's pages for the month of [date]. */
export const reportPagesOf = async (member, date) => (await reportPagesFor([member], date.slice(0, 7))).get(idOf(member));

/** Each role's default pages (from its metric profile) and its own setting: Map<roleId, { pages, defaultPages, set }>. */
export const rolePageDefaults = async () => {
  const roles = await MarketingRole.find().sort({ sortOrder: 1, name: 1 }).lean();
  const links = await MarketingRoleMetric.find().populate('metricId', 'code isActive').lean();
  const codesBy = new Map();
  for (const l of links) {
    if (!l.metricId || l.metricId.isActive === false) continue;
    const key = idOf(l.roleId);
    if (!codesBy.has(key)) codesBy.set(key, []);
    codesBy.get(key).push(l.metricId.code);
  }
  return roles.map((r) => {
    const defaultPages = defaultPagesFor(codesBy.get(idOf(r)) ?? []);
    const set = Array.isArray(r.reportPages);
    return { id: idOf(r), name: r.name, isActive: r.isActive !== false, set, pages: set ? r.reportPages : defaultPages, defaultPages };
  });
};

/** The name of the member who holds the "Marketing Manager" role in the month (the template's "Manager" line), or ''. */
export const managerNameFor = async (month) => {
  const role = await MarketingRole.findOne({ name: /^marketing manager$/i }).select('_id').lean();
  if (!role) return '';
  const rows = await MarketingMemberRole.find({ fromMonth: { $lte: month } }).sort({ fromMonth: -1 }).lean();
  const latest = new Map();
  for (const r of rows) if (!latest.has(idOf(r.memberId))) latest.set(idOf(r.memberId), idOf(r.roleId));
  const ids = [...latest.entries()].filter(([, roleId]) => roleId === idOf(role)).map(([m]) => m);
  if (!ids.length) return '';
  const m = await MarketingTeamMember.findOne({ _id: { $in: ids }, isActive: true }).sort({ sortOrder: 1 }).select('name').lean();
  return m?.name ?? '';
};

/** The "counts as filed from" day (null = off). */
export const dailyReportFrom = async () => {
  const s = await MarketingCalendarSetting.findOne().select('dailyReportFrom').lean();
  return s?.dailyReportFrom ?? null;
};

/**
 * The days [from..to] each member SUBMITTED a Daily EOD: Set<"memberId|day">.
 */
export const submittedDays = async (memberIds, from, to) => {
  if (!memberIds.length) return new Set();
  const rows = await MarketingDailyReport.find({ memberId: { $in: memberIds }, entryDate: { $gte: from, $lte: to }, status: 'submitted' }).select('memberId entryDate').lean();
  return new Set(rows.map((r) => `${idOf(r.memberId)}|${r.entryDate}`));
};

/**
 * Does the Daily EOD rule decide whether this member's day is filed? Only from the "counts as filed from" day, and only for a member
 * who files at least one page. → true / false.
 */
export const dailyRuleApplies = (fromDay, day, pagesInfo) => !!fromDay && day >= fromDay && (pagesInfo?.pages?.length ?? 0) > 0;
