// The AI agents' settings — the database side (the rules: utils/agentSettings.js).
//  • loadAgentSettings: the stored values over the defaults, so nothing is ever missing.
//  • saveAgentSettings: checks the whole patch first (one bad value refuses all of it), needs a written reason, stores the new values and
//    one history row per setting that really changed. Two admins saving at the same moment: the later save wins, and both are in the history.
//  • setStopped: the admin stop and resume (the stop switch), through the same path so it is logged the same way.
import AgentSettings from '../models/AgentSettings.js';
import AgentSettingsChange from '../models/AgentSettingsChange.js';
import User from '../models/User.js';
import { callingHoursProblems } from '../utils/agentCallsMarketingConfig.js';
import { FUNCTIONS, MARKETS, REASON_MIN, applyChanges, cleanReason, diffChanges, mergeSettings, paymentReadiness, validatePatch } from '../utils/agentSettings.js';

/** The staff a duty may be given to: every active user, name and role (the duty is an assignment, not a login role). */
export const listAssignableUsers = async () => {
  const rows = await User.find({ active: { $ne: false } }).select('name role').sort({ name: 1 }).lean();
  return { items: rows.map((u) => ({ id: String(u._id), name: u.name ?? '', role: u.role ?? '' })) };
};

/** An id in a duty list must be an active user: one that is not is refused (the whole patch with it). */
const unknownDutyUsers = async (changes) => {
  const ids = [...new Set(Object.entries(changes).filter(([k]) => k.startsWith('alertDuties.')).flatMap(([, v]) => v))];
  if (!ids.length) return [];
  const found = await User.find({ _id: { $in: ids }, active: { $ne: false } }).select('_id').lean();
  const ok = new Set(found.map((u) => String(u._id)));
  return ids.filter((id) => !ok.has(String(id)));
};

/** The payment-alert readiness block of GET /api/agent-settings (step 6 must not start the payment tests until `ready`). */
export const readinessOf = (settings) => ({ paymentTests: paymentReadiness(settings) });

export const loadAgentSettings = async () => {
  const row = await AgentSettings.findOne({ key: 'main' }).lean();
  return { settings: mergeSettings(row?.values), updatedByName: row?.updatedByName ?? '', updatedAt: row?.updatedAt ?? null };
};

export const saveAgentSettings = async (patch, user, reason) => {
  const check = validatePatch(patch);
  if (!check.ok) return { ok: false, status: 400, errors: check.errors };
  const unknown = await unknownDutyUsers(check.changes);
  if (unknown.length) return { ok: false, status: 400, errors: [`Not an active staff user: ${unknown.join(', ')}.`] };
  const why = cleanReason(reason);
  if (why.length < REASON_MIN) return { ok: false, status: 400, errors: ['Write the reason for the change.'] };

  const { settings: current } = await loadAgentSettings();
  const diff = diffChanges(current, check.changes);
  if (!diff.length) return { ok: true, changed: 0, settings: current, changes: [] };

  const next = applyChanges(current, check.changes);
  const hours = callingHoursProblems(next, MARKETS); // calls step: each market's calling hours must start before they end
  if (hours.length) return { ok: false, status: 400, errors: hours };
  await AgentSettings.findOneAndUpdate(
    { key: 'main' },
    { $set: { values: next, updatedByName: user?.name ?? '' } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
  await AgentSettingsChange.insertMany(diff.map((d) => ({ ...d, reason: why, by: user?._id ?? null, byName: user?.name ?? '' })));
  return { ok: true, changed: diff.length, settings: next, changes: diff };
};

/** functions: 'all' or a list of 'marketing' / 'sales'. */
export const setStopped = (functions, stopped, user, reason) => {
  const list = functions === 'all' || functions == null ? FUNCTIONS : [].concat(functions);
  return saveAgentSettings({ stopped: Object.fromEntries(list.map((f) => [f, stopped])) }, user, reason);
};

export const listAgentSettingsChanges = (limit = 100) =>
  AgentSettingsChange.find().sort({ at: -1 }).limit(Math.min(Math.max(Number(limit) || 100, 1), 500)).lean();
