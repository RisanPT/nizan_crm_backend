import mongoose from 'mongoose';
import MarketingDailyReport from '../models/MarketingDailyReport.js';
import CompetitorWatch from '../models/CompetitorWatch.js';
import Competitor from '../models/Competitor.js';
import { MarketingTeamMember, MarketingMetric, MarketingMemberMetric, MarketingRole, MarketingCalendarSetting } from '../models/MarketingEod.js';
import { toDateStr, isManagerOrAdmin, canViewTeam, findOwnMember, getCalendarSetting, logAudit } from './marketingEodController.js';
import { memberForWrite, monthLocked } from './marketingTeamController.js';
import { rebuildDay } from '../services/marketingRollup.js';
import { prefillFor } from '../services/marketingDailyReportPrefill.js';
import { reportPagesFor, reportPagesOf, rolePageDefaults, dailyReportFrom } from '../services/marketingReportPages.js';
import { managerUserIds } from '../services/marketingEodReminders.js';
import { notify, NOTIFICATION_TYPES } from '../utils/notify.js';
import {
  cleanDailyReportInput, cleanWatchInput, creditedValues, isEmptyBlocker, isDay, hoursBetween, REPORT_METRIC_MAP, REPORT_PAGES, BRANDS,
} from '../utils/marketingDailyReport.js';
import { daysBetween } from '../utils/marketingTeamStats.js';

// The marketing team's Daily EOD (the two-page template: Social Media / Production) and its Competitor watch.
// Routes (routes/marketingEodRoutes.js, behind protect + attachMarketingAccess), all under /api/marketing/eod:
//   GET    /daily-report?date&memberId    one member's report for the day + what the form can fill in by itself
//   PUT    /daily-report                  save a draft / submit (the member, or the Marketing Manager with a reason)
//   DELETE /daily-report?date&memberId    remove it (the day's EOD entry follows)
//   GET    /daily-reports?date            the team's reports for the day (team viewers)
//   GET    /report-setup, POST /report-setup   which pages each role / member files, the pages they handle, "counts as filed from"
//   GET    /competitor-watches            the dated watches, newest first (team viewers; a member sees their own)
// Leadership reads only (the CEO guard refuses their writes).

const POSTING_CODES = [5, 6, 7, 8, 18];
const PAGE_LABEL = { main: 'Team N Makeovers', kerala: 'Team N Kerala' };

const fail = (res, status, message, extra = {}) => res.status(status).json({ message, ...extra });
const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const plain = (doc) => (doc?.toObject ? doc.toObject({ flattenMaps: true }) : doc);

const tenureOk = (member, date) => {
  const from = member.activeFrom ? toDateStr(member.activeFrom) : null;
  const to = member.activeTo ? toDateStr(member.activeTo) : null;
  return !(from && date < from) && !(to && date > to);
};

/** Whose report a GET is for: the caller's own, or anyone's for a team viewer. → { member, self } | { error } */
const memberForRead = async (req, requestedId) => {
  const own = await findOwnMember(req.user);
  if (!requestedId || (own && requestedId === idOf(own))) {
    if (own) return { member: own, self: true };
    if (!canViewTeam(req.user)) return { error: { status: 403, message: 'You are not on the Marketing team.' } };
    const first = await MarketingTeamMember.findOne({ isActive: true }).sort({ sortOrder: 1, name: 1 });
    if (!first) return { error: { status: 404, message: 'There are no Marketing team members yet.' } };
    return { member: first, self: false };
  }
  if (!canViewTeam(req.user)) return { error: { status: 403, message: 'You can only open your own report.' } };
  if (!mongoose.isValidObjectId(requestedId)) return { error: { status: 400, message: 'Unknown team member.' } };
  const member = await MarketingTeamMember.findById(requestedId);
  if (!member) return { error: { status: 404, message: 'Team member not found.' } };
  return { member, self: false };
};

