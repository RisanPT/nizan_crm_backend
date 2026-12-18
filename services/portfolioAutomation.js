// PORTFOLIO AUTOMATION — every 10 minutes (2026-12-17). Off with PORTFOLIO_AUTOMATION=off; each part has its own switch in
// Portfolio Management → Setup → Automation (utils/portfolioAutomation.js). Nothing here deletes anything.
//   • Dropbox (when connected): folders for new shoots, raw footage and edits picked up, final copies finished, the gallery's company
//     copies gathered, editors taken off a shoot's folder 14 days after it completed
//   • shoots move on their own from what has happened (services/shootProgress.js): the shoot day, raw footage, edits, posts
//   • once a day (09:30 IST by default) the reminders: shoot tomorrow, cost not approved, no raw footage, edit due / late, review waiting,
//     approved but not posted — each once (claimed first: models/PortfolioReminder.js), plus the managers' late-edits digest
import MarketingShoot from '../models/MarketingShoot.js';
import MarketingAsset from '../models/MarketingAsset.js';
import ContentItem from '../models/ContentItem.js';
import ShootEdit from '../models/ShootEdit.js';
import PortfolioReminder from '../models/PortfolioReminder.js';
import PortfolioAutomation from '../models/PortfolioAutomation.js';
import User from '../models/User.js';
import { MarketingTeamMember } from '../models/MarketingEod.js';
import { dropboxEnabled } from './dropbox.js';
import * as SD from './shootDropbox.js';
import { moveEdit, reviewerIds } from './shootEdits.js';
import { expireRights, runTalentDaily } from './talent.js';
import { syncShootProgress } from './shootProgress.js';
import { followLinkedWorks } from './shootWork.js';
import { loadPortfolioSettings } from './portfolioSettings.js';
import { costState } from '../utils/shootCost.js';
import { dueReminders, lateDigest } from '../utils/portfolioAutomation.js';
import { EDITS_LINK } from '../utils/shootEdits.js';
import { getUserIdsByRoles, notify, NOTIFICATION_TYPES } from '../utils/notify.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const istNow = (now) => new Date(now.getTime() + 5.5 * 3600 * 1000);
const istDay = (now) => istNow(now).toISOString().slice(0, 10);
const istMinutes = (now) => {
  const d = istNow(now);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
};
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const OPEN = ['planned', 'pre_production', 'in_production', 'post_production'];
export const SHOOT_LINK = (id) => `/marketing/portfolio?tab=planner&shoot=${id}`;
export const READY_LINK = '/marketing/portfolio?tab=ready';
export const UNSHARE_AFTER_DAYS = 14;

const claim = async (key) => {
  try {
    await PortfolioReminder.create({ key });
    return true;
  } catch (e) {
    if (e?.code === 11000) return false;
    throw e;
  }
};

/** The logins of a shoot's crew (team members with a login, and artists by their employee record). The artists of a marketing-shoot
 *  WORK (crew lines fromWork — services/shootWork.js) are not: their work reminds them, as any work does. */
const crewUserIds = async (shoot) => {
  const crew = (shoot.crew ?? []).filter((c) => !c.fromWork);
  const memberIds = crew.map((c) => c.memberId).filter(Boolean);
  const employeeIds = crew.map((c) => c.employeeId).filter(Boolean);
  const [members, users] = await Promise.all([
    memberIds.length ? MarketingTeamMember.find({ _id: { $in: memberIds } }).select('userId').lean() : [],
    employeeIds.length ? User.find({ employeeId: { $in: employeeIds }, active: { $ne: false } }).select('_id').lean() : [],
  ]);
  return [...new Set([...members.map((m) => idOf(m.userId)).filter(Boolean), ...users.map(idOf)])];
};

const editorUserId = async (memberId) => {
  if (!memberId) return null;
  const m = await MarketingTeamMember.findById(memberId).select('userId').lean();
  return m?.userId ? idOf(m.userId) : null;
};

