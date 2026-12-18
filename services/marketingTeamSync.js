// Puts HR's Marketing department on the Marketing team list (utils/marketingTeamSync.js has the rules). Runs when the Marketing
// screens are opened (attachMarketingAccess), at most every 5 minutes — no timer. Never throws.
import mongoose from 'mongoose';
import Department from '../models/Department.js';
import Employee from '../models/Employee.js';
import User from '../models/User.js';
import { MarketingTeamMember } from '../models/MarketingEod.js';
import { planTeamSync } from '../utils/marketingTeamSync.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const EVERY_MS = 5 * 60 * 1000;

/** HR's Marketing people: by the Marketing department, or a department name with "marketing" in it (the Timebox import). */
const marketingStaff = async () => {
  const dept = await Department.findOne({ key: 'marketing' }).select('_id').lean();
  const emps = await Employee.find({ $or: [...(dept ? [{ departmentId: dept._id }] : []), { department: /marketing/i }] })
    .select('name status employmentStatus dateOfJoining exitDate createdAt')
    .limit(500)
    .lean();
  if (!emps.length) return [];
  // their own login (not a temporary one), when they have one
  const logins = await User.find({ employeeId: { $in: emps.map((e) => e._id) }, active: { $ne: false }, accessExpiresAt: null }).select('employeeId').lean();
  const loginOf = new Map(logins.map((u) => [idOf(u.employeeId), idOf(u)]));
  return emps.map((e) => ({
    id: idOf(e),
    name: e.name ?? '',
    active: e.status !== 'inactive' && e.employmentStatus !== 'exited',
    joinedAt: e.dateOfJoining ?? e.createdAt ?? null,
    leftAt: e.exitDate ?? null,
    userId: loginOf.get(idOf(e)) ?? '',
  }));
};

/** One run → { added, linked, removed, back }. */
export const syncMarketingTeamFromHr = async (now = new Date()) => {
  const staff = await marketingStaff();
  const members = (await MarketingTeamMember.find().select('name shortName userId employeeId source isActive').lean()).map((m) => ({ ...m, id: idOf(m) }));
  const plan = planTeamSync({ staff, members, now });
  const oid = (x) => new mongoose.Types.ObjectId(String(x));
  for (const c of plan.create) {
    await MarketingTeamMember.create({
      name: c.name,
      shortName: c.shortName,
      userId: c.userId ? oid(c.userId) : null,
      employeeId: oid(c.employeeId),
      activeFrom: c.activeFrom,
      sortOrder: 100,
      isActive: true,
      source: 'hr',
    });
  }
  for (const l of plan.link) {
    const set = Object.fromEntries(Object.entries(l.set).map(([k, v]) => [k, oid(v)]));
    // only fills what is empty: a link set meanwhile by hand stays
    await MarketingTeamMember.updateOne({ _id: l.memberId, ...Object.fromEntries(Object.keys(set).map((k) => [k, null])) }, { $set: set });
  }
  for (const r of plan.retire) await MarketingTeamMember.updateOne({ _id: r.memberId, source: 'hr', isActive: true }, { $set: { isActive: false, activeTo: r.at } });
  if (plan.revive.length) await MarketingTeamMember.updateMany({ _id: { $in: plan.revive }, source: 'hr' }, { $set: { isActive: true, activeTo: null } });
  return { added: plan.create.length, linked: plan.link.length, removed: plan.retire.length, back: plan.revive.length };
};

let lastRun = 0;
let running = null;
/** The run, when the last one is 5+ minutes old (a call meanwhile waits for the one going). Never throws. */
export const syncMarketingTeamSoon = async () => {
  // MARKETING_TEAM_FROM_HR=off: the team list stays as it is set by hand
  if (String(process.env.MARKETING_TEAM_FROM_HR || '').toLowerCase() === 'off') return null;
  if (running) return running;
  if (Date.now() - lastRun < EVERY_MS) return null;
  lastRun = Date.now();
  running = syncMarketingTeamFromHr()
    .then((r) => {
      if (r.added || r.removed || r.back) console.log('[Marketing] Team list from HR:', JSON.stringify(r));
      return r;
    })
    .catch((e) => {
      console.error('[Marketing] Team list from HR failed:', e?.message || e);
      return null;
    })
    .finally(() => {
      running = null;
    });
  return running;
};

/** Tests: the next call runs at once. */
export const _resetMarketingTeamSync = () => {
  lastRun = 0;
};