/** Why there is no form to fill: said to the member, or to a manager (who sets the pages themself, in Setup). */
const noPagesNotice = (user, member, self) => {
  if (isManagerOrAdmin(user)) {
    return self
      ? 'Your role files no daily EOD. To file one, turn on Social or Production for your role in Setup → Daily EOD pages.'
      : `No EOD pages are set for ${member.name}. Turn them on in Setup → Daily EOD pages.`;
  }
  return self ? 'No EOD pages are set for you yet. Ask the Marketing Manager to set them in Setup.' : `No EOD pages are set for ${member.name}.`;
};

/** May the caller change this member's report for the day? → { canEdit, reasonRequired, notice, late, locked } */
const editState = async (req, member, date, self) => {
  const manager = isManagerOrAdmin(req.user);
  const today = toDateStr();
  const setting = await getCalendarSetting();
  const window = setting.editWindowDays ?? 2;
  const late = daysBetween(date, today) > window;
  const locked = await monthLocked(member._id, date);
  const inTenure = tenureOk(member, date);
  const allowed = self ? !late || manager : manager;
  const canEdit = !locked && date <= today && inTenure && allowed;
  let notice = '';
  if (locked) notice = 'This month is closed. A manager has to reopen it before anything changes.';
  else if (date > today) notice = 'You cannot file a report for a future date.';
  else if (!inTenure) notice = `${member.shortName || member.name} was not on the team on this day.`;
  else if (!allowed) notice = self ? `You can file or change a report for ${window} days back. Ask the Marketing Manager for older days.` : 'Only the Marketing Manager can change someone else\'s report.';
  return { canEdit, reasonRequired: canEdit && manager && (!self || late), notice, late, locked };
};

const watchView = (w) =>
  w
    ? {
        id: idOf(w),
        competitorId: w.competitor ? idOf(w.competitor) : null,
        competitorName: w.competitorName,
        category: w.category,
        tier: w.tier,
        date: w.date,
        status: w.status,
        memberId: idOf(w.memberId),
        authorName: w.authorName,
        reportId: idOf(w.reportId),
        newCompetitor: w.newCompetitor?.name ? w.newCompetitor : null,
        instagram: w.instagram,
        contentMix: w.contentMix,
        bestPost: w.bestPost,
        hooksCaptions: w.hooksCaptions,
        hashtagsAudio: w.hashtagsAudio,
        highlights: w.highlights,
        collaborations: w.collaborations,
        otherPlatforms: w.otherPlatforms,
        paidAds: w.paidAds,
        onlinePresence: w.onlinePresence,
        feedback: w.feedback,
        teamOps: w.teamOps,
        takeaways: w.takeaways,
        updatedAt: w.updatedAt,
      }
    : null;

const reportView = (r, watch) => {
  if (!r) return null;
  const x = plain(r);
  return {
    id: idOf(x),
    memberId: idOf(x.memberId),
    date: x.entryDate,
    pages: x.pages ?? [],
    status: x.status,
    submittedAt: x.submittedAt,
    header: x.header ?? {},
    hours: hoursBetween(x.header?.inTime, x.header?.outTime),
    social: x.social ?? null,
    production: x.production ?? null,
    alsoDone: x.alsoDone ?? [],
    priorities: x.priorities ?? [],
    blockers: x.blockers ?? '',
    sources: Array.isArray(x.sources) ? Object.fromEntries(x.sources.map((e) => [e.field, e.label])) : {},
    creditedValues: (x.creditedValues ?? []).map((c) => ({ metricId: idOf(c.metricId), code: c.code, value: c.value })),
    warnings: x.warnings ?? [],
    competitorWatch: watchView(watch),
    updatedAt: x.updatedAt,
  };
};