// ── Dropbox ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const runDropboxPart = async (settings, now = new Date()) => {
  const out = { prepared: 0, raw: 0, edits: 0, finals: 0, unshared: 0, gather: null };
  if (!dropboxEnabled()) return out;
  const today = istDay(now);
  if (settings.switches.dropboxFolders) {
    const missing = await MarketingShoot.find({ status: { $in: OPEN }, 'dropbox.path': { $in: ['', null] }, shootDate: { $gte: addDays(today, -30) } }).sort({ shootDate: 1 }).limit(10).lean();
    for (const s of missing) if ((await SD.prepareShootFolder(s))?.path) out.prepared += 1;
  }
  if (settings.switches.dropboxPickup) {
    // from the shoot day until its edits are done (and a week after, for late files)
    const live = await MarketingShoot.find({ 'dropbox.path': { $nin: ['', null] }, status: { $ne: 'cancelled' }, shootDate: { $lte: addDays(today, 1), $gte: addDays(today, -90) } }).limit(100).lean();
    for (const s of live) {
      if (s.status === 'completed' && s.updatedAt && now - new Date(s.updatedAt) > 7 * 864e5) continue;
      out.raw += (await SD.pickUpRaw(s)).added;
      out.edits += (await SD.pickUpEdits(await MarketingShoot.findById(s._id).lean(), moveEdit)).attached;
    }
  }
  out.finals = await SD.checkFinalJobs();
  // editors leave a shoot's folder two weeks after it completed (the company keeps every file)
  const done = await MarketingShoot.find({ status: { $in: ['completed', 'cancelled'] }, 'dropbox.sharedFolderId': { $nin: ['', null] }, 'dropbox.members': { $elemMatch: { removedAt: null } }, updatedAt: { $lte: new Date(now.getTime() - UNSHARE_AFTER_DAYS * 864e5) } }).limit(20).lean();
  for (const s of done) out.unshared += await SD.unshareEditors(s);
  if (settings.switches.keepCompanyCopies) out.gather = await SD.gatherStep({ batch: 20 });
  return out;
};

// ── shoots move on their own ─────────────────────────────────────────────────────────────────────────────────────────────────
export const runProgressPart = async (now = new Date()) => {
  const today = istDay(now);
  const shoots = await MarketingShoot.find({ status: { $in: OPEN }, shootDate: { $lte: today, $gte: addDays(today, -180) } }).select('_id status').limit(300).lean();
  let moved = 0;
  for (const s of shoots) {
    const after = await syncShootProgress(s._id);
    if (after && after.status !== s.status) moved += 1;
  }
  return moved;
};

// ── the daily reminders ──────────────────────────────────────────────────────────────────────────────────────────────────────
const shootFacts = (s, rawAssetShoots = new Set()) => ({
  id: idOf(s),
  title: s.title,
  shootDate: s.shootDate,
  status: s.status,
  costState: costState(s).state,
  // camera files in its Dropbox Raw folder — or, with Dropbox off, a raw asset pasted on it from the shoot day on (audit CP-10)
  rawFiles: (s.dropbox?.rawFiles ?? 0) || (rawAssetShoots.has(idOf(s)) ? 1 : 0),
  productionDone: !!(s.milestones ?? []).find((m) => m.key === 'production')?.doneAt,
  callTime: s.logistics?.callTime ?? '',
  location: s.location ?? '',
  openChecklist: (s.logistics?.checklist ?? []).filter((c) => !c.done).length,
  reminded: s.reminded ?? [],
});

/** The shoots (of [shoots]) with a raw asset pasted on them from their shoot day on (IST). → Set of shoot ids. */
const shootsWithRawAssets = async (shoots) => {
  if (!shoots.length) return new Set();
  const rows = await MarketingAsset.find({ shootId: { $in: shoots.map((s) => s._id) }, stage: 'raw' }).select('shootId createdAt').lean();
  const dayOf = new Map(shoots.map((s) => [idOf(s), s.shootDate]));
  return new Set(rows.filter((a) => istDay(a.createdAt) >= (dayOf.get(idOf(a.shootId)) ?? '9999')).map((a) => idOf(a.shootId)));
};

