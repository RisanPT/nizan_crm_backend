// The cameramen a food bill can name (rules: utils/cameramen.js): active Marketing team members whose role this month is a
// videographer / photographer / cameraman. Read by the add-expense form (GET /api/expenses/cameramen) and by the save.
import { MarketingTeamMember, MarketingMemberRole } from '../models/MarketingEod.js';
import { isCameraRole } from '../utils/cameramen.js';
import { todayIst } from '../utils/istDate.js';
import MarketingShoot from '../models/MarketingShoot.js';

const idOf = (v) => (v && typeof v === 'object' && v._id ? String(v._id) : v ? String(v) : '');

/** → [{ memberId, employeeId|null, name, shortName, role }] by name */
export const listCameramen = async () => {
  const month = todayIst().slice(0, 7);
  const [members, roleRows] = await Promise.all([
    MarketingTeamMember.find({ isActive: true }).select('name shortName employeeId').lean(),
    MarketingMemberRole.find({ fromMonth: { $lte: month } }).sort({ fromMonth: -1 }).populate('roleId').lean(),
  ]);
  const current = new Map();
  for (const r of roleRows) if (!current.has(idOf(r.memberId))) current.set(idOf(r.memberId), r.roleId?.name ?? '');
  return members
    .filter((m) => isCameraRole(current.get(idOf(m._id))))
    .map((m) => ({
      memberId: idOf(m._id),
      employeeId: m.employeeId ? idOf(m.employeeId) : null,
      name: m.name,
      shortName: m.shortName ?? '',
      role: current.get(idOf(m._id)) ?? '',
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
};

/**
 * Of the cameramen [memberIds], those the crew of a Marketing shoot on [day] (IST 'YYYY-MM-DD', not cancelled) lists — the proof that
 * he was out shooting that day. → Set of member ids.
 */
export const cameramenOnShoot = async (memberIds, day) => {
  const ids = [...new Set((memberIds ?? []).map(idOf).filter(Boolean))];
  if (!ids.length || !/^\d{4}-\d{2}-\d{2}$/.test(String(day ?? ''))) return new Set();
  const shoots = await MarketingShoot.find({ shootDate: day, status: { $ne: 'cancelled' }, 'crew.memberId': { $in: ids } }).select('crew.memberId').lean();
  const on = new Set();
  for (const s of shoots) for (const c of s.crew ?? []) if (c?.memberId && ids.includes(idOf(c.memberId))) on.add(idOf(c.memberId));
  return on;
};

/** [list] (a bill's cameramen) with `onShoot` set for the bill's [day]. */
export const markOnShoot = async (list, day) => {
  const on = await cameramenOnShoot((list ?? []).map((c) => c.memberId), day);
  return (list ?? []).map((c) => ({ memberId: c.memberId, employeeId: c.employeeId ?? null, name: c.name ?? '', onShoot: on.has(idOf(c.memberId)) }));
};
