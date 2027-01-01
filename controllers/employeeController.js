import { escapeRegex } from '../utils/escapeRegex.js';
import Employee from '../models/Employee.js';
import User from '../models/User.js';
import Department from '../models/Department.js';
import Designation from '../models/Designation.js';
import SalaryIncrement from '../models/SalaryIncrement.js';
import mongoose from 'mongoose';
import { flatGeoMatch, isFullGeoAccess } from '../utils/geoScope.js';
import { syncTimeboxInBackground, performTimeboxEmployeeSync } from './timeboxController.js';
import TimeboxIgnoredEmployee from '../models/TimeboxIgnoredEmployee.js';
import { redactEmployee, isSelfServiceOnly, SELF_SERVICE_ROLES } from '../utils/hrAccess.js';
import { workHistoryOf } from '../services/employeeHistory.js';
import { getHrScope } from '../utils/hrDeptScope.js';
import { logChange, snapshot } from '../utils/audit.js';
import { parseInstagramHandle } from '../utils/instagramHandle.js';
import { creditQuietly, captionFilter, fillUnsetParts } from '../services/postCredit.js';
import { authorizeUserChange } from '../utils/userAccess.js';
import { cleanSkills } from '../utils/workParts.js';
import { releaseOwnPhoto } from '../services/profilePhotos.js';

// Employee fields tracked in the HR change log (pay, bank, IDs, job facts).
const EMPLOYEE_AUDIT_FIELDS = [
  'baseSalary', 'allowances', 'deductions', 'hra', 'hraDay', 'salaryType', 'overtimeRate',
  'bankName', 'accountNumber', 'ifscCode', 'upiId', 'panNumber',
  'statutoryApplicability.uan', 'statutoryApplicability.epf', 'statutoryApplicability.esi',
  'currentGrade', 'department', 'departmentId', 'status', 'employmentStatus',
  'role', 'designationId', 'reportingManagerId', 'dateOfJoining',
];

const normalizeWorks = (works, fallbackSpecialization = '') => {
  if (Array.isArray(works)) {
    return [
      ...new Set(
        works
          .map((item) => String(item ?? '').trim())
          .filter(Boolean)
      ),
    ];
  }

  const normalizedFallback = String(fallbackSpecialization ?? '').trim();
  return normalizedFallback ? [normalizedFallback] : [];
};

const normalizeEmail = (email) => {
  const normalizedEmail = String(email ?? '').trim().toLowerCase();
  return normalizedEmail;
};

const normalizeRegionId = (regionId) => {
  const normalizedRegionId = String(regionId ?? '').trim();
  if (!normalizedRegionId) {
    return null;
  }

  return mongoose.Types.ObjectId.isValid(normalizedRegionId)
    ? normalizedRegionId
    : null;
};

const handleEmployeeSaveError = (error, res) => {
  if (error?.code === 11000) {
    return res.status(400).json({
      message:
        'A staff member with the same unique details already exists. Please use a different email or phone.',
    });
  }

  return res.status(500).json({ message: error.message });
};

/// Walks up the reporting line from `managerId`. Returns an error message when
/// `employeeId` would report to themselves or end up in a loop, else null.
/// `findManagerOf(id)` resolves to that employee's reportingManagerId (or null).
export const reportingLoopError = async (employeeId, managerId, findManagerOf) => {
  if (!managerId) return null;
  if (String(managerId) === String(employeeId)) return 'An employee cannot report to themselves';
  let cursor = await findManagerOf(managerId);
  let hops = 0;
  while (cursor && hops < 200) {
    if (String(cursor) === String(employeeId)) return 'That reporting line would create a loop';
    cursor = await findManagerOf(cursor);
    hops += 1;
  }
  return null;
};

const findManagerOf = async (id) => {
  const e = await Employee.findById(id).select('reportingManagerId');
  return e?.reportingManagerId || null;
};

/// Why an employee record may not be deleted (null = safe to delete).
/// Why [name] may not be deleted, or null. Only a record entered by mistake may go: a STAFF login (sales, CRM… — [staffLoginRole]),
/// work history ([history]: 'bookings', 'attendance'…), staff reporting to them or a department to head all keep it. A self-service
/// login alone (the HRMS invite gives every employee one) does not: it is removed with the record (2026-11-26).
export const deleteBlockedMessage = ({ name, staffLoginRole = '', history = [], reportCount, headOf }) => {
  const reasons = [];
  if (staffLoginRole) reasons.push(`has a CRM login (${staffLoginRole})`);
  if (history.length) reasons.push(`has work history (${history.join(', ')})`);
  if (reportCount > 0) reasons.push(`is the reporting manager of ${reportCount} staff`);
  if (headOf && headOf.length) reasons.push(`is head of ${headOf.join(', ')}`);
  if (!reasons.length) return null;
  // 2026-12-02: the old text said "use Offboarding instead", but neither Inactive nor
  // Offboarding removed the link, so delete stayed blocked for good. Leavers can now be
  // deleted (their links are cleaned up first) — this message is for ACTIVE staff only.
  return `${name || 'This employee'} ${reasons.join(' and ')}. Mark them Inactive or complete Offboarding first, then delete.`;
};