/** Sends the day's reminders once. → how many went out. */
export const runReminders = async (settings, now = new Date()) => {
  if (!settings.switches.reminders) return 0;
  const today = istDay(now);
  const shoots = await MarketingShoot.find({ status: { $in: OPEN }, shootDate: { $gte: addDays(today, -10), $lte: addDays(today, 3) } }).lean();
  const edits = await ShootEdit.find({ status: { $in: ['to_edit', 'editing', 'changes', 'in_review'] } }).limit(2000).lean();
  const shootOf = new Map((await MarketingShoot.find({ _id: { $in: [...new Set(edits.map((e) => idOf(e.shootId)))] } }).select('title status').lean()).map((s) => [idOf(s), s]));
  const liveEdits = edits.filter((e) => !['cancelled', 'completed'].includes(shootOf.get(idOf(e.shootId))?.status));
  const editRows = liveEdits.map((e) => ({ id: idOf(e), title: e.title, shootTitle: shootOf.get(idOf(e.shootId))?.title ?? '', status: e.status, dueDate: e.dueDate, statusAt: e.statusAt, editorMemberId: e.editorMemberId, editorName: e.editorName, reminded: e.reminded ?? [] }));
  // approved final outputs of shoots, from the last 30 days, not posted
  const assets = await MarketingAsset.find({ shootId: { $ne: null }, isFinal: true, stage: 'approved', approvedAt: { $gte: new Date(now.getTime() - 30 * 864e5) } }).select('title approvedAt shootId post rights talentApproval').lean();
  const postedIds = new Set((await ContentItem.find({ assetId: { $in: assets.map((a) => a._id) }, status: 'published' }).select('assetId').lean()).map((c) => idOf(c.assetId)));
  // an output that may not be posted yet (someone has not signed, rights ended, or the talent has not seen it) is not nagged about
  const blocked = (a) => a.rights?.expired === true || (a.rights?.missing ?? []).length > 0 || ['waiting', 'changes'].includes(a.talentApproval?.state);
  const assetRows = assets.map((a) => ({ id: idOf(a), title: a.title, approvedAt: a.approvedAt, posted: postedIds.has(idOf(a)) || ['posted', 'skipped'].includes(a.post?.state) || blocked(a), reminded: [] }));
  const assetById = new Map(assets.map((a) => [idOf(a), a]));
  const plannerOf = new Map((await MarketingShoot.find({ _id: { $in: [...new Set(assets.map((a) => idOf(a.shootId)))] } }).select('createdBy').lean()).map((x) => [idOf(x), x.createdBy ? idOf(x.createdBy) : null]));

  const rawAssetShoots = await shootsWithRawAssets(shoots);
  const due = dueReminders({ today, shoots: shoots.map((s) => shootFacts(s, rawAssetShoots)), edits: editRows, assets: assetRows, settings });
  const reviewers = await reviewerIds();
  const financeHeads = (await getUserIdsByRoles(['finance_head'])).map(idOf);
  const shootById = new Map(shoots.map((s) => [idOf(s), s]));
  const editById = new Map(liveEdits.map((e) => [idOf(e), e]));
  let sent = 0;
  for (const r of due) {
    // who first: a reminder nobody can receive yet (an edit with no editor) is not used up — it goes once someone can (audit CP-11)
    let recipients = [];
    let type = NOTIFICATION_TYPES.SHOOT_REMINDER;
    let link = READY_LINK;
    if (r.on === 'shoot') {
      const s = shootById.get(r.id);
      link = SHOOT_LINK(r.id);
      const crew = await crewUserIds(s);
      if (r.to === 'crew') recipients = crew;
      else if (r.to === 'creator_finance') recipients = [idOf(s.createdBy), ...financeHeads];
      else recipients = [...crew, ...reviewers];
    } else if (r.on === 'edit') {
      const e = editById.get(r.id);
      link = EDITS_LINK;
      if (r.to === 'reviewers') {
        recipients = reviewers;
        type = NOTIFICATION_TYPES.SHOOT_EDIT_REVIEW;
      } else {
        recipients = [await editorUserId(e.editorMemberId)];
        type = NOTIFICATION_TYPES.SHOOT_EDIT_DUE;
      }
    } else {
      // not posted: whoever planned the shoot (Marketing) and the reviewers
      recipients = [plannerOf.get(idOf(assetById.get(r.id)?.shootId)), ...reviewers];
    }
    recipients = [...new Set(recipients.filter(Boolean))];
    if (!recipients.length) continue;
    if (!(await claim(`pa:${r.on}:${r.id}:${r.key}`))) continue;
    if (r.on === 'shoot') await MarketingShoot.updateOne({ _id: r.id }, { $addToSet: { reminded: r.key } });
    else if (r.on === 'edit') await ShootEdit.updateOne({ _id: r.id }, { $addToSet: { reminded: r.key } });
    try {
      await notify({ recipients, type, title: r.title.slice(0, 200), body: r.body.slice(0, 600), link });
      sent += 1;
    } catch (err) {
      console.error('portfolio reminder failed:', err.message);
    }
  }
  // the managers' digest of late edits — once a day
  const digest = lateDigest(editRows, today);
  if (digest && reviewers.length && (await claim(`pa:late-digest:${today}`))) {
    await notify({ recipients: reviewers, type: NOTIFICATION_TYPES.SHOOT_EDIT_DUE, title: digest.title, body: digest.body, link: `${EDITS_LINK}&late=1` });
    sent += 1;
  }
  return sent;
};

