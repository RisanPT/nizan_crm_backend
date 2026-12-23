import HrMetricSnapshot from '../models/HrMetricSnapshot.js';
import User from '../models/User.js';
import { computeMetrics } from './hrMetrics.js';
import { loadMetricData } from './hrMetricData.js';
import { lastCompletePeriod, periodBefore, missedTwice, slimMetric, dueKinds } from '../utils/hrMetricPeriods.js';
import { notify, getUserIdsByRoles, ADMIN_ROLES, NOTIFICATION_TYPES } from '../utils/notify.js';
import { hrUserIds } from './hrPeople.js';

// SAVED HR METRICS (guide §5). A snapshot is the company-wide set of metrics for one COMPLETE week or month, kept so the numbers
// of that period never change afterwards. When a metric missed its target in this snapshot and in the one before, HR and the
// admins are told. Only writes to its own collection (HrMetricSnapshot) and to notifications.

const idOf = (v) => (v == null ? '' : String(v._id ?? v));

const recipients = async () => {
  const [dept, byRole, admins] = await Promise.all([
    hrUserIds(),
    User.find({ role: 'hr', active: { $ne: false } }).select('_id').lean(),
    getUserIdsByRoles(ADMIN_ROLES),
  ]);
  return [...new Set([...dept.map(idOf), ...byRole.map((u) => idOf(u._id)), ...admins.map(idOf)])].filter(Boolean);
};

const fmtValue = (v, unit) => (v == null ? '—' : unit === '%' ? `${v}%` : `${v} ${unit}`);

/**
 * Takes the snapshot of the last complete period of `kind`. → { snapshot, created }.
 * Scheduled runs (replace = false) leave an existing snapshot alone; a manual one (replace = true) recalculates it
 * (new records are counted) but never tells anyone twice.
 */
export const takeSnapshot = async (kind, { now = new Date(), replace = false, takenBy = 'Scheduled' } = {}) => {
  const period = lastCompletePeriod(kind, now);
  const existing = await HrMetricSnapshot.findOne({ kind, periodKey: period.key });
  if (existing && !replace) return { snapshot: existing, created: false };

  const data = await loadMetricData({});
  const metrics = computeMetrics(data, { from: period.from, to: period.to }, period.to).map(slimMetric);
  const before = periodBefore(period);
  const previous = await HrMetricSnapshot.findOne({ kind, periodKey: before.key }).lean();
  const flags = missedTwice({ metrics }, previous);

  const doc = {
    kind, periodKey: period.key, label: period.label, from: new Date(period.from), to: new Date(period.to),
    metrics, flags, takenBy,
  };
  let snapshot;
  let created = false;
  if (existing) {
    existing.set(doc);
    snapshot = await existing.save();
  } else {
    try {
      snapshot = await HrMetricSnapshot.create(doc);
      created = true;
    } catch (e) {
      if (e?.code !== 11000) throw e; // another server saved it first
      return { snapshot: await HrMetricSnapshot.findOne({ kind, periodKey: period.key }), created: false };
    }
  }

  if (created && flags.length) {
    try {
      const to = await recipients();
      if (to.length) {
        await notify({
          recipients: to,
          type: NOTIFICATION_TYPES.HR_METRIC_FLAG,
          title: `${flags.length} HR metric${flags.length > 1 ? 's' : ''} off target two ${kind}s in a row`,
          body: flags.map((f) => `${f.label}: ${fmtValue(f.value, f.unit)} (was ${fmtValue(f.previousValue, f.unit)})`).join(' · ').slice(0, 300),
          link: '/hr/analytics',
        });
      }
    } catch (e) {
      console.error('hr metric flag notify failed:', e.message);
    }
  }
  return { snapshot, created };
};

/// Saved snapshots of `kind`, newest first.
export const listSnapshots = (kind, limit = 12) =>
  HrMetricSnapshot.find({ kind }).sort({ from: -1 }).limit(Math.min(Math.max(Number(limit) || 12, 1), 60)).lean();

/// Runs whatever is due (see dueKinds). → [{ kind, periodKey }] of the snapshots newly saved.
export const runDueSnapshots = async (now = new Date()) => {
  const made = [];
  for (const kind of dueKinds(now)) {
    const { snapshot, created } = await takeSnapshot(kind, { now });
    if (created) made.push({ kind, periodKey: snapshot.periodKey });
  }
  return made;
};

/// Starts the check (every 30 minutes). OFF unless HR_METRICS_SNAPSHOTS=on, so deploying it writes nothing by itself;
/// HR can always save one from the app. Returns the interval handle.
export const startHrMetricsScheduler = () => {
  if (String(process.env.HR_METRICS_SNAPSHOTS || '').toLowerCase() !== 'on') return null;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runDueSnapshots();
    } catch (e) {
      console.error('hr metrics scheduler:', e.message);
    } finally {
      running = false;
    }
  };
  tick();
  const handle = setInterval(tick, 30 * 60 * 1000);
  handle.unref?.();
  return handle;
};