/** The metrics a report can count toward for this member this month: [{ id, code, name, label }] + the lookups creditedValues needs. */
const creditContext = async (memberId, date) => {
  const month = date.slice(0, 7);
  const set = await MarketingMemberMetric.find({ memberId, fromMonth: { $lte: month }, $or: [{ toMonth: null }, { toMonth: { $gte: month } }] }).select('metricId').lean();
  const allowedIds = new Set(set.map((s) => idOf(s.metricId)));
  const metrics = await MarketingMetric.find({ code: { $in: REPORT_METRIC_MAP.map((r) => r.code) } }).select('code name isActive').lean();
  const metricByCode = new Map(metrics.map((m) => [m.code, m]));
  const list = REPORT_METRIC_MAP.map((r) => ({ rule: r, metric: metricByCode.get(r.code) }))
    .filter(({ metric }) => metric && metric.isActive !== false && allowedIds.has(idOf(metric)))
    .map(({ rule, metric }) => ({ id: idOf(metric), code: rule.code, name: metric.name, label: rule.label }));
  return { allowedIds, metricByCode, list, names: new Map(metrics.map((m) => [idOf(m), m.name])) };
};

// @route GET /api/marketing/eod/daily-report?date=&memberId=
export const getDailyReport = async (req, res) => {
  try {
    const date = String(req.query.date ?? toDateStr());
    if (!isDay(date)) return fail(res, 400, 'The date must be YYYY-MM-DD.');
    const who = await memberForRead(req, req.query.memberId ? String(req.query.memberId) : '');
    if (who.error) return fail(res, who.error.status, who.error.message);
    const { member, self } = who;
    const info = await reportPagesOf(member, date);
    const report = await MarketingDailyReport.findOne({ memberId: member._id, entryDate: date }).lean();
    const watch = report?.competitorWatchId ? await CompetitorWatch.findById(report.competitorWatchId).lean() : null;
    const state = await editState(req, member, date, self);
    const pages = state.canEdit || !report?.pages?.length ? info.pages : report.pages;
    const prefill = state.canEdit && pages.length ? await prefillFor(member, date, { pages }) : { values: {}, sources: {}, notices: [] };
    const credit = await creditContext(member._id, date);
    const teamViewer = canViewTeam(req.user);
    const [competitors, members] = await Promise.all([
      Competitor.find({ active: { $ne: false } }).sort({ name: 1 }).limit(500).select('name category tier instagram city').lean(),
      teamViewer ? MarketingTeamMember.find({ isActive: true }).sort({ sortOrder: 1, name: 1 }).select('name shortName').lean() : [],
    ]);
    res.json({
      member: { id: idOf(member), name: member.name, shortName: member.shortName },
      self,
      date,
      today: toDateStr(),
      roleName: info.roleName,
      pages,
      pagesSource: info.source,
      brands: info.brands,
      report: reportView(report, watch),
      prefill,
      canEdit: state.canEdit,
      reasonRequired: state.reasonRequired,
      notice: !pages.length && state.canEdit ? noPagesNotice(req.user, member, self) : state.notice,
      isManager: isManagerOrAdmin(req.user),
      canViewTeam: teamViewer,
      members: members.map((m) => ({ id: idOf(m), name: m.name, shortName: m.shortName })),
      competitors: competitors.map((c) => ({ id: idOf(c), name: c.name, category: c.category ?? '', tier: c.tier ?? '', instagram: c.instagram ?? '', city: c.city ?? '' })),
      credit: { metrics: credit.list.map(({ code, name, label }) => ({ code, name, label })) },
    });
  } catch (error) {
    fail(res, 500, error.message);
  }
};

/** Find the competitor a watch is about (or add one typed in), filling a blank category / type / Instagram. */
const competitorForWatch = async (watch, { submit, member, date }) => {
  if (watch.competitorId) {
    const c = await Competitor.findById(watch.competitorId);
    if (!c) return { error: 'That competitor is no longer in the Competitor Tracker. Pick another one.' };
    return { competitor: c };
  }
  if (!submit) return { competitor: null };
  const name = watch.newCompetitor.name;
  let competitor = await Competitor.findOne({ name }).collation({ locale: 'en', strength: 2 });
  if (!competitor) {
    competitor = await Competitor.create({
      name,
      instagram: watch.newCompetitor.instagram ?? '',
      category: watch.category,
      tier: watch.tier,
      active: true,
      owner: null,
      notes: `Added from ${member.shortName || member.name}'s Daily EOD on ${date}.`,
    });
  }
  return { competitor };
};

