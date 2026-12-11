// FLEET EXPENSES IN THE KM REPORT — the rules (pure; tests/fleetExpenseTotals.test.js).
//
// The Km Report (GET /api/fleet/manager/km-report) shows what the fleet spent in the same dates as the km it drove. One rule for every
// figure: a bill counts when the fleet manager / Accounts APPROVED it (the books post approved bills only — accountingController,
// dashboardController); a bill still waiting is shown apart ("waiting for approval"), and a rejected one never counts.
// The bill's own `date` puts it in the range (the controller matches it).

export const FLEET_EXPENSE_CATEGORIES = [
  { key: 'fuel', label: 'Fuel' },
  { key: 'service', label: 'Service & repairs' },
  { key: 'toll', label: 'Toll' },
  { key: 'parking', label: 'Parking' },
  { key: 'food', label: 'Food' },
  { key: 'outsource_salary', label: 'Outsource driver pay' },
  { key: 'other', label: 'Other' },
];

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r0 = (n) => Math.round(n);
const r1 = (n) => Math.round(n * 10) / 10;
const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const catOf = (c) => (FLEET_EXPENSE_CATEGORIES.some((x) => x.key === c) ? c : 'other');

/**
 * Folds the bills (or groups of bills: `count` > 1) into the report's figures.
 * rows: [{ status, category, vehicleId, driverId, amount, count }] — amount = totalAmount (summed when grouped).
 * totalKm: the km driven in the range (for ₹ per km).
 * → {
 *     totals: { total, count, perKm, byCategory: [{ category, label, amount, count, pct }] (biggest first, only those with bills),
 *               pending: { amount, count } },
 *     byVehicle: Map(vehicleId → { total, fuel, count }),
 *     byDriver: Map(driverId → { total, count }),
 *     unassigned: { amount, count }   // approved bills with neither a vehicle nor a driver
 *   }
 */
export const foldFleetExpenses = (rows = [], { totalKm = 0 } = {}) => {
  const cats = new Map();
  const byVehicle = new Map();
  const byDriver = new Map();
  const pending = { amount: 0, count: 0 };
  const unassigned = { amount: 0, count: 0 };
  let total = 0;
  let count = 0;
  for (const row of rows) {
    const amount = num(row?.amount);
    const n = Math.max(1, num(row?.count) || 1);
    const status = String(row?.status ?? '');
    if (status === 'pending') {
      pending.amount += amount;
      pending.count += n;
      continue;
    }
    if (status !== 'approved') continue;
    total += amount;
    count += n;
    const cat = catOf(row?.category);
    const c = cats.get(cat) ?? { amount: 0, count: 0 };
    c.amount += amount;
    c.count += n;
    cats.set(cat, c);
    const vid = idOf(row?.vehicleId);
    const did = idOf(row?.driverId);
    if (vid) {
      const v = byVehicle.get(vid) ?? { total: 0, fuel: 0, count: 0 };
      v.total += amount;
      v.count += n;
      if (cat === 'fuel') v.fuel += amount;
      byVehicle.set(vid, v);
    }
    if (did) {
      const d = byDriver.get(did) ?? { total: 0, count: 0 };
      d.total += amount;
      d.count += n;
      byDriver.set(did, d);
    }
    if (!vid && !did) {
      unassigned.amount += amount;
      unassigned.count += n;
    }
  }
  for (const v of byVehicle.values()) Object.assign(v, { total: r0(v.total), fuel: r0(v.fuel) });
  for (const d of byDriver.values()) d.total = r0(d.total);
  const byCategory = [...cats.entries()]
    .map(([category, c]) => ({
      category,
      label: FLEET_EXPENSE_CATEGORIES.find((x) => x.key === category).label,
      amount: r0(c.amount),
      count: c.count,
      pct: total > 0 ? r1((c.amount / total) * 100) : 0,
    }))
    .sort((a, b) => b.amount - a.amount || a.label.localeCompare(b.label));
  return {
    totals: {
      total: r0(total),
      count,
      perKm: num(totalKm) > 0 && total > 0 ? r1(total / num(totalKm)) : null,
      byCategory,
      pending: { amount: r0(pending.amount), count: pending.count },
    },
    byVehicle,
    byDriver,
    unassigned: { amount: r0(unassigned.amount), count: unassigned.count },
  };
};
