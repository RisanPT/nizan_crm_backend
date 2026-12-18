// Who HR has in the Marketing department → who is on the Marketing team (2026-12-17). The Marketing screens (Team Dashboard,
// attendance from Timebox, timesheet, EOD, tasks) read their own team list, filled by hand — people HR (or the Timebox import) put in
// Marketing never showed. Pure: services/marketingTeamSync.js reads and writes; tests/marketingTeamSync.test.js.
//
// Rules:
//  - each active person of HR's Marketing department is on the team: matched to a member by HR record, then by login, then by the
//    exact name (only when one member has it); a member found gets the missing HR record / login filled in (never changed);
//  - one with no member: added (source 'hr'), from the day they joined;
//  - a member added this way whose person has left the department (exited, inactive, moved): taken off (kept, with the day it ended);
//    members added by hand are never taken off or changed by this.

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const norm = (s) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** The tab label for [name]: the first name, or more of it when another member already has that one. */
export const shortNameFor = (name, taken) => {
  const words = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  for (let n = 1; n <= words.length; n += 1) {
    const s = words.slice(0, n).join(' ');
    if (!taken.has(s.toLowerCase())) return s;
  }
  return words.join(' ') || 'Member';
};

/**
 * [staff]: HR's Marketing people — { id, name, active, joinedAt, leftAt, userId } (userId: their login, '' when none; leftAt: HR's last
 *   working day of one who left, else null).
 * [members]: the team list — { id, name, shortName, userId, employeeId, source, isActive }.
 * → { create: [{ employeeId, userId, name, shortName, activeFrom }], link: [{ memberId, set }], retire: [{ memberId, at }], revive: [memberId] }
 *   (retire.at: their last day on the team — HR's last working day, else [now])
 */
export const planTeamSync = ({ staff = [], members = [], now = new Date() }) => {
  const plan = { create: [], link: [], retire: [], revive: [] };
  const used = new Set(); // members matched to someone
  const usersTaken = new Set(members.map((m) => idOf(m.userId)).filter(Boolean));
  const shortTaken = new Set(members.filter((m) => m.isActive !== false).map((m) => norm(m.shortName)).filter(Boolean));
  const byName = new Map();
  for (const m of members) if (!idOf(m.employeeId)) byName.set(norm(m.name), [...(byName.get(norm(m.name)) ?? []), m]);
  const activeIds = new Set(staff.filter((p) => p.active).map((p) => idOf(p.id)));

  for (const p of staff.filter((x) => x.active)) {
    const pid = idOf(p.id);
    const uid = idOf(p.userId);
    const free = (m) => !used.has(idOf(m.id));
    const sameName = (byName.get(norm(p.name)) ?? []).filter(free);
    const m =
      members.find((x) => free(x) && idOf(x.employeeId) === pid) ??
      (uid ? members.find((x) => free(x) && idOf(x.userId) === uid) : null) ??
      (sameName.length === 1 ? sameName[0] : null);
    if (m) {
      used.add(idOf(m.id));
      const set = {};
      if (!idOf(m.employeeId)) set.employeeId = pid;
      if (!idOf(m.userId) && uid && !usersTaken.has(uid)) {
        set.userId = uid;
        usersTaken.add(uid);
      }
      if (Object.keys(set).length) plan.link.push({ memberId: idOf(m.id), set });
      if (m.source === 'hr' && m.isActive === false) plan.revive.push(idOf(m.id));
      continue;
    }
    // a member of that exact name is there already (HR has two records of her — the Timebox import makes one): not twice
    if (members.some((x) => x.isActive !== false && norm(x.name) === norm(p.name)) || plan.create.some((c) => norm(c.name) === norm(p.name))) continue;
    const shortName = shortNameFor(p.name, shortTaken);
    shortTaken.add(norm(shortName));
    const userId = uid && !usersTaken.has(uid) ? uid : '';
    if (userId) usersTaken.add(userId);
    plan.create.push({ employeeId: pid, userId, name: String(p.name ?? '').trim() || 'Member', shortName, activeFrom: p.joinedAt ?? now });
  }
  const leftAt = new Map(staff.filter((p) => !p.active && p.leftAt).map((p) => [idOf(p.id), p.leftAt]));
  for (const m of members) {
    if (m.source === 'hr' && m.isActive !== false && !activeIds.has(idOf(m.employeeId))) plan.retire.push({ memberId: idOf(m.id), at: leftAt.get(idOf(m.employeeId)) ?? now });
  }
  return plan;
};