/** Fill what the Tracker does not have yet; never overwrite (only the Tracker changes a competitor's category / type). */
const fillCompetitorBlanks = async (competitor, watch) => {
  let changed = false;
  if (!competitor.category && watch.category) {
    competitor.category = watch.category;
    changed = true;
  }
  if (!competitor.tier && watch.tier) {
    competitor.tier = watch.tier;
    changed = true;
  }
  if (!competitor.instagram && watch.newCompetitor?.instagram) {
    competitor.instagram = watch.newCompetitor.instagram;
    changed = true;
  }
  if (changed) await competitor.save();
};

/** Other members' submitted reports that day that counted posts for a page this member also counts. */
const overlapWarnings = async (member, date, brands) => {
  const others = await MarketingDailyReport.find({ entryDate: date, status: 'submitted', memberId: { $ne: member._id }, 'creditedValues.code': { $in: POSTING_CODES } }).select('memberId').lean();
  if (!others.length) return [];
  const people = await MarketingTeamMember.find({ _id: { $in: others.map((o) => o.memberId) } }).lean();
  const infos = await reportPagesFor(people, date.slice(0, 7));
  const out = [];
  for (const p of people) {
    const shared = (infos.get(idOf(p))?.brands ?? BRANDS).filter((b) => brands.includes(b));
    if (shared.length) out.push(`${p.shortName || p.name} also counted posts for ${shared.map((b) => PAGE_LABEL[b]).join(' and ')} today. Make sure the same posts are not counted twice.`);
  }
  return out;
};

const upsertReport = async (filter, update) => {
  try {
    return await MarketingDailyReport.findOneAndUpdate(filter, update, { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true });
  } catch (err) {
    if (err?.code !== 11000) throw err;
    // the same report saved twice at the same moment: the other save created it, so this one updates it
    return MarketingDailyReport.findOneAndUpdate(filter, update, { new: true, runValidators: true });
  }
};

