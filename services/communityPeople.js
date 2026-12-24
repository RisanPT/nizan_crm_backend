// Reads the logins, staff records and departments that decide Community
// membership (the rules themselves are in utils/communityAccess.js).
import User from '../models/User.js';
import Employee from '../models/Employee.js';
import Department from '../models/Department.js';
import { headedTeamIds, primaryTeamId, teamIdsOf } from '../utils/communityAccess.js';

const idStr = (v) => (v == null ? '' : String(v._id ?? v));

export const loadDepartments = () => Department.find({}).select('name head active').lean();

const personOf = (user, employee, departments) => {
  const teamId = primaryTeamId(user, employee, departments);
  return {
    user,
    teamId,
    teamName: departments.find((d) => idStr(d) === teamId)?.name || '',
    teamIds: teamIdsOf(user, employee, departments),
    headed: headedTeamIds(user, employee, departments),
  };
};

/// The signed-in person, with their teams.
export const loadMe = async (user) => {
  const [departments, employee] = await Promise.all([
    loadDepartments(),
    user.employeeId ? Employee.findById(user.employeeId).select('department departmentId').lean() : null,
  ]);
  return { ...personOf(user, employee, departments), departments };
};

/// Every active login, with their teams.
export const loadPeople = async (departments) => {
  const users = await User.find({ active: true })
    .select('name role departmentId employeeId isDepartmentHead accessExpiresAt')
    .lean();
  const empIds = users.map((u) => u.employeeId).filter(Boolean);
  const emps = empIds.length ? await Employee.find({ _id: { $in: empIds } }).select('department departmentId').lean() : [];
  const byId = new Map(emps.map((e) => [idStr(e), e]));
  return users.map((u) => personOf(u, byId.get(idStr(u.employeeId)), departments));
};
