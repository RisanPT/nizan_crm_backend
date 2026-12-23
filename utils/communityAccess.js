// WHO IS IN A COMMUNITY GROUP, who runs it, and who may make one. Pure — no
// database — so the rules are tested without one (tests/communityRules.test.js).
//
// A person's TEAM is their department, looked up in this order:
//   1. the department on their login (Settings → Users)
//   2. the department on their staff record (HR), by link, then by name
// plus any department they are the head of.
// It is worked out on every request, so someone moved to another department
// loses the old team's group (and its messages) at once.
//
// Privacy: only a group's members can see that it exists. Admin and HR logins
// are NOT an exception (same rule as N Mail).

import { requesterKind } from './userAccess.js';
import { isLeadership } from './leadership.js';
import { loginExpired } from './driverLogin.js';

const idStr = (v) => (v == null ? '' : String(v._id ?? v));
const lc = (v) => String(v ?? '').trim().toLowerCase();
const has = (list, id) => (list || []).some((v) => idStr(v) === id);

export const EDIT_WINDOW_MS = 15 * 60_000; // as in WhatsApp
export const DELETE_WINDOW_MS = 48 * 3_600_000;

/// The department shown as the person's team ('' = none set).
export const primaryTeamId = (user, employee, departments) => {
  const known = (id) => id && departments.some((d) => idStr(d) === id);
  const own = idStr(user?.departmentId);
  if (known(own)) return own;
  const hr = idStr(employee?.departmentId);
  if (known(hr)) return hr;
  const name = lc(employee?.department);
  return name ? idStr(departments.find((d) => lc(d.name) === name)) : '';
};

/// The departments whose head this person is.
export const headedTeamIds = (user, employee, departments) => {
  const out = new Set();
  const emp = idStr(user?.employeeId);
  if (emp) for (const d of departments) if (idStr(d.head) === emp) out.add(idStr(d));
  if (user?.isDepartmentHead === true) {
    const t = primaryTeamId(user, employee, departments);
    if (t) out.add(t);
  }
  return [...out];
};

/// Every team whose group this person is in automatically. A temporary login
/// (an outsourced driver) joins none: it can only be added by hand.
export const teamIdsOf = (user, employee, departments) => {
  if (user?.accessExpiresAt) return [];
  const own = primaryTeamId(user, employee, departments);
  return [...new Set([own, ...headedTeamIds(user, employee, departments)].filter(Boolean))];
};

/// Admin, HR and team heads make groups. The CEO / Executive Director logins are
/// view-only in the CRM: they can be members and write, but not run groups.
export const canCreateGroups = (user, headed = []) => {
  if (isLeadership(user)) return false;
  const k = requesterKind(user);
  return k.full || k.hr || k.head || headed.length > 0 ||
    user?.artistHead === true || ['artist_head', 'finance_head'].includes(lc(user?.role));
};

/// The teams this person may make a team group for: admin / HR any, a head their own.
export const teamsForNewGroup = (user, headed, own, departments) => {
  if (!canCreateGroups(user, headed)) return [];
  const k = requesterKind(user);
  const active = departments.filter((d) => d.active !== false);
  if (k.full || k.hr) return active;
  const mine = new Set([...headed, own].filter(Boolean));
  return active.filter((d) => mine.has(idStr(d)));
};

export const isAutoMember = (group, teamIds) =>
  Boolean(group?.departmentId) && teamIds.includes(idStr(group.departmentId));

export const isMember = (group, userId, teamIds) =>
  group?.active !== false && (has(group?.memberIds, idStr(userId)) || isAutoMember(group, teamIds));

/// [people] = every active login as { user, teamIds, headed, teamName } (services/communityPeople.js).
/// → the group's members, admins first, then by name.
export const groupMembers = (group, people) => {
  const members = people
    .filter((p) => !loginExpired(p.user) && isMember(group, idStr(p.user), p.teamIds))
    .map((p) => ({
      userId: idStr(p.user),
      name: p.user.name || '',
      role: p.user.role || '',
      team: p.teamName || '',
      auto: isAutoMember(group, p.teamIds),
      admin:
        !isLeadership(p.user) &&
        (has(group.adminIds, idStr(p.user)) || (Boolean(group.departmentId) && p.headed.includes(idStr(group.departmentId)))),
      leadership: isLeadership(p.user),
    }));
  // A group is never left without anyone to run it (its admin left the company or
  // the team): its admin / HR members take over, else whoever is left.
  if (members.length && !members.some((m) => m.admin)) {
    const able = members.filter((m) => !m.leadership);
    const office = able.filter((m) => ['admin', 'hr'].includes(lc(m.role)));
    for (const m of office.length ? office : able) m.admin = true;
  }
  return members.sort((a, b) => Number(b.admin) - Number(a.admin) || a.name.localeCompare(b.name));
};

/// Why this message can't be edited (null = it can). Only its writer, for 15 minutes.
export const editRefusal = (msg, userId, now = Date.now()) => {
  if (msg.kind !== 'user' || idStr(msg.senderId) !== idStr(userId)) return { status: 403, message: 'You can only edit your own messages.' };
  if (msg.deletedAt) return { status: 400, message: 'This message was deleted.' };
  if (now - new Date(msg.createdAt).getTime() > EDIT_WINDOW_MS) {
    return { status: 400, message: 'A message can only be edited for 15 minutes after it is sent.' };
  }
  return null;
};

/// Why this message can't be deleted for everyone (null = it can). Its writer for
/// 48 hours; the group's admins any message, any time.
export const deleteRefusal = (msg, userId, isGroupAdmin, now = Date.now()) => {
  if (msg.kind !== 'user') return { status: 400, message: 'This message cannot be deleted.' };
  if (isGroupAdmin) return null;
  if (idStr(msg.senderId) !== idStr(userId)) return { status: 403, message: 'You can only delete your own messages for everyone.' };
  if (now - new Date(msg.createdAt).getTime() > DELETE_WINDOW_MS) {
    return { status: 400, message: 'A message can only be deleted for everyone within 48 hours. You can still delete it for yourself.' };
  }
  return null;
};