// @route PUT /api/marketing/eod/daily-report
// Body: { memberId?, date, action: 'save' | 'submit', overrideReason?, header, social, production, alsoDone, priorities, blockers,
//         competitorWatch, sources }. A submitted report stays submitted: saving it again re-submits it.
export const saveDailyReport = async (req, res) => {
  try {
    const today = toDateStr();
    const who = await memberForWrite(req, req.body.memberId ? String(req.body.memberId) : '');
    if (who.error) return fail(res, who.error.status, who.error.message);
    const { member, self } = who;
    const manager = isManagerOrAdmin(req.user);
    const date = String(req.body.date ?? '');
    if (!isDay(date)) return fail(res, 400, 'The date must be YYYY-MM-DD.', { field: 'date' });
    const existing = await MarketingDailyReport.findOne({ memberId: member._id, entryDate: date }).lean();
    const info = await reportPagesOf(member, date);

    let input = cleanDailyReportInput(req.body, { today, pages: info.pages });
    if (input.ok && existing?.status === 'submitted' && input.value.action === 'save') input = cleanDailyReportInput({ ...req.body, action: 'submit' }, { today, pages: info.pages });
    if (!input.ok) return fail(res, 400, input.message, { field: input.field });
    const v = input.value;
    const submit = v.action === 'submit';

    if (!tenureOk(member, date)) return fail(res, 400, `${member.shortName || member.name} was not on the team on this day.`, { field: 'date' });
    if (await monthLocked(member._id, date)) return fail(res, 403, manager ? 'This month is closed. Reopen it in Month Close before changing reports.' : 'This month is closed. Only the Manager can reopen it.');
    const setting = await getCalendarSetting();
    const window = setting.editWindowDays ?? 2;
    const late = daysBetween(date, today) > window;
    if (late && !manager) return fail(res, 403, `You can file or change a report for ${window} days back. Ask the Marketing Manager for older days.`);
    const reason = String(req.body.overrideReason ?? '').trim();
    if (manager && (!self || late) && !reason) return fail(res, 400, 'A reason is required when filing for someone else or for an older day.', { reasonRequired: true });

    const w = cleanWatchInput(v.pages.includes('social') ? req.body.competitorWatch : null, { date });
    if (!w.ok) return fail(res, 400, w.message, { field: w.field });
    const watch = w.value;

    const warnings = [];
    let credited = [];
    if (submit) {
      const credit = await creditContext(member._id, date);
      credited = creditedValues({ report: v, brands: info.brands, metricByCode: credit.metricByCode, allowedIds: credit.allowedIds });
      if (v.social && !watch) warnings.push('No competitor watch in today\'s report.');
      if (v.social && credited.some((c) => POSTING_CODES.includes(c.code))) warnings.push(...(await overlapWarnings(member, date, info.brands)));
    }

    let competitor = null;
    if (watch) {
      const found = await competitorForWatch(watch, { submit, member, date });
      if (found.error) return fail(res, 400, found.error, { field: 'competitorWatch.competitorId' });
      competitor = found.competitor;
      if (competitor && submit) await fillCompetitorBlanks(competitor, watch);
    }

    const blockerText = isEmptyBlocker(v.blockers) ? '' : v.blockers.trim();
    const tellManagers = submit && blockerText && blockerText !== (existing?.blockersNotified ?? '');
    const now = new Date();
    const set = {
      pages: v.pages,
      status: submit ? 'submitted' : existing?.status ?? 'draft',
      header: v.header,
      social: v.social,
      production: v.production,
      alsoDone: v.alsoDone,
      priorities: v.priorities,
      blockers: v.blockers,
      sources: Object.entries(v.sources).map(([field, label]) => ({ field, label })),
      creditedValues: submit ? credited : [],
      warnings,
      lastEditedBy: req.user._id,
      lastEditedAt: now,
    };
    if (submit) {
      set.submittedAt = existing?.submittedAt ?? now;
      set.blockersNotified = blockerText;
    }
    const filter = { memberId: member._id, entryDate: date };
    let report = await upsertReport(filter, { $set: set, $setOnInsert: { memberId: member._id, entryDate: date, createdBy: req.user._id } });

    // the competitor watch rides on the report (one per report)
    let watchDoc = null;
    if (watch) {
      const { competitorId, newCompetitor, ...fields } = watch;
      watchDoc = await CompetitorWatch.findOneAndUpdate(
        { reportId: report._id },
        {
          $set: {
            ...fields,
            competitor: competitor?._id ?? null,
            competitorName: competitor?.name ?? newCompetitor?.name ?? '',
            category: watch.category || competitor?.category || '',
            tier: watch.tier || competitor?.tier || '',
            newCompetitor: competitor ? { name: '', instagram: '' } : newCompetitor,
            date,
            status: report.status,
            memberId: member._id,
            authorUserId: req.user._id,
            authorName: req.user.name ?? '',
          },
          $setOnInsert: { reportId: report._id },
        },
        { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
      ).lean();
    } else {
      await CompetitorWatch.deleteOne({ reportId: report._id });
    }
    if (idOf(report.competitorWatchId) !== idOf(watchDoc?._id)) {
      report = await MarketingDailyReport.findByIdAndUpdate(report._id, { competitorWatchId: watchDoc?._id ?? null }, { new: true });
    }

    let entry = null;
    if (submit) entry = await rebuildDay(member._id, date, { editedBy: req.user._id });

    if (tellManagers) {
      const recipients = await managerUserIds();
      await notify({
        recipients,
        type: NOTIFICATION_TYPES.MARKETING_EOD_BLOCKER,
        title: `${member.shortName || member.name} needs help (${date})`,
        body: blockerText.slice(0, 240),
        link: `/marketing/eod?tab=daily&date=${date}&member=${idOf(member)}`,
        createdBy: req.user._id,
        excludeUserId: req.user._id,
      });
    }
    if (!self || late || existing?.status === 'submitted') {
      await logAudit({
        table: 'mkt_daily_report',
        recordId: report._id,
        oldValue: existing ? { status: existing.status, day: date } : null,
        newValue: { status: report.status, day: date, credited: credited.map((c) => `${c.code}:${c.value}`).join(' ') },
        user: req.user,
        reason: reason || (self ? 'Member updated the Daily EOD' : 'Manager filed the Daily EOD for the member'),
      });
    }

    res.status(existing ? 200 : 201).json({
      report: reportView(report, watchDoc),
      entry: entry ? { hoursWorked: entry.hoursWorked, values: (entry.values ?? []).map((x) => ({ metricId: idOf(x.metricId), value: x.value })) } : null,
      credited,
      warnings,
    });
  } catch (error) {
    if (error?.name === 'ValidationError') return fail(res, 400, Object.values(error.errors ?? {})[0]?.message ?? error.message);
    fail(res, 500, error.message);
  }
};

// @route DELETE /api/marketing/eod/daily-report?date=&memberId=&reason=
export const deleteDailyReport = async (req, res) => {
  try {
    const date = String(req.query.date ?? '');
    if (!isDay(date)) return fail(res, 400, 'The date must be YYYY-MM-DD.');
    const who = await memberForWrite(req, req.query.memberId ? String(req.query.memberId) : '');
    if (who.error) return fail(res, who.error.status, who.error.message);
    const { member, self } = who;
    const manager = isManagerOrAdmin(req.user);
    const report = await MarketingDailyReport.findOne({ memberId: member._id, entryDate: date });
    if (!report) return fail(res, 404, 'There is no report for this day.');
    if (await monthLocked(member._id, date)) return fail(res, 403, 'This month is closed. Reopen it in Month Close first.');
    const setting = await getCalendarSetting();
    const late = daysBetween(date, toDateStr()) > (setting.editWindowDays ?? 2);
    if (late && !manager) return fail(res, 403, 'The edit window has passed. Ask the Marketing Manager.');
    const reason = String(req.body?.overrideReason ?? req.query.reason ?? '').trim();
    if (manager && (!self || late) && !reason) return fail(res, 400, 'A reason is required to delete someone else\'s report or an older one.', { reasonRequired: true });
    const wasSubmitted = report.status === 'submitted';
    await CompetitorWatch.deleteOne({ reportId: report._id });
    await report.deleteOne();
    if (wasSubmitted) await rebuildDay(member._id, date, { editedBy: req.user._id });
    await logAudit({ table: 'mkt_daily_report', recordId: report._id, oldValue: { status: report.status, day: date }, newValue: null, user: req.user, reason: reason || 'Member deleted the Daily EOD' });
    res.json({ message: 'Report deleted' });
  } catch (error) {
    fail(res, 500, error.message);
  }
};

// @route GET /api/marketing/eod/daily-reports?date=
export const getTeamDailyReports = async (req, res) => {
  try {
    if (!canViewTeam(req.user)) return fail(res, 403, 'Only the Marketing Manager or Management can view team data.');
    const date = String(req.query.date ?? toDateStr());
    if (!isDay(date)) return fail(res, 400, 'The date must be YYYY-MM-DD.');
    const reports = await MarketingDailyReport.find({ entryDate: date }).lean();
    const withReport = new Set(reports.map((r) => idOf(r.memberId)));
    const members = (await MarketingTeamMember.find().sort({ sortOrder: 1, name: 1 }).lean()).filter((m) => withReport.has(idOf(m)) || (m.isActive && tenureOk(m, date)));
    const infos = await reportPagesFor(members, date.slice(0, 7));
    const byMember = new Map(reports.map((r) => [idOf(r.memberId), r]));
    const watches = await CompetitorWatch.find({ _id: { $in: reports.map((r) => r.competitorWatchId).filter(Boolean) } }).select('competitorName').lean();
    const watchName = new Map(watches.map((w) => [idOf(w), w.competitorName]));
    const rows = members.map((m) => {
      const info = infos.get(idOf(m)) ?? { pages: [], roleName: '' };
      const r = byMember.get(idOf(m));
      return {
        memberId: idOf(m),
        name: m.name,
        shortName: m.shortName,
        roleName: info.roleName,
        pages: r?.pages?.length ? r.pages : info.pages,
        status: r ? r.status : info.pages.length ? 'not_filed' : 'not_required',
        submittedAt: r?.submittedAt ?? null,
        inTime: r?.header?.inTime ?? '',
        outTime: r?.header?.outTime ?? '',
        hours: r ? hoursBetween(r.header?.inTime, r.header?.outTime) : null,
        blockers: r && !isEmptyBlocker(r.blockers) ? r.blockers : '',
        competitor: r?.competitorWatchId ? watchName.get(idOf(r.competitorWatchId)) ?? '' : '',
        warnings: r?.warnings ?? [],
      };
    });
    const count = (s) => rows.filter((r) => r.status === s).length;
    res.json({
      date,
      today: toDateStr(),
      rows,
      summary: { submitted: count('submitted'), draft: count('draft'), notFiled: count('not_filed'), notRequired: count('not_required'), blockers: rows.filter((r) => r.blockers).length },
    });
  } catch (error) {
    fail(res, 500, error.message);
  }
};

// @route GET /api/marketing/eod/report-setup — the Setup panel: pages per role and per member, the pages each member handles.
export const getReportSetup = async (req, res) => {
  try {
    if (!isManagerOrAdmin(req.user)) return fail(res, 403, 'Only the Marketing Manager or Admin can do this.');
    const month = toDateStr().slice(0, 7);
    const members = await MarketingTeamMember.find({ isActive: true }).sort({ sortOrder: 1, name: 1 }).lean();
    const infos = await reportPagesFor(members, month);
    res.json({
      roles: await rolePageDefaults(),
      members: members.map((m) => {
        const info = infos.get(idOf(m));
        return {
          id: idOf(m),
          name: m.name,
          shortName: m.shortName,
          roleName: info?.roleName ?? '',
          pages: info?.pages ?? [],
          pagesSource: info?.source ?? 'default',
          ownPages: Array.isArray(m.reportPages) ? m.reportPages : null,
          brands: Array.isArray(m.reportBrands) && m.reportBrands.length ? m.reportBrands : null,
        };
      }),
      dailyReportFrom: await dailyReportFrom(),
    });
  } catch (error) {
    fail(res, 500, error.message);
  }
};

const cleanPagesInput = (v) => (v === null ? null : Array.isArray(v) ? REPORT_PAGES.filter((p) => v.includes(p)) : undefined);
const cleanBrandsInput = (v) => (v === null ? null : Array.isArray(v) ? BRANDS.filter((b) => v.includes(b)) : undefined);

// @route POST /api/marketing/eod/report-setup
// { roleId, pages: ['social'] | null }  |  { memberId, pages?: [...] | null, brands?: [...] | null }  |  { dailyReportFrom: 'YYYY-MM-DD' | null }
// null = back to the default (the role's / worked out / every page / off).
export const saveReportSetup = async (req, res) => {
  try {
    if (!isManagerOrAdmin(req.user)) return fail(res, 403, 'Only the Marketing Manager or Admin can do this.');
    const b = req.body ?? {};
    if (b.roleId) {
      if (!mongoose.isValidObjectId(b.roleId)) return fail(res, 400, 'Unknown role.');
      const pages = cleanPagesInput(b.pages);
      if (pages === undefined) return fail(res, 400, 'Choose the pages: Social Media, Production, both or neither.');
      const role = await MarketingRole.findById(b.roleId);
      if (!role) return fail(res, 404, 'Role not found.');
      const before = Array.isArray(role.reportPages) ? [...role.reportPages] : null;
      if (pages === null) role.reportPages = undefined;
      else role.reportPages = pages;
      await role.save();
      await logAudit({ table: 'mkt_role', recordId: role._id, field: 'reportPages', oldValue: before, newValue: pages, user: req.user, reason: 'Daily EOD pages for the role' });
      return res.json({ message: 'Saved' });
    }
    if (b.memberId) {
      if (!mongoose.isValidObjectId(b.memberId)) return fail(res, 400, 'Unknown team member.');
      const member = await MarketingTeamMember.findById(b.memberId);
      if (!member) return fail(res, 404, 'Team member not found.');
      const before = { pages: Array.isArray(member.reportPages) ? [...member.reportPages] : null, brands: Array.isArray(member.reportBrands) ? [...member.reportBrands] : null };
      if ('pages' in b) {
        const pages = cleanPagesInput(b.pages);
        if (pages === undefined) return fail(res, 400, 'Choose the pages: Social Media, Production, both or neither.');
        member.reportPages = pages === null ? undefined : pages;
      }
      if ('brands' in b) {
        const brands = cleanBrandsInput(b.brands);
        if (brands === undefined) return fail(res, 400, 'Choose the Instagram pages this person handles.');
        member.reportBrands = brands === null || !brands.length ? undefined : brands;
      }
      await member.save();
      await logAudit({ table: 'mkt_team_member', recordId: member._id, field: 'reportPages', oldValue: before, newValue: { pages: member.reportPages ?? null, brands: member.reportBrands ?? null }, user: req.user, reason: 'Daily EOD pages for the member' });
      return res.json({ message: 'Saved' });
    }
    if ('dailyReportFrom' in b) {
      const from = b.dailyReportFrom === null || b.dailyReportFrom === '' ? null : String(b.dailyReportFrom);
      if (from !== null && !isDay(from)) return fail(res, 400, 'The date must be YYYY-MM-DD.');
      const setting = (await MarketingCalendarSetting.findOne()) ?? new MarketingCalendarSetting();
      const before = setting.dailyReportFrom ?? null;
      setting.dailyReportFrom = from;
      await setting.save();
      await logAudit({ table: 'mkt_calendar_setting', recordId: setting._id, field: 'dailyReportFrom', oldValue: before, newValue: from, user: req.user, reason: 'Daily EOD counts as filed from' });
      return res.json({ message: 'Saved', dailyReportFrom: from });
    }
    fail(res, 400, 'Nothing to save.');
  } catch (error) {
    fail(res, 500, error.message);
  }
};

// @route GET /api/marketing/eod/competitor-watches?competitorId=&from=&to=&limit=
// Submitted watches, newest first. Team viewers see every watch; a team member sees their own.
export const listCompetitorWatches = async (req, res) => {
  try {
    const filter = { status: 'submitted' };
    if (!canViewTeam(req.user)) {
      const own = await findOwnMember(req.user);
      if (!own) return fail(res, 403, 'You are not on the Marketing team.');
      filter.memberId = own._id;
    }
    if (req.query.competitorId) {
      if (!mongoose.isValidObjectId(req.query.competitorId)) return fail(res, 400, 'Unknown competitor.');
      filter.competitor = req.query.competitorId;
    }
    const from = req.query.from ? String(req.query.from) : '';
    const to = req.query.to ? String(req.query.to) : '';
    if ((from && !isDay(from)) || (to && !isDay(to))) return fail(res, 400, 'The dates must be YYYY-MM-DD.');
    if (from || to) filter.date = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    const rows = await CompetitorWatch.find(filter).sort({ date: -1, updatedAt: -1 }).limit(limit).lean();
    res.json({ watches: rows.map(watchView) });
  } catch (error) {
    fail(res, 500, error.message);
  }
};
