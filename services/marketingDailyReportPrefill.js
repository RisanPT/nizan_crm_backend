import ContentItem from '../models/ContentItem.js';
import EnquiryCount from '../models/EnquiryCount.js';
import Lead from '../models/Lead.js';
import CampaignDailyMetric from '../models/CampaignDailyMetric.js';
import CampaignAdDailyMetric from '../models/CampaignAdDailyMetric.js';
import CampaignAd from '../models/CampaignAd.js';
import Campaign from '../models/Campaign.js';
import MarketingShoot from '../models/MarketingShoot.js';
import WorkFootage from '../models/WorkFootage.js';
import MarketingTask from '../models/MarketingTask.js';
import MarketingAsset from '../models/MarketingAsset.js';
import Attendance from '../models/Attendance.js';
import User from '../models/User.js';
import { marketingTimebox } from './marketingTimebox.js';
import { managerNameFor } from './marketingReportPages.js';
import { formatOf, postedItems } from '../utils/marketingSocialsStats.js';
import { sourceKeyOf } from '../utils/marketingLeadStages.js';
import { BRANDS, OTHER_PLATFORMS } from '../utils/marketingDailyReport.js';

// What the Daily EOD form can fill in by itself for a member's day, from data the CRM already has. Every value stays editable in the
// form; every part comes back empty when its source is not connected or has nothing for the day (it never fails the form).
//   In / Out       Timebox (when connected), else the CRM attendance check-in / check-out
//   Manager        the member holding the "Marketing Manager" role
//   Posted today   Socials posts out that day per page (the Instagram sync marks synced posts published; stories, trial reels and
//                  collabs only when they were marked in Socials — Instagram does not report them)
//   Leads          the Sales team's typed enquiry counts for the day (per page), else the leads saved in the CRM
//   Meta ads       the day's campaign figures (Meta sync or Campaigns hub import) and the best ad of the day
//   Production     Shoot Planner (plans, storyboards, frames shot), Work Footage (uploaded, sent to an editor), the next shoot and
//                  the last shoot's assets / scheduled posts

const IST = 5.5 * 60 * 60 * 1000;
const istStart = (day) => new Date(Date.parse(`${day}T00:00:00Z`) - IST);
const istEnd = (day) => new Date(istStart(day).getTime() + 24 * 60 * 60 * 1000);
const istDay = (d) => (d ? new Date(new Date(d).getTime() + IST).toISOString().slice(0, 10) : '');
const hhmm = (d) => (d ? new Date(new Date(d).getTime() + IST).toISOString().slice(11, 16) : '');
const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const inDay = (d, start, end) => d && new Date(d) >= start && new Date(d) < end;
const money = (n) => `₹${Math.round(n).toLocaleString('en-IN')}`;

const LEAD_CHANNELS = { igMain: 'IG Leads — Main Page', igKerala: 'IG Leads — Kerala Page', whatsapp: 'WhatsApp (Organic)' };

/** In / Out for the day: Timebox first, else the CRM attendance. → { inTime, outTime, source } | null */
const inOutFor = async (member, date) => {
  const tb = await marketingTimebox([member], date, date, ['days']).catch(() => null);
  if (tb?.status?.ok) {
    const r = tb.days.get(`${idOf(member)}|${date}`);
    if (r?.loginAt) return { inTime: hhmm(r.loginAt), outTime: r.logoutAt ? hhmm(r.logoutAt) : '', source: 'Timebox' };
  }
  if (!member.userId) return null;
  const user = await User.findById(member.userId).select('employeeId').lean();
  if (!user?.employeeId) return null;
  const att = await Attendance.findOne({ employeeId: user.employeeId, date: { $gte: istStart(date), $lt: istEnd(date) } }).select('checkInTime checkOutTime').lean();
  if (!att?.checkInTime) return null;
  return { inTime: hhmm(att.checkInTime), outTime: att.checkOutTime ? hhmm(att.checkOutTime) : '', source: 'Attendance' };
};