/** One run of everything (the tick). [force] runs the reminders whatever the time and day (tests, "Run now"). */
export const runPortfolioAutomation = async ({ now = new Date(), force = false } = {}) => {
  const settings = await loadPortfolioSettings({ fresh: true });
  const result = { dropbox: null, works: 0, moved: 0, reminders: 0, talent: 0 };
  try {
    result.dropbox = await runDropboxPart(settings, now);
  } catch (err) {
    console.error('portfolio automation (Dropbox) failed:', err.message);
  }
  // plans of marketing shoots booked as works follow their works (day, time, place, artists, cancelled, done) — before progress reads them
  result.works = await followLinkedWorks();
  try {
    result.moved = await runProgressPart(now);
  } catch (err) {
    console.error('portfolio automation (progress) failed:', err.message);
  }
  const today = istDay(now);
  if (force || istMinutes(now) >= settings.reminderAtMin) {
    // the day is claimed on the settings record, so two servers never both send
    const claimed = force || (await PortfolioAutomation.updateOne({ key: 'main', lastReminderDay: { $ne: today } }, { $set: { lastReminderDay: today } }, { upsert: false })).modifiedCount === 1 || (await firstDay(today));
    if (claimed) {
      try {
        result.reminders = await runReminders(settings, now);
      } catch (err) {
        console.error('portfolio automation (reminders) failed:', err.message);
      }
      // rights that ended leave Ready to post whatever the switches say (audit TL-12)
      try {
        result.expired = await expireRights({ today, reviewers: await reviewerIds() });
      } catch (err) {
        console.error('portfolio automation (rights) failed:', err.message);
      }
      // talent (Phase 4): unsigned releases, rights ending, birthdays, follow-ups, active / past
      if (settings.switches.reminders) {
        try {
          result.talent = await runTalentDaily({ today, reviewers: await reviewerIds() });
        } catch (err) {
          console.error('portfolio automation (talent) failed:', err.message);
        }
      }
    }
  }
  return result;
};

/** No settings record yet: make it with today claimed. → true for the one server that made it. */
const firstDay = async (today) => {
  try {
    await PortfolioAutomation.create({ key: 'main', lastReminderDay: today });
    return true;
  } catch (e) {
    if (e?.code === 11000) return false;
    throw e;
  }
};

let timer = null;
let running = false;
export const startPortfolioAutomation = () => {
  if (process.env.PORTFOLIO_AUTOMATION === 'off' || timer) return;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runPortfolioAutomation();
    } catch (err) {
      console.error('portfolio automation failed:', err.message);
    } finally {
      running = false;
    }
  };
  timer = setInterval(tick, 10 * 60 * 1000);
  timer.unref?.();
  setTimeout(tick, 60 * 1000).unref?.();
};