/// Has this employee left (Inactive, or Offboarding completed)? Only leavers
/// can be deleted when they still have a login / reports / a department.
export const hasLeft = (employee) =>
  String(employee?.status || '').toLowerCase() === 'inactive' ||
  String(employee?.employmentStatus || '').toLowerCase() === 'exited';

/// 409 message when a Timebox id is already linked to another employee, else null.
const timeboxTakenMessage = async (tbId, selfId = null) => {
  if (tbId == null || Number.isNaN(tbId)) return null;
  const filter = { timeboxEmployeeId: tbId };
  if (selfId) filter._id = { $ne: selfId };
  const existing = await Employee.findOne(filter).select('name employeeCode');
  if (!existing) return null;
  return `Timebox ID #${tbId} is already linked to ${existing.name} (${existing.employeeCode || existing._id})`;
};

/// Department master id for a department name (case-insensitive), or null.
const departmentIdForName = async (name) => {
  const term = String(name ?? '').trim();
  if (!term) return null;
  const dept = await Department.findOne({ name: new RegExp(`^${escapeRegex(term)}$`, 'i') }).select('_id');
  return dept ? dept._id : null;
};

// @desc    Get all employees
// @route   GET /api/employees
// @access  Public (for now)
export const getEmployees = async (req, res) => {
  try {
    // Who may see pay fields on which rows (dept heads: own department only).
    const scope = await getHrScope(req, ['staff.employees']);
    const page = Number.parseInt(req.query.page, 10);
    const limit = Number.parseInt(req.query.limit, 10);

    const query = {};
    const andConditions = [];

    if (req.query.category && req.query.category !== 'all') {
      if (req.query.category === 'admin' || req.query.category === 'administrative') {
        andConditions.push({
          category: { $in: ['admin', 'administrative', 'it', 'marketing', 'sales', 'finance', 'accounts', 'crm', 'hr'] },
          artistRole: { $nin: ['driver', 'artist', 'assistant'] },
        });
      } else if (req.query.category === 'operations' || req.query.category === 'creative') {
        andConditions.push({
          $or: [
            { category: { $in: ['operations', 'creative'] } },
            { artistRole: { $in: ['driver', 'artist', 'assistant'] } },
            { category: { $exists: false } },
            { category: null },
          ],
        });
      } else {
        andConditions.push({ category: req.query.category });
      }
    }

    if (req.query.department && req.query.department !== 'All' && req.query.department !== 'all') {
      const deptTerm = String(req.query.department).trim();
      if (/^it$/i.test(deptTerm) || /technology/i.test(deptTerm)) {
        andConditions.push({
          $or: [
            { department: /^it$/i },
            { department: /technology/i },
            { category: 'it' }
          ]
        });
      } else {
        andConditions.push({ department: new RegExp(`^${escapeRegex(deptTerm)}$`, 'i') });
      }
    }

    if (req.query.artistRole && req.query.artistRole !== 'All' && req.query.artistRole !== 'all') {
      andConditions.push({ artistRole: req.query.artistRole });
    }

    if (req.query.employmentStatus && req.query.employmentStatus !== 'All' && req.query.employmentStatus !== 'all') {
      andConditions.push({ employmentStatus: req.query.employmentStatus });
    }

    if (req.query.currentGrade && req.query.currentGrade !== 'All' && req.query.currentGrade !== 'all') {
      andConditions.push({ currentGrade: req.query.currentGrade.toUpperCase() });
    }

    if (req.query.timeboxStatus && req.query.timeboxStatus !== 'All' && req.query.timeboxStatus !== 'all') {
      if (req.query.timeboxStatus === 'linked') {
        andConditions.push({ timeboxEmployeeId: { $ne: null } });
      } else if (req.query.timeboxStatus === 'unlinked') {
        andConditions.push({ timeboxEmployeeId: null });
      }
    }

    if (req.query.search) {
      const searchRegex = new RegExp(escapeRegex(String(req.query.search).trim()), 'i');
      const orList = [
        { employeeCode: searchRegex },
        { name: searchRegex },
        { email: searchRegex },
        { phone: searchRegex },
        { specialization: searchRegex },
        { role: searchRegex },
        { department: searchRegex },
        { timeboxName: searchRegex },
      ];
      const parsedNum = Number(req.query.search);
      if (!Number.isNaN(parsedNum)) {
        orList.push({ timeboxEmployeeId: parsedNum });
      }
      andConditions.push({ $or: orList });
    }

    // Territory scoping. A full-access user (admin/manager) may filter by any
    // geo via query params. A scoped user is LOCKED to their own territory and
    // cannot widen it — their query params are ignored and their own geo wins.
    if (isFullGeoAccess(req.user)) {
      if (req.query.zoneId) andConditions.push({ zoneId: req.query.zoneId });
      if (req.query.stateId) andConditions.push({ stateId: req.query.stateId });
      if (req.query.regionId) andConditions.push({ regionId: req.query.regionId });
      if (req.query.districtId) andConditions.push({ districtId: req.query.districtId });
      if (req.query.pincodeId) andConditions.push({ pincodeId: req.query.pincodeId });
    } else {
      const geo = flatGeoMatch(req.user);
      if (Object.keys(geo).length) andConditions.push(geo);
    }

    // moved to the Associates list: no longer staff (the record stays only for its old payouts)
    andConditions.push({ movedToAssociate: null });

    if (andConditions.length > 0) {
      query.$and = andConditions;
    }

    if (Number.isFinite(page) || Number.isFinite(limit)) {
      const currentPage = Math.max(1, page || 1);
      const currentLimit = Math.min(100, Math.max(1, limit || 20));
      const skip = (currentPage - 1) * currentLimit;

      const [items, totalItems] = await Promise.all([
        Employee.find(query)
          .populate('regionId', 'name status')
          .populate('zoneId', 'name status')
          .populate('stateId', 'name status')
          .populate('districtId', 'name status')
          .populate('pincodeId', 'code status')
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(currentLimit),
        Employee.countDocuments(query),
      ]);

      return res.json({
        items: items.map((e) => redactEmployee(e, req.user, scope)),
        page: currentPage,
        limit: currentLimit,
        totalItems,
        totalPages: Math.max(1, Math.ceil(totalItems / currentLimit)),
      });
    }

    const employees = await Employee.find(query)
      .populate('regionId', 'name status')
      .populate('zoneId', 'name status')
      .populate('stateId', 'name status')
      .populate('districtId', 'name status')
      .populate('pincodeId', 'code status')
      .sort({ createdAt: -1 });
    res.json(employees.map((e) => redactEmployee(e, req.user, scope)));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Get single employee
// @route   GET /api/employees/:id
// @access  Public (for now)
export const getEmployee = async (req, res) => {
  try {
    const employee = await Employee.findById(req.params.id)
      .populate('regionId', 'name status')
      .populate('zoneId', 'name status')
      .populate('stateId', 'name status')
      .populate('districtId', 'name status')
      .populate('pincodeId', 'code status');
    if (!employee) {
      return res.status(404).json({ message: 'Employee not found' });
    }
    res.json(redactEmployee(employee, req.user, await getHrScope(req, ['staff.employees'])));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Create an employee
// @route   POST /api/employees
// @access  Public (for now)
export const createEmployee = async (req, res) => {
  const {
    name,
    email,
    type,
    artistRole,
    specialization,
    works,
    phone,
    status,
    regionId,
    zoneId,
    stateId,
    districtId,
    pincodeId,
    category,
    department,
    profileImage,
    salaryType,
    baseSalary,
    allowances,
    deductions,
    hra,
    hraDay,
    bankName,
    accountNumber,
    ifscCode,
    upiId,
    panNumber,
    employeeCode,
    dateOfBirth,
    dateOfJoining,
    probationEndDate,
    employmentStatus,
    emergencyContact,
    currentGrade,
    overtimeRate,
    statutoryApplicability,
  } = req.body;

  try {
    const normalizedEmail = normalizeEmail(email);
    const normalizedRegionId = normalizeRegionId(regionId);
    const normalizedZoneId = normalizeRegionId(zoneId);
    const normalizedStateId = normalizeRegionId(stateId);
    const normalizedDistrictId = normalizeRegionId(districtId);
    const normalizedPincodeId = normalizeRegionId(pincodeId);

    if (normalizedEmail) {
      const employeeExists = await Employee.findOne({ email: normalizedEmail });
      if (employeeExists) {
        return res.status(400).json({ message: 'Employee already exists' });
      }
    }

    const newTimeboxId = req.body.timeboxEmployeeId != null && req.body.timeboxEmployeeId !== ''
      ? Number(req.body.timeboxEmployeeId)
      : null;
    const tbTaken = await timeboxTakenMessage(newTimeboxId);
    if (tbTaken) return res.status(409).json({ message: tbTaken });

    const normalizedWorks = normalizeWorks(works, specialization);
    const normalizedSpecialization =
      normalizedWorks[0] ?? String(specialization ?? '').trim();

    const effectiveRole = req.body.role || normalizedSpecialization || 'Staff';
    const effectiveCategory = category ?? (['artist', 'assistant', 'driver'].includes(artistRole) ? 'operations' : 'administrative');
    const effectiveDepartment = department ?? (effectiveCategory === 'operations' ? 'Operations' : 'General');

    const employeeData = {
      name,
      email: normalizedEmail,
      type: type ?? 'in-house',
      artistRole: artistRole ?? (effectiveCategory === 'operations' ? 'artist' : 'staff'),
      specialization: normalizedSpecialization || effectiveRole,
      works: normalizedWorks,
      phone: phone ?? '',
      status: status ?? 'active',
      regionId: normalizedRegionId,
      zoneId: normalizedZoneId,
      stateId: normalizedStateId,
      districtId: normalizedDistrictId,
      pincodeId: normalizedPincodeId,
      role: effectiveRole,
      department: effectiveDepartment,
      category: effectiveCategory,
      profileImage: profileImage ?? '',
      salaryType: salaryType ?? (effectiveCategory === 'operations' ? 'per_booking' : 'fixed_monthly'),
      baseSalary: Number(baseSalary) || 0,
      allowances: Number(allowances) || 0,
      deductions: Number(deductions) || 0,
      hra: Number(hra) || 0,
      hraDay: Number(hraDay) || 0,
      bankName: bankName ?? '',
      accountNumber: accountNumber ?? '',
      ifscCode: ifscCode ?? '',
      upiId: upiId ?? '',
      panNumber: panNumber ?? '',
      departmentId: req.body.departmentId || (await departmentIdForName(effectiveDepartment)),
      reportingManagerId: req.body.reportingManagerId || null,
      designationId: req.body.designationId || null,
      employmentStatus: employmentStatus || 'probation',
      currentGrade: (currentGrade || 'B').toUpperCase(),
      overtimeRate: Number(overtimeRate) || 0,
      statutoryApplicability: statutoryApplicability || { epf: false, esi: false, uan: '', esiNumber: '' },
      timeboxEmployeeId: newTimeboxId,
      timeboxName: req.body.timeboxName ? String(req.body.timeboxName).trim() : '',
    };

    // what she does on a work: makeup / hair / draping (utils/workParts.js — her portfolio is credited by part)
    if (req.body.skills !== undefined) {
      const sk = cleanSkills(req.body.skills);
      if (!sk.ok) return res.status(400).json({ message: sk.message });
      employeeData.skills = sk.value;
    }
    if (employeeCode) employeeData.employeeCode = employeeCode.trim().toUpperCase();
    if (dateOfBirth) employeeData.dateOfBirth = new Date(dateOfBirth);
    if (dateOfJoining) employeeData.dateOfJoining = new Date(dateOfJoining);
    if (probationEndDate) employeeData.probationEndDate = new Date(probationEndDate);
    if (emergencyContact) employeeData.emergencyContact = emergencyContact;

    if (req.body.isAssociate === true) {
      // an associate is an outside artist paid per work — never on payroll
      if (type && type !== 'outsource') {
        return res.status(400).json({ message: 'An associate is an outside artist: set the type to Outsource.' });
      }
      employeeData.isAssociate = true;
      employeeData.type = 'outsource';
      employeeData.salaryType = 'per_booking';
    }
    const employee = await Employee.create(employeeData);
    await logChange({
      req, entity: 'Employee', entityId: employee._id, employeeId: employee._id,
      action: 'create', before: null, after: employee, fields: EMPLOYEE_AUDIT_FIELDS,
    });

    const populatedEmployee = await Employee.findById(employee._id)
      .populate('regionId', 'name status')
      .populate('zoneId', 'name status')
      .populate('stateId', 'name status')
      .populate('districtId', 'name status')
      .populate('pincodeId', 'code status');

    // Trigger async Timebox sync so any matching Timebox profile is bound immediately (never waited on, never fails this request)
    syncTimeboxInBackground('employee creation');

    res.status(201).json(populatedEmployee);
  } catch (error) {
    return handleEmployeeSaveError(error, res);
  }
};

export const updateEmployee = async (req, res) => {
  const {
    name,
    email,
    type,
    artistRole,
    specialization,
    works,
    phone,
    status,
    regionId,
    zoneId,
    stateId,
    districtId,
    pincodeId,
    role,
    category,
    department,
    profileImage,
    salaryType,
    baseSalary,
    allowances,
    deductions,
    hra,
    hraDay,
    bankName,
    accountNumber,
    ifscCode,
    upiId,
    panNumber,
  } = req.body;

  try {
    const employee = await Employee.findById(req.params.id);
    if (!employee) {
      return res.status(404).json({ message: 'Employee not found' });
    }
    // Change-history "before" copy, taken before any field is changed.
    const auditBefore = snapshot(employee, EMPLOYEE_AUDIT_FIELDS);
    const statusBefore = employee.status;

    const normalizedEmail = normalizeEmail(email);
    const normalizedRegionId = normalizeRegionId(regionId);
    const normalizedZoneId = normalizeRegionId(zoneId);
    const normalizedStateId = normalizeRegionId(stateId);
    const normalizedDistrictId = normalizeRegionId(districtId);
    const normalizedPincodeId = normalizeRegionId(pincodeId);

    if (normalizedEmail && normalizedEmail != employee.email) {
      const employeeExists = await Employee.findOne({ email: normalizedEmail });
      if (employeeExists) {
        return res.status(400).json({ message: 'Employee already exists' });
      }
    }

    // A Timebox id may belong to one employee only (same rule as linkTimeboxAccount).
    if (req.body.timeboxEmployeeId != null && req.body.timeboxEmployeeId !== '') {
      const tbTaken = await timeboxTakenMessage(Number(req.body.timeboxEmployeeId), employee._id);
      if (tbTaken) return res.status(409).json({ message: tbTaken });
    }

    // Reporting line: '' / null clears it; a new manager must not create a loop.
    if (req.body.reportingManagerId !== undefined) {
      const mgrId = req.body.reportingManagerId || null;
      if (mgrId && String(mgrId) !== String(employee.reportingManagerId || '')) {
        const loop = await reportingLoopError(employee._id, mgrId, findManagerOf);
        if (loop) return res.status(400).json({ message: loop });
      }
    }

    const normalizedWorks =
      works != null
        ? normalizeWorks(works, specialization)
        : employee.works ?? normalizeWorks([], employee.specialization);
    const normalizedSpecialization =
      specialization != null
        ? String(specialization ?? '').trim()
        : employee.specialization;
    const effectiveSpecialization =
      normalizedSpecialization || normalizedWorks[0] || '';

    const wantsAssociate = req.body.isAssociate === undefined ? employee.isAssociate === true : req.body.isAssociate === true;
    if (wantsAssociate && (type ?? employee.type) !== 'outsource') {
      return res.status(400).json({ message: 'An associate is an outside artist: set the type to Outsource.' });
    }
    employee.isAssociate = wantsAssociate;
    if (wantsAssociate) employee.salaryType = 'per_booking';
    employee.name = name ?? employee.name;
    employee.email =
      email != null ? normalizedEmail : employee.email;
    employee.type = type ?? employee.type;
    employee.artistRole = artistRole ?? employee.artistRole;
    employee.specialization = effectiveSpecialization;
    employee.works = normalizedWorks;
    if (req.body.skills !== undefined) {
      const sk = cleanSkills(req.body.skills);
      if (!sk.ok) return res.status(400).json({ message: sk.message });
      employee.skills = sk.value;
    }
    employee.phone = phone ?? employee.phone;
    employee.status = status ?? employee.status;
    employee.regionId = regionId != null ? normalizedRegionId : employee.regionId;
    employee.zoneId = zoneId != null ? normalizedZoneId : employee.zoneId;
    employee.stateId = stateId != null ? normalizedStateId : employee.stateId;
    employee.districtId = districtId != null ? normalizedDistrictId : employee.districtId;
    employee.pincodeId = pincodeId != null ? normalizedPincodeId : employee.pincodeId;
    // Preserve the existing role when an update omits it — previously it fell
    // through to `effectiveSpecialization` (always a string), so editing only a
    // phone/status silently overwrote (or wiped) the employee's role.
    employee.role = role ?? employee.role ?? effectiveSpecialization;
    const previousDepartment = String(employee.department ?? '').trim();
    employee.department = department ?? employee.department ?? 'Operations';
    // The department name changed but no id came with it: follow the name so
    // the org chart, member counts and dept-head scoping see the move.
    if (
      req.body.departmentId === undefined &&
      department != null &&
      String(department).trim().toLowerCase() !== previousDepartment.toLowerCase()
    ) {
      employee.departmentId = await departmentIdForName(department);
    }
    employee.category = category ?? employee.category ?? 'operations';
    const oldPhoto = employee.profileImage || '';
    employee.profileImage = profileImage ?? employee.profileImage;
    const oldInstagram = employee.instagram || '';
    if (req.body.instagram !== undefined) {
      const ig = parseInstagramHandle(req.body.instagram);
      if (!ig.ok) return res.status(400).json({ message: ig.message, field: 'instagram' });
      if (ig.handle && (await Employee.exists({ instagram: ig.handle, _id: { $ne: employee._id } }))) {
        return res.status(409).json({ message: `@${ig.handle} is already on another person's profile.`, field: 'instagram' });
      }
      employee.instagram = ig.handle;
    }
    if (salaryType !== undefined) employee.salaryType = salaryType;
    if (baseSalary !== undefined) employee.baseSalary = Number(baseSalary) || 0;
    if (allowances !== undefined) employee.allowances = Number(allowances) || 0;
    if (deductions !== undefined) employee.deductions = Number(deductions) || 0;
    if (hra !== undefined) employee.hra = Number(hra) || 0;
    if (hraDay !== undefined) employee.hraDay = Number(hraDay) || 0;
    if (bankName !== undefined) employee.bankName = bankName;
    if (accountNumber !== undefined) employee.accountNumber = accountNumber;
    if (ifscCode !== undefined) employee.ifscCode = ifscCode;
    if (upiId !== undefined) employee.upiId = upiId;
    if (panNumber !== undefined) employee.panNumber = panNumber;
    if (req.body.departmentId !== undefined) employee.departmentId = req.body.departmentId || null;
    if (req.body.reportingManagerId !== undefined) {
      employee.reportingManagerId = req.body.reportingManagerId || null;
    }
    if (req.body.designationId !== undefined) employee.designationId = req.body.designationId || null;
    if (req.body.employeeCode !== undefined && req.body.employeeCode.trim()) {
      employee.employeeCode = req.body.employeeCode.trim().toUpperCase();
    }
    if (req.body.dateOfBirth !== undefined) {
      employee.dateOfBirth = req.body.dateOfBirth ? new Date(req.body.dateOfBirth) : null;
    }
    if (req.body.dateOfJoining !== undefined) {
      employee.dateOfJoining = req.body.dateOfJoining ? new Date(req.body.dateOfJoining) : null;
    }
    if (req.body.probationEndDate !== undefined) {
      employee.probationEndDate = req.body.probationEndDate ? new Date(req.body.probationEndDate) : null;
    }
    if (req.body.employmentStatus !== undefined) {
      employee.employmentStatus = req.body.employmentStatus;
    }
    if (req.body.emergencyContact !== undefined) {
      employee.emergencyContact = {
        name: req.body.emergencyContact?.name || '',
        relation: req.body.emergencyContact?.relation || '',
        phone: req.body.emergencyContact?.phone || '',
      };
    }
    if (req.body.currentGrade !== undefined) {
      employee.currentGrade = String(req.body.currentGrade).toUpperCase();
    }
    if (req.body.overtimeRate !== undefined) {
      employee.overtimeRate = Number(req.body.overtimeRate) || 0;
    }
    if (req.body.statutoryApplicability !== undefined) {
      employee.statutoryApplicability = {
        epf: Boolean(req.body.statutoryApplicability?.epf),
        esi: Boolean(req.body.statutoryApplicability?.esi),
        uan: req.body.statutoryApplicability?.uan || '',
        esiNumber: req.body.statutoryApplicability?.esiNumber || '',
      };
    }
    if (req.body.timeboxEmployeeId !== undefined) {
      employee.timeboxEmployeeId = req.body.timeboxEmployeeId != null && req.body.timeboxEmployeeId !== ''
        ? Number(req.body.timeboxEmployeeId)
        : null;
    }
    if (req.body.timeboxName !== undefined) {
      employee.timeboxName = req.body.timeboxName ? String(req.body.timeboxName).trim() : '';
    }

    await employee.save();
    // her credits with no part yet take her one skill (never fails the save)
    if (req.body.skills !== undefined) await fillUnsetParts(employee._id, employee.skills).catch((err) => console.warn('[employees] parts not filled:', err?.message ?? err));
    await logChange({
      req, entity: 'Employee', entityId: employee._id, employeeId: employee._id,
      action: 'update', before: auditBefore, after: employee, fields: EMPLOYEE_AUDIT_FIELDS,
    });
    // HR changed or took off a photo an artist had set herself: hers is let go (its file is removed by the stories clean-up)
    await releaseOwnPhoto(employee._id, oldPhoto, employee.profileImage || '').catch((err) => console.warn('[employees] photo not let go:', err?.message ?? err));
    // a new Instagram handle: the posts that tag it (or tagged the old one) are credited again (the artists' portfolio)
    if ((employee.instagram || '') !== oldInstagram) await creditQuietly('an Instagram handle change', captionFilter([oldInstagram, employee.instagram]));

    // A driver set Inactive must not be able to sign in: the login follows the profile's
    // status (before this, "Inactive" only changed the profile and the login kept working).
    // A login that has also reached its end date stays closed when set back to Active.
    // Since 2026-11-26 this applies to EVERY employee, not only drivers: setting
    // someone Inactive used to leave their login working. The admin account is
    // never switched off from here, so the business can't be locked out.
    // Only when the status really changes, so saving a profile doesn't switch
    // back on a login HR turned off for another reason.
    if (status !== undefined && employee.status !== statusBefore) {
      await User.updateMany(
        { employeeId: employee._id, role: { $ne: 'admin' } },
        { $set: { active: employee.status === 'active' } },
      );
    }

    const populatedEmployee = await Employee.findById(employee._id)
      .populate('regionId', 'name status')
      .populate('zoneId', 'name status')
      .populate('stateId', 'name status')
      .populate('districtId', 'name status')
      .populate('pincodeId', 'code status');

    res.json(populatedEmployee);
  } catch (error) {
    return handleEmployeeSaveError(error, res);
  }
};

export const linkTimeboxAccount = async (req, res) => {
  try {
    const { timeboxEmployeeId, timeboxName } = req.body;
    const employee = await Employee.findById(req.params.id);
    if (!employee) {
      return res.status(404).json({ message: 'Employee not found' });
    }

    const tbId = timeboxEmployeeId != null && timeboxEmployeeId !== ''
      ? Number(timeboxEmployeeId)
      : null;

    if (tbId != null) {
      // Check if another employee already has this timebox ID
      const existing = await Employee.findOne({ timeboxEmployeeId: tbId, _id: { $ne: employee._id } });
      if (existing) {
        return res.status(400).json({
          message: `Timebox ID #${tbId} is already linked to ${existing.name} (${existing.employeeCode || existing._id})`
        });
      }
    }

    employee.timeboxEmployeeId = tbId;
    employee.timeboxName = timeboxName ? String(timeboxName).trim() : (tbId ? employee.name : '');
    await employee.save();

    const populatedEmployee = await Employee.findById(employee._id)
      .populate('regionId', 'name status')
      .populate('zoneId', 'name status')
      .populate('stateId', 'name status')
      .populate('districtId', 'name status')
      .populate('pincodeId', 'code status');

    res.json(populatedEmployee);
  } catch (error) {
    return handleEmployeeSaveError(error, res);
  }
};

export const deleteEmployee = async (req, res) => {
  try {
    const employee = await Employee.findById(req.params.id);
    if (!employee) {
      return res.status(404).json({ message: 'Employee not found' });
    }

    // Never leave a working login or dangling references behind.
    //  - ACTIVE staff with a CRM staff login, work history, direct reports or a department
    //    to head can't be deleted. A record entered by mistake (no history, no reports,
    //    no headed depts) may go — along with its self-service login, if any.
    //  - LEAVERS (Inactive / offboarded) can be deleted: their switched-off non-admin login
    //    is removed (following Settings → Users rules), their direct reports move up to their
    //    own manager, and departments they headed get no head.
    // `?preview=true` describes what would happen, changing nothing.
    const preview = String(req.query?.preview || '') === 'true';
    const [logins, reports, headedDepts, history] = await Promise.all([
      User.find({ employeeId: employee._id }).select('name email role active').lean(),
      Employee.find({ reportingManagerId: employee._id }).select('name').lean(),
      Department.find({ head: employee._id }).select('name').lean(),
      workHistoryOf(employee._id),
    ]);
    const headOf = (headedDepts || []).map((d) => d.name);
    const staffLogin = (logins || []).find(
      (u) => !SELF_SERVICE_ROLES.includes(String(u.role || '').trim().toLowerCase())
    );

    let refusal = null;
    if (!hasLeft(employee)) {
      refusal = deleteBlockedMessage({
        name: employee.name,
        staffLoginRole: staffLogin ? String(staffLogin.role || 'staff') : '',
        history,
        reportCount: reports.length,
        headOf,
      });
    } else if (logins.some((u) => String(u.role || '').toLowerCase() === 'admin')) {
      // The admin login is never removed from here (the business must not be locked out).
      refusal = `${employee.name || 'This employee'} is linked to an administrator login, so the record can't be deleted.`;
    } else if (logins.some((u) => u.active !== false)) {
      refusal = `${employee.name || 'This employee'} still has a CRM login that is switched on. Turn it off in Settings → Users first, then delete.`;
    } else {
      // Removing a login follows the same rules as deleting it in Settings → Users.
      for (const u of logins) {
        const verdict = authorizeUserChange(req.user, u);
        if (!verdict.ok) {
          refusal = `${verdict.message} (${employee.name || 'this employee'}'s CRM login)`;
          break;
        }
      }
    }

    const manager = reports.length && employee.reportingManagerId
      ? await Employee.findById(employee.reportingManagerId).select('name').lean()
      : null;
    if (preview) {
      return res.json({
        canDelete: !refusal,
        message: refusal,
        loginsRemoved: logins.map((u) => u.email || u.name || 'login'),
        reportsMoved: reports.length,
        newManager: manager?.name || null,
        departmentsCleared: headOf,
      });
    }
    if (refusal) return res.status(409).json({ message: refusal });

    if (reports.length) {
      await Employee.updateMany(
        { reportingManagerId: employee._id },
        { $set: { reportingManagerId: manager ? manager._id : null } },
      );
    }
    if (headOf.length) await Department.updateMany({ head: employee._id }, { $set: { head: null } });
    if (logins.length) {
      await User.deleteMany({ _id: { $in: logins.map((u) => u._id) }, role: { $ne: 'admin' } });
      for (const u of logins) {
        await logChange({
          req,
          entity: 'User',
          entityId: u._id,
          employeeId: employee._id,
          action: 'login deleted',
          before: { name: u.name, email: u.email, role: u.role },
          note: hasLeft(employee)
            ? `Removed when leaver ${employee.name || 'employee'} was deleted.`
            : `Removed with ${employee.name || 'the'} employee record (entered by mistake).`,
          always: true,
        });
      }
    }

    // A Timebox-linked person HR deletes must not be re-imported by the sync.
    if (employee.timeboxEmployeeId != null) {
      await TimeboxIgnoredEmployee.updateOne(
        { timeboxEmployeeId: Number(employee.timeboxEmployeeId) },
        { $set: { name: employee.name || '', email: employee.email || '', deletedBy: req.user?._id || null } },
        { upsert: true }
      );
    }
    await employee.deleteOne();
    const loginsRemoved = (logins || []).length;
    res.json({ message: loginsRemoved ? 'Employee and their self-service login removed' : 'Employee removed', loginsRemoved });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc   Flat org directory for the hierarchy view — just the fields the client
//         needs to assemble the reporting tree (manager → reports) and group by
//         department. Kept separate from getEmployees so it stays light.
// @route  GET /api/employees/org-tree
// @access Private
export const getOrgTree = async (req, res) => {
  try {
    const [employees, activeDepts] = await Promise.all([
      Employee.find({ movedToAssociate: null })
        .select('name email phone status department departmentId reportingManagerId designationId role designation profileImage')
        .populate('departmentId', 'name')
        .populate('designationId', 'name level')
        .sort({ name: 1 })
        .lean(),
      Department.find({ active: true, head: { $ne: null } })
        .select('name head')
        .lean(),
    ]);

    const headMap = new Map();
    for (const d of activeDepts) {
      if (d.head) headMap.set(String(d.head), d.name);
    }

    const directReportsCountMap = new Map();
    for (const e of employees) {
      if (e.reportingManagerId) {
        const mgrId = String(e.reportingManagerId);
        directReportsCountMap.set(mgrId, (directReportsCountMap.get(mgrId) || 0) + 1);
      }
    }

    const hideContacts = isSelfServiceOnly(req.user);
    const ownId = String(req.user?.employeeId || '');
    const nodes = employees.map((e) => {
      const fallbackRole = e.designation || e.role || '';
      const fallbackLevel = (() => {
        const r = fallbackRole.toLowerCase();
        if (r.includes('ceo') || r.includes('director') || r.includes('founder') || r.includes('deputy manager') || r.includes('c t o') || r.includes('cto')) return 5;
        if (r.includes('lead') || r.includes('head') || r.includes('manager')) return 4;
        if (r.includes('senior') || r.includes('dop') || r.includes('coordinator') || r.includes('fullstack') || r.includes('ai developer')) return 3;
        return 2;
      })();

      const reportsCount = directReportsCountMap.get(String(e._id)) || 0;
      const isDeptHead = headMap.has(String(e._id));

      return {
        id: String(e._id),
        name: e.name || '',
        // Plain staff logins see colleagues' names and positions, not contacts.
        email: hideContacts && String(e._id) !== ownId ? '' : e.email || '',
        phone: hideContacts && String(e._id) !== ownId ? '' : e.phone || '',
        status: e.status || 'active',
        department: e.departmentId?.name || e.department || '',
        departmentId: e.departmentId?._id ? String(e.departmentId._id) : null,
        designation: e.designationId?.name || fallbackRole,
        designationId: e.designationId?._id ? String(e.designationId._id) : null,
        designationLevel: e.designationId?.level ?? fallbackLevel,
        reportingManagerId: e.reportingManagerId ? String(e.reportingManagerId) : null,
        profileImage: e.profileImage || '',
        isDepartmentHead: isDeptHead,
        headOfDepartment: headMap.get(String(e._id)) || null,
        isTeamHead: isDeptHead || reportsCount > 0,
        directReportsCount: reportsCount,
      };
    });
    res.json(nodes);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc   Set an employee's reporting manager (and optionally designation),
//         building the org hierarchy. Guards against reporting loops.
// @route  PUT /api/employees/:id/reporting   { reportingManagerId, designationId }
// @access Private
export const setReportingDetails = async (req, res) => {
  try {
    const employee = await Employee.findById(req.params.id);
    if (!employee) {
      return res.status(404).json({ message: 'Employee not found' });
    }

    if (req.body.reportingManagerId !== undefined) {
      const mgrId = req.body.reportingManagerId || null;
      // Walk up from the proposed manager; reaching this employee means a loop.
      const loop = await reportingLoopError(employee._id, mgrId, findManagerOf);
      if (loop) return res.status(400).json({ message: loop });
      employee.reportingManagerId = mgrId;
    }

    if (req.body.designationId !== undefined) {
      employee.designationId = req.body.designationId || null;
    }

    await employee.save();
    res.json({
      id: String(employee._id),
      reportingManagerId: employee.reportingManagerId ? String(employee.reportingManagerId) : null,
      designationId: employee.designationId ? String(employee.designationId) : null,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Get employee salary increments
// @route   GET /api/employees/:id/increments
// @access  Private
export const getEmployeeIncrements = async (req, res) => {
  try {
    const increments = await SalaryIncrement.find({ employeeId: req.params.id })
      .populate('appliedBy', 'name')
      .sort({ createdAt: -1 });
    res.json(increments);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Add employee salary increment
// @route   POST /api/employees/:id/increments
// @access  Private
export const addEmployeeIncrement = async (req, res) => {
  const { newSalary, reason, effectiveDate } = req.body;
  try {
    // Validate before writing anything so a bad value can't leave an
    // increment record without the matching salary change.
    if (newSalary == null || newSalary === '' || !Number.isFinite(Number(newSalary)) || Number(newSalary) < 0) {
      return res.status(400).json({ message: 'Please enter a valid new salary.' });
    }
    const employee = await Employee.findById(req.params.id);
    if (!employee) {
      return res.status(404).json({ message: 'Employee not found' });
    }

    const previousSalary = employee.baseSalary;

    const increment = await SalaryIncrement.create({
      employeeId: employee._id,
      previousSalary,
      newSalary,
      reason,
      effectiveDate: effectiveDate || Date.now(),
      appliedBy: req.user?._id || null,
    });

    employee.baseSalary = newSalary;
    await employee.save();
    await logChange({
      req, entity: 'Employee', entityId: employee._id, employeeId: employee._id,
      action: 'increment', before: { baseSalary: previousSalary }, after: employee,
      fields: ['baseSalary'], always: true, note: reason ? `Increment: ${reason}` : 'Increment',
    });

    res.status(201).json(increment);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};