/** Posted today per page + other platforms. → { pages, otherPlatforms, source } | null */
const postedFor = async (date) => {
  const start = istStart(date);
  const end = istEnd(date);
  const items = await ContentItem.find({ status: 'published', $or: [{ publishedDate: { $gte: start, $lt: end } }, { publishedDate: null, scheduledDate: { $gte: start, $lt: end } }] })
    .select('platform contentType brand status publishedDate scheduledDate metricsSource')
    .limit(2000)
    .lean();
  const posted = postedItems(items, { from: date, to: date });
  if (!posted.length) return null;
  const pages = BRANDS.map((brand) => ({ brand, posts: 0, reels: 0, stories: 0, trialReels: 0, drafts: null, collab: 0 }));
  const otherPlatforms = Object.fromEntries(OTHER_PLATFORMS.map((k) => [k, 0]));
  let synced = false;
  for (const it of posted) {
    if (it.metricsSource === 'instagram') synced = true;
    if (it.platform === 'instagram') {
      const row = pages.find((p) => p.brand === (it.brand ?? 'main'));
      if (!row) continue;
      const f = it.contentType === 'video' ? 'reels' : formatOf(it.contentType);
      if (f === 'feed') row.posts += 1;
      else if (f === 'reels' || f === 'trialReels' || f === 'stories' || f === 'collab') row[f] += 1;
    } else if (OTHER_PLATFORMS.includes(it.platform)) {
      otherPlatforms[it.platform] += 1;
    }
  }
  return { pages, otherPlatforms, source: synced ? 'Instagram + Socials' : 'Socials' };
};

/** Leads counted for the day. → { leads, source } | null */
const leadsFor = async (date) => {
  const rows = await EnquiryCount.find({ date, channel: { $in: Object.values(LEAD_CHANNELS) } }).select('channel count').lean();
  if (rows.length) {
    const byChannel = new Map(rows.map((r) => [r.channel, r.count]));
    const leads = Object.fromEntries(Object.entries(LEAD_CHANNELS).map(([k, ch]) => [k, byChannel.has(ch) ? byChannel.get(ch) : null]));
    return { leads, source: 'Sales enquiry counts' };
  }
  const start = istStart(date);
  const end = istEnd(date);
  const saved = await Lead.find({ $or: [{ leadDate: { $gte: start, $lt: end } }, { leadDate: null, createdAt: { $gte: start, $lt: end } }] }).select('source').limit(5000).lean();
  if (!saved.length) return null;
  const leads = { igMain: 0, igKerala: 0, whatsapp: 0 };
  for (const l of saved) {
    const k = sourceKeyOf(l.source);
    if (k === 'ig_main') leads.igMain += 1;
    else if (k === 'ig_kerala') leads.igKerala += 1;
    else if (k === 'whatsapp') leads.whatsapp += 1;
  }
  return { leads, source: 'CRM leads' };
};

/** Meta ads for the day. → { ads, source } | null */
const adsFor = async (date) => {
  const rows = await CampaignDailyMetric.find({ day: date }).lean();
  if (!rows.length) return null;
  const sum = (k) => rows.reduce((s, r) => s + (Number(r[k]) || 0), 0);
  const ads = { reported: true, spend: Math.round(sum('spend') * 100) / 100, reach: sum('reach'), clicks: sum('clicks'), leads: sum('results'), bestAd: '' };
  const top = await CampaignAdDailyMetric.find({ day: date }).sort({ results: -1, clicks: -1, spend: -1 }).limit(1).lean();
  if (top.length) {
    const [ad, campaign] = await Promise.all([CampaignAd.findById(top[0].adId).select('name').lean(), Campaign.findById(top[0].campaignId).select('title').lean()]);
    const t = top[0];
    ads.bestAd = `${campaign?.title ?? 'Campaign'} — ${ad?.name ?? 'Ad'}: ${t.results || 0} results, ${t.clicks || 0} clicks, ${money(t.spend || 0)} spent`;
  } else {
    const best = [...rows].sort((a, b) => (b.results || 0) - (a.results || 0) || (b.clicks || 0) - (a.clicks || 0))[0];
    const campaign = await Campaign.findById(best.campaignId).select('title').lean();
    if (campaign) ads.bestAd = `${campaign.title}: ${best.results || 0} results, ${best.clicks || 0} clicks, ${money(best.spend || 0)} spent`;
  }
  return { ads, source: rows.some((r) => r.source === 'api') ? 'Meta ads' : 'Campaigns hub' };
};

