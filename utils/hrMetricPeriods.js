// Periods and escalation for the saved HR metric snapshots (guide §5: weekly snapshot, monthly report, and a metric that
// misses target two periods in a row is flagged). Pure — tests/hrMetrics.test.js.

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const endOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);

// ISO week number (Monday-based) of a local date.
const isoWeek = (d) => {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return { year: t.getUTCFullYear(), week: Math.ceil(((t - yearStart) / 86400000 + 1) / 7) };
};

/// The period of `kind` ('week' | 'month') that contains `date`: { kind, key, label, from, to } (ms).
export const periodContaining = (kind, date) => {
  const d = new Date(date);
  if (kind === 'week') {
    const dow = (d.getDay() + 6) % 7; // Monday = 0
    const start = new Date(d.getFullYear(), d.getMonth(), d.getDate() - dow);
    const end = endOfDay(new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6));
    const w = isoWeek(start);
    return { kind, key: `${w.year}-W${pad(w.week)}`, label: `Week ${w.week}, ${w.year} (${ymd(start)} to ${ymd(end)})`, from: start.getTime(), to: end.getTime() };
  }
  const start = new Date(d.getFullYear(), d.getMonth(), 1);
  const end = endOfDay(new Date(d.getFullYear(), d.getMonth() + 1, 0));
  const label = start.toLocaleString('en-GB', { month: 'long', year: 'numeric' });
  return { kind, key: `${start.getFullYear()}-${pad(start.getMonth() + 1)}`, label, from: start.getTime(), to: end.getTime() };
};

/// The last COMPLETE period of `kind` before `now`.
export const lastCompletePeriod = (kind, now = new Date()) => {
  const cur = periodContaining(kind, now);
  return periodContaining(kind, new Date(cur.from - 1));
};

/// The period right before `period`.
export const periodBefore = (period) => periodContaining(period.kind, new Date(period.from - 1));

/// Metrics that missed target in BOTH this snapshot and the one for the period right before it (`previous`, may be null).
/// A metric with no data in either period is never flagged. → [{ key, label, unit, value, previousValue, target, better }]
export const missedTwice = (current, previous) => {
  if (!current?.metrics?.length || !previous?.metrics?.length) return [];
  const before = new Map(previous.metrics.map((m) => [m.key, m]));
  return current.metrics
    .filter((m) => m.status === 'missed' && before.get(m.key)?.status === 'missed')
    .map((m) => ({
      key: m.key, label: m.label, unit: m.unit, value: m.value,
      previousValue: before.get(m.key).value, target: m.target, better: m.better,
    }));
};

/// What is kept of a metric in a snapshot (the records behind it are not).
export const slimMetric = (m) => ({
  key: m.key, label: m.label, unit: m.unit, value: m.value, target: m.target, better: m.better,
  status: m.status, sample: m.sample, note: m.note,
});

/// Which snapshots are due at `now`: from 07:00 each day, the last COMPLETE week and the last COMPLETE month. A snapshot is
/// kept once per period (unique key), so the repeat checks do nothing; a server that was off catches up on just the last period.
export const dueKinds = (now = new Date()) => (now.getHours() >= 7 ? ['week', 'month'] : []);
