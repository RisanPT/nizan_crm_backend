// Moves a shoot on its own from what has happened (services/marketingShootSync.js progressFromFacts): the shoot day, raw footage in
// Dropbox (or the work's footage), every storyboard frame shot, edits started and approved, outputs posted. Called after an edit moves,
// after raw footage is picked up, after a post is linked, and by the automation's tick (the date). Never throws.
import MarketingShoot from '../models/MarketingShoot.js';
import MarketingActivity from '../models/MarketingActivity.js';
import MarketingAsset from '../models/MarketingAsset.js';
import ContentItem from '../models/ContentItem.js';
import ShootEdit from '../models/ShootEdit.js';
import WorkFootage from '../models/WorkFootage.js';
import { mayProduce } from '../utils/shootCost.js';
import { outputKeyOf, isDelivered } from '../utils/marketingPortfolioStats.js';
import { shootFromLogs, progressFromFacts } from './marketingShootSync.js';
import { loadPortfolioSettings } from './portfolioSettings.js';
import { noticeRateShoot } from './talent.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const todayIst = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const maxDate = (list) => (list.length ? new Date(Math.max(...list.map((d) => new Date(d).getTime()))) : null);
const minDate = (list) => (list.length ? new Date(Math.min(...list.map((d) => new Date(d).getTime()))) : null);

/** Is the final output [asset] out — posted (a published post made from it) or marked "Not posting"? */
export const isPostedAsset = (asset, postedAssetIds) => postedAssetIds.has(idOf(asset)) || ['posted', 'skipped'].includes(asset.post?.state);

/** What has happened on [shoot] → the facts progressFromFacts reads. */
export const factsOf = async (shoot, settings) => {
  const [edits, assets, footage] = await Promise.all([
    ShootEdit.find({ shootId: shoot._id, status: { $ne: 'cancelled' } }).select('status statusAt startedAt approvedAt versions').lean(),
    MarketingAsset.find({ shootId: shoot._id }).select('kind tags stage isFinal approvedAt post createdAt').lean(),
    shoot.bookingId ? WorkFootage.find({ bookingId: shoot.bookingId, day: shoot.shootDate }).select('links').lean() : [],
  ]);
  const outputs = assets.filter((a) => outputKeyOf(a) && isDelivered(a));
  const posts = outputs.length ? await ContentItem.find({ assetId: { $in: outputs.map((a) => a._id) }, status: 'published' }).select('assetId publishedDate updatedAt').lean() : [];
  const postedIds = new Set(posts.map((p) => idOf(p.assetId)));
  const posted = outputs.filter((a) => isPostedAsset(a, postedIds));
  const frames = shoot.storyboard ?? [];
  const footageAt = footage.flatMap((f) => (f.links ?? []).map((l) => l.addedAt ?? l.at).filter(Boolean));
  const approved = edits.filter((e) => e.status === 'approved');
  // raw footage pasted as an asset (Dropbox off) counts from the shoot day on (audit CP-10)
  const istDayOf = (d) => new Date(new Date(d).getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
  const rawAssetsAt = assets.filter((a) => a.stage === 'raw' && a.createdAt && shoot.shootDate && istDayOf(a.createdAt) >= shoot.shootDate).map((a) => a.createdAt);
  const rawAt = shoot.dropbox?.rawAt ?? minDate([...footageAt, ...rawAssetsAt]);
  const lastPostedAt = maxDate([...posts.map((p) => p.updatedAt), ...posted.map((a) => a.post?.at).filter(Boolean)].filter(Boolean));
  const framesShotAt = frames.length && frames.every((f) => f.shotAt) ? maxDate(frames.map((f) => f.shotAt)) : null;
  return {
    today: todayIst(),
    // the cost as it stands — never the status it is already at (audit CP-6: logged work had moved it into production unapproved)
    costOk: mayProduce(shoot),
    rawAt,
    framesShotAt,
    editsTotal: edits.length,
    editsStarted: edits.filter((e) => e.status !== 'to_edit' || (e.versions ?? []).length > 0).length,
    editsApproved: approved.length,
    lastApprovedAt: maxDate(approved.map((e) => e.approvedAt).filter(Boolean)),
    outputsTotal: outputs.length,
    outputsPosted: posted.length,
    lastPostedAt,
    // the latest thing that happened (an edit moved, raw arrived, frames shot, a post) — after a manager's hand-set status, only
    // something newer lets the automation move it again (audit CP-7)
    lastEventAt: maxDate([...edits.map((e) => e.statusAt).filter(Boolean), rawAt, framesShotAt, lastPostedAt].filter(Boolean)),
    autoStatus: settings.switches.autoStatus,
    autoComplete: settings.switches.autoComplete,
  };
};

/** Brings one shoot up to date with what has happened → the shoot (saved when something changed) or null. */
export const syncShootProgress = async (shootId) => {
  try {
    const shoot = await MarketingShoot.findById(idOf(shootId)).lean();
    if (!shoot) return null;
    if (['cancelled', 'completed'].includes(shoot.status)) return shoot;
    const settings = await loadPortfolioSettings();
    const logs = await MarketingActivity.find({ shootId: shoot._id, shootStage: { $ne: null } }).select('shootStage status loggedAt createdAt').lean();
    const facts = await factsOf(shoot, settings);
    const before = shootFromLogs(shoot, logs);
    facts.postDone = !!before.milestones.find((m) => m.key === 'post_production')?.doneAt;
    const next = progressFromFacts(shoot, facts);
    const merged = shootFromLogs({ ...shoot, autoDone: next.autoDone, status: next.status }, logs);
    const sameAuto = ['production', 'post_production', 'distribution'].every((k) => String(shoot.autoDone?.[k] ?? '') === String(next.autoDone[k] ?? ''));
    const sameMilestones = JSON.stringify(merged.milestones.map((m) => [m.key, m.doneAt ? new Date(m.doneAt).toISOString() : null])) === JSON.stringify((shoot.milestones ?? []).map((m) => [m.key, m.doneAt ? new Date(m.doneAt).toISOString() : null]));
    if (sameAuto && sameMilestones && next.status === shoot.status) return shoot;
    const set = { autoDone: next.autoDone, milestones: merged.milestones, status: merged.status };
    const update = { $set: set };
    if (next.events.length) update.$push = { autoLog: { $each: next.events.map((text) => ({ at: new Date(), text })), $slice: -30 } };
    // saved only if nobody changed its status meanwhile (a manager's hand wins)
    const saved = await MarketingShoot.findOneAndUpdate({ _id: shoot._id, status: shoot.status }, update, { new: true }).lean();
    // completed by itself → its planner rates its models and vendors (Phase 5)
    if (saved?.status === 'completed') await noticeRateShoot(saved);
    return saved;
  } catch (err) {
    console.error('syncShootProgress failed:', err.message);
    return null;
  }
};