/** Production pipeline + editor log + shoot coordination + after the shoot. */
const productionFor = async (date) => {
  const start = istStart(date);
  const end = istEnd(date);
  const out = { values: {}, sources: {} };

  const [plans, withDocs, withFrames, footageLinked, footageStatus] = await Promise.all([
    MarketingShoot.countDocuments({ createdAt: { $gte: start, $lt: end } }),
    MarketingShoot.find({ documents: { $elemMatch: { part: 'storyboard', addedAt: { $gte: start, $lt: end } } } }).select('documents.part documents.addedAt').lean(),
    MarketingShoot.find({ 'storyboard.shotAt': { $gte: start, $lt: end } }).select('storyboard.shotAt').lean(),
    WorkFootage.find({ 'links.addedAt': { $gte: start, $lt: end } }).select('links.addedAt links.videoCount').lean(),
    WorkFootage.find({ status: { $in: ['in_edit', 'edited'] }, statusAt: { $gte: start, $lt: end } }).select('_id').lean(),
  ]);
  const storyboards = withDocs.reduce((s, sh) => s + (sh.documents ?? []).filter((d) => d.part === 'storyboard' && inDay(d.addedAt, start, end)).length, 0);
  const shot = withFrames.reduce((s, sh) => s + (sh.storyboard ?? []).filter((f) => inDay(f.shotAt, start, end)).length, 0);
  const uploaded = footageLinked.reduce((s, fo) => s + (fo.links ?? []).filter((l) => inDay(l.addedAt, start, end)).reduce((a, l) => a + (l.videoCount > 0 ? l.videoCount : 1), 0), 0);
  if (plans || storyboards || shot || uploaded || footageStatus.length) {
    out.values.pipeline = { plans, storyboards, shot, uploaded, assigned: footageStatus.length };
    out.sources['production.pipeline'] = 'Shoot Planner + Footage';
  }

  // the editor log: footage sent to an editor and still being edited, plus what came back edited that day
  const log = await WorkFootage.find({ $or: [{ status: 'in_edit', statusAt: { $lt: end } }, { status: 'edited', statusAt: { $gte: start, $lt: end } }] })
    .sort({ statusAt: -1 })
    .limit(15)
    .select('folderName day links status editorName statusAt taskId')
    .lean();
  if (log.length) {
    const tasks = await MarketingTask.find({ _id: { $in: log.map((f) => f.taskId).filter(Boolean) } }).select('dueDate').lean();
    const dueOf = new Map(tasks.map((t) => [idOf(t), t.dueDate ? istDay(t.dueDate) : '']));
    out.values.editorLog = log.map((f) => ({
      video: f.folderName || `Work footage ${f.day}`,
      storyboardLink: '',
      dropboxLink: (f.links ?? []).find((l) => l.source === 'dropbox')?.url ?? f.links?.[0]?.url ?? '',
      editor: f.editorName ?? '',
      due: f.taskId ? dueOf.get(idOf(f.taskId)) ?? '' : '',
      status: f.status === 'edited' ? 'Draft received' : inDay(f.statusAt, start, end) ? 'Assigned' : 'Editing',
      footageId: idOf(f),
    }));
    out.sources['production.editorLog'] = 'Footage';
  }

  // shoot coordination: the next shoot that is not done or cancelled
  const next = await MarketingShoot.findOne({ shootDate: { $gte: date }, status: { $nin: ['completed', 'cancelled'] } })
    .sort({ shootDate: 1, startTime: 1 })
    .select('title shootDate startTime logistics.callTime logistics.checklist location')
    .lean();
  // "ready" when every checklist item is ticked, else "pending: " and the items still open
  const propsText = (list) => {
    if (!list.length) return '';
    const open = list.filter((c) => !c.done).map((c) => String(c.text ?? '').trim()).filter(Boolean);
    return open.length ? `pending: ${open.join(', ')}`.slice(0, 200) : 'ready';
  };
  if (next) {
    const list = next.logistics?.checklist ?? [];
    const time = next.startTime || next.logistics?.callTime || '';
    out.values.shoot = {
      when: `${next.shootDate}${time ? ` ${time}` : ''} — ${next.title}`,
      location: next.location ?? '',
      artistModelConfirmed: null,
      props: propsText(list),
      permissions: '',
      shootId: idOf(next),
    };
    out.sources['production.shoot'] = 'Shoot Planner';
  }

  // after the shoot: the latest shoot on or before the day that was filmed
  const last = await MarketingShoot.findOne({ shootDate: { $lte: date }, status: { $in: ['in_production', 'post_production', 'completed'] } }).sort({ shootDate: -1 }).select('title shootDate').lean();
  if (last) {
    const [assets, post] = await Promise.all([
      MarketingAsset.find({ shootId: last._id }).select('stage approvedAt').lean(),
      ContentItem.findOne({ shootId: last._id, status: { $in: ['scheduled', 'published'] } }).sort({ scheduledDate: 1 }).select('platform scheduledDate').lean(),
    ]);
    const edited = assets.filter((a) => ['post_produced', 'in_review', 'approved'].includes(a.stage)).length;
    const approvedAt = assets.map((a) => a.approvedAt).filter(Boolean).sort((a, b) => new Date(b) - new Date(a))[0];
    out.values.afterShoot = {
      rawBackedUp: assets.length ? true : null,
      editedCut: edited ? `${edited} edited — ${last.title}` : '',
      revisionRounds: null,
      approvedBy: '',
      approvedOn: approvedAt ? istDay(approvedAt) : '',
      scheduledPlatform: post?.platform ?? '',
      scheduledOn: post?.scheduledDate ? istDay(post.scheduledDate) : '',
    };
    out.sources['production.afterShoot'] = 'Shoot Planner';
  }
  return out;
};

/**
 * Everything the form can fill in for [member] on [date]. [pages]: which pages they file.
 * → { values: { header, social?, production? }, sources: { 'part.path': label }, notices: [text] }
 */
export const prefillFor = async (member, date, { pages = [] } = {}) => {
  const values = { header: {} };
  const sources = {};
  const notices = [];
  const attempt = async (label, fn) => {
    try {
      await fn();
    } catch (err) {
      console.error(`Daily EOD prefill (${label}) failed:`, err.message);
      notices.push(`${label} could not be filled in automatically; type it in.`);
    }
  };

  await attempt('In / Out time', async () => {
    const io = await inOutFor(member, date);
    if (io) {
      values.header.inTime = io.inTime;
      values.header.outTime = io.outTime;
      if (io.inTime) sources['header.inTime'] = io.source;
      if (io.outTime) sources['header.outTime'] = io.source;
    }
  });
  await attempt('Manager', async () => {
    const name = await managerNameFor(date.slice(0, 7));
    if (name) values.header.managerName = name;
  });

  if (pages.includes('social')) {
    values.social = {};
    await attempt('Posted today', async () => {
      const p = await postedFor(date);
      if (p) {
        values.social.pages = p.pages;
        values.social.otherPlatforms = p.otherPlatforms;
        sources['social.pages'] = p.source;
        sources['social.otherPlatforms'] = p.source;
      }
    });
    await attempt('Leads counted today', async () => {
      const l = await leadsFor(date);
      if (l) {
        values.social.leads = l.leads;
        sources['social.leads'] = l.source;
      }
    });
    await attempt('Meta ads', async () => {
      const a = await adsFor(date);
      if (a) {
        values.social.ads = a.ads;
        sources['social.ads'] = a.source;
      }
    });
  }

  if (pages.includes('production')) {
    await attempt('Production', async () => {
      const p = await productionFor(date);
      values.production = p.values;
      Object.assign(sources, p.sources);
    });
  }
  return { values, sources, notices };
};
