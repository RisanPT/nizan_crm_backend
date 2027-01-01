import Notification from '../models/Notification.js';
import User from '../models/User.js';
import Role from '../models/Role.js';
import Department from '../models/Department.js';

// Role groups used by the notification matrix. `role` on User holds a Role.key,
// so these are the keys management/admin accounts use. Keep the manager set in
// sync with LOST_REVIEWER_ROLES in leadController.js.
export const ADMIN_ROLES = ['admin'];
export const MANAGER_ROLES = ['manager', 'sales_manager', 'regional_manager'];
export const MANAGER_AND_ADMIN_ROLES = [...MANAGER_ROLES, ...ADMIN_ROLES];

// Canonical event keys (mirrored by the Flutter notification model).
export const NOTIFICATION_TYPES = {
  NEW_LEAD: 'new_lead',
  // A lead that came in on its own (an ad form, the website) has waited too long for its first contact.
  LEAD_WAITING: 'lead_waiting',
  // An artist put a work's footage in Dropbox: Marketing is told it is ready to edit.
  FOOTAGE_UPLOADED: 'footage_uploaded',
  // The bride sent her own photos / videos of the day through the upload link: Marketing is told, with her "OK to post"
  // (controllers/clientMediaController.js)
  CLIENT_MEDIA_RECEIVED: 'client_media_received',
  // The artists' portfolio: the Artist Head reviewed an artist's work / a work day's photos and videos are not in Dropbox yet.
  ARTIST_WORK_REVIEWED: 'artist_work_reviewed',
  ARTIST_CONTENT_DUE: 'artist_content_due',
  // the portfolio: a work rejected (to the artist), sent again (to the heads), accepted (to the artist)
  ARTIST_WORK_REJECTED: 'artist_work_rejected',
  ARTIST_WORK_RESUBMITTED: 'artist_work_resubmitted',
  ARTIST_WORK_ACCEPTED: 'artist_work_accepted',
  // a video an artist sent the Creative Director (edited + raw) / a new version of it (to the CDs); one sent back to its artists to
  // re-edit (locked for them till a new version is approved); approved and in Reels (to the one who sent it) — services/portfolioSubmission.js
  PORTFOLIO_SUBMITTED: 'portfolio_submitted',
  PORTFOLIO_SENT_BACK: 'portfolio_sent_back',
  PORTFOLIO_APPROVED: 'portfolio_approved',
  // Marketing posted an artist's approved video on Instagram (to its artists — services/readyToPost.js)
  PORTFOLIO_POSTED: 'portfolio_posted',
  // a shoot's edit jobs (services/shootEdits.js): an edit given to an editor (or "choose an editor" to the reviewers), a version waiting
  // for review (to the Creative Directors / Marketing Managers), changes asked and approved (to its editor)
  SHOOT_EDIT_ASSIGNED: 'shoot_edit_assigned',
  SHOOT_EDIT_REVIEW: 'shoot_edit_review',
  SHOOT_EDIT_CHANGES: 'shoot_edit_changes',
  SHOOT_EDIT_APPROVED: 'shoot_edit_approved',
  // Portfolio automation's reminders (services/portfolioAutomation.js): shoot tomorrow, cost not approved, no raw footage, not posted
  SHOOT_REMINDER: 'shoot_reminder',
  // an edit due tomorrow / late, and the managers' late-edits digest
  SHOOT_EDIT_DUE: 'shoot_edit_due',
  // a bride's work split into edit jobs (utils/workEdits.js): the editor's job, the head's review, changes asked, approved
  WORK_EDIT_ASSIGNED: 'work_edit_assigned',
  WORK_EDIT_REVIEW: 'work_edit_review',
  WORK_EDIT_CHANGES: 'work_edit_changes',
  WORK_EDIT_APPROVED: 'work_edit_approved',
  // a marketing shoot booked as a work ↔ its shoot plan (services/shootWork.js): a draft plan made from a booked work, a plan moved or
  // cancelled with its work (to Marketing's reviewers); a work cancelled with its plan (to the booking team)
  SHOOT_WORK: 'shoot_work',
  // an artist's story taken down by the Creative Director / admin, and why (to her — controllers/artistStoryController.js)
  STORY_REMOVED: 'story_removed',
  // the smart booking allocation (services/artistAllocation.js): a work given to an artist team / taken off it; an EXTRA slot to OK
  ARTIST_ASSIGNED: 'artist_assigned',
  ARTIST_UNASSIGNED: 'artist_unassigned',
  EXTRA_SLOT_REQUEST: 'extra_slot_request',
  EXTRA_SLOT_DECISION: 'extra_slot_decision',
  // automatic allocation: a new work the ERP could not give on its own (to CRM) / the artist team a salesperson's booking got
  ALLOCATION_NEEDED: 'allocation_needed',
  // Booking intelligence (services/bookingIntel.js): a booked slot freed close to the event; a region's quiet day ahead.
  SLOT_FREED: 'slot_freed',
  QUIET_DAY: 'quiet_day',
  BOOKING_ARTIST_ASSIGNED: 'booking_artist_assigned',
  // Leave cover (services/leaveCover.js): an artist's leave falls on her works — they need another artist / one was covered; an
  // artist reported an emergency leave (HR and the Artist Head hear of it).
  COVER_NEEDED: 'cover_needed',
  COVER_DONE: 'cover_done',
  EMERGENCY_LEAVE: 'emergency_leave',
  // Phase 2: HR settled an emergency leave's pay (to the artist); an artist changed on a work with a driver / vehicle (to fleet).
  LEAVE_PAY_REVIEWED: 'leave_pay_reviewed',
  FLEET_RECHECK: 'fleet_recheck',
  FOLLOWUP_ASSIGNED: 'followup_assigned',
  FOLLOWUP_DUE: 'followup_due',
  FOLLOWUP_MISSED: 'followup_missed',
  FOLLOWUP_COMPLETED: 'followup_completed',
  LOST_REQUESTED: 'lost_requested',
  LOST_RESULT: 'lost_result',
  BOOKING_CREATED: 'booking_created',
  REPORT_UPLOADED: 'report_uploaded',
  REVIEW_SUBMITTED: 'review_submitted',
  // The bride submitted her Booking confirmation form (price mismatch → Sales leaders too).
  BOOKING_FORM_SUBMITTED: 'booking_form_submitted',
  CLIENT_MESSAGE: 'client_message',
  MONTH_END_SUMMARY: 'month_end_summary',
  // The CEO's once-a-day line: what needs their decision and what is stuck with the team.
  CEO_DIGEST: 'ceo_digest',
  // Monthly objectives: a department head is asked to set this month's, and to close out last month's.
  MONTHLY_OBJECTIVES_SET: 'monthly_objectives_set',
  MONTHLY_OBJECTIVES_CLOSE: 'monthly_objectives_close',
  // Every key result of an objective is done: the head may close it as achieved.
  MONTHLY_OBJECTIVE_READY: 'monthly_objective_ready',
  SALES_TARGET_MIDMONTH: 'sales_target_midmonth',
  SALES_TARGET_TEAM_MIDMONTH: 'sales_target_team_midmonth',
  // Company Projects: a department invited to a project / its answer, a staff
  // proposal waiting for approval / the decision.
  PROJECT_INVITE: 'project_invite',
  // made a project's manager, added to its team, or taken off it
  PROJECT_TEAM: 'project_team',
  PROJECT_RESPONSE: 'project_response',
  PROJECT_PROPOSAL: 'project_proposal',
  PROJECT_DECISION: 'project_decision',
  // A project's estimated cost is waiting for the finance head / was decided (approved or sent back).
  PROJECT_COST_REQUEST: 'project_cost_request',
  PROJECT_COST_DECISION: 'project_cost_decision',
  // A marketing shoot's cost is waiting for the Finance Head / was decided (controllers/shootCostController.js).
  SHOOT_COST_REQUEST: 'shoot_cost_request',
  SHOOT_COST_DECISION: 'shoot_cost_decision',
  // Spending on a project reached 80% of its approved budget / went past it.
  PROJECT_BUDGET_ALERT: 'project_budget_alert',
  // A task's due date was moved later (extended) by whoever plans the project: its assignee is told.
  TASK_DEADLINE_EXTENDED: 'task_deadline_extended',
  // A project needs more people: the request reaching HR / its answers / a department head asked to release someone.
  MANPOWER_REQUEST: 'manpower_request',
  MANPOWER_UPDATE: 'manpower_update',
  MANPOWER_RELEASE: 'manpower_release',
  // The CEO / Executive Director: something needs their decision / it was decided / it was withdrawn / the rules for what reaches them changed.
  // A marketing team member was given a task.
  MARKETING_TASK: 'marketing_task',
  DECISION_REQUEST: 'decision_request',
  DECISION_RESULT: 'decision_result',
  DECISION_WITHDRAWN: 'decision_withdrawn',
  POLICY_CHANGED: 'policy_changed',
  CONSULTATION_ASSIGNED: 'consultation_assigned',
  CONSULTATION_CHANGED: 'consultation_changed',
  CONSULTATION_REMINDER: 'consultation_reminder',
  // HRMS workflow (2026-11-26).
  PAYSLIP_READY: 'payslip_ready',
  PAYROLL_SUBMITTED: 'payroll_submitted',
  NEW_HIRE: 'new_hire',
  HIRING_PLAN_RAISED: 'hiring_plan_raised',
  OFFBOARDING_STARTED: 'offboarding_started',
  PROBATION_ENDING: 'probation_ending',
  // An employee raised a concern (controllers/grievanceController.js): HR and the admins are told; opens the HR Resolution Queue.
  GRIEVANCE_RAISED: 'grievance_raised',
  // A training was assigned (controllers/trainingController.js): to the trainee and to the trainer — opens My Training.
  TRAINING_ASSIGNED: 'training_assigned',
  // A photo / video of a work was rejected (kept out of the gallery for training): HR is told — opens Artist Training.
  TRAINING_NEEDED: 'training_needed',
  // A saved HR metric missed its target two periods in a row (services/hrMetricSnapshots.js): HR and the admins are told — opens HR Analytics.
  HR_METRIC_FLAG: 'hr_metric_flag',
  // A trainer submitted a session (with its result photos) for approval: HR is told — opens Orientation & Training → Training Assignments.
  TRAINING_SUBMITTED: 'training_submitted',
  // The reel review panel (services/reelReview.js): a reel given to a reviewer, their reviews due by tomorrow (once a day), and the
  // artists told their reel's round of reviews is in. All personal: admins are not copied.
  REEL_REVIEW_ASSIGNED: 'reel_review_assigned',
  REEL_REVIEW_DUE: 'reel_review_due',
  REEL_REVIEWED: 'reel_reviewed',
  MARKETING_EOD_REMINDER: 'marketing_eod_reminder',
  MARKETING_EOD_MISSED_SUMMARY: 'marketing_eod_missed_summary',
  // A marketing team member's Daily EOD says something is blocking them (to the Marketing Managers; again only when the text changes).
  MARKETING_EOD_BLOCKER: 'marketing_eod_blocker',
  // A scheduled marketing report (Team Dashboard, Campaigns, Lead Report) is ready for its period.
  MARKETING_REPORT_READY: 'marketing_report_ready',
  // Marketing Coordinations: a request was given to a team member / an approval they raised was decided (or escalated).
  COORD_REQUEST: 'coord_request',
  COORD_APPROVAL: 'coord_approval',
  // Marketing Coordinations: a follow-up is due today (once per due day — services/marketingCoordReminders.js).
  COORD_FOLLOWUP_DUE: 'coord_followup_due',
  // The CRM team (controllers/crmController.js, services/crmCases.js, utils/crmSweep.js): work given to someone, a new case,
  // and something past its time limit (a request, a client waiting in the chat, a case).
  CRM_ASSIGNED: 'crm_assigned',
  CRM_CASE_OPENED: 'crm_case_opened',
  CRM_OVERDUE: 'crm_overdue',
  // Internal staff mail (controllers/mailController.js): sent WITHOUT the admin copy, mail is private.
  MAIL_RECEIVED: 'mail_received',
  // Community groups (controllers/communityController.js): new messages in a group / added to a group. Members only, no admin copy.
  COMMUNITY_MESSAGE: 'community_message',
  COMMUNITY_ADDED: 'community_added',
  // The day-of work flow (services/workVisit.js): an OTP bypassed, a code locked out, a low instant review — to the managers at once.
  WORK_VISIT_ALERT: 'work_visit_alert',
  // the bride's booking page (controllers/bridalDetailsController.js): something to approve (CRM) / approved or a voice note (her artists)
  BRIDAL_DETAILS: 'bridal_details',
  // The AI agent (step 3): a lead was handed to a person / an agent alert needs someone (payment alert, escalation, refund request).
  AGENT_HANDOVER: 'agent_handover',
  AGENT_ALERT: 'agent_alert',
};

// Admins see EVERY notification (2026-11-26, replacing the old "month-end
// summary only" rule): notify() adds every active admin to each notification,
// whoever else it is for. Everyone else only gets what concerns their team.

const idStr = (v) => (v == null ? '' : String(v._id ?? v));

/// Sales-only roles: these belong to the Sales team wherever the user's
/// department is set (or not).
export const SALES_MANAGER_ROLES = ['sales_manager', 'regional_manager'];

/// The Sales team's leaders, who get the team-wide sales notifications (new
/// enquiry, missed follow-up, lost request, booking, client chat, reviews):
///  - anyone with a sales-only manager role;
///  - anyone with a manager role whose department is Sales;
///  - the head of the Sales department, whatever their role.
/// The general `manager` role alone is NOT enough, so managers of other teams
/// (marketing, HR…) no longer receive sales notifications. If no Sales
/// department exists at all, falls back to every manager role so sales alerts
/// never silently vanish.
export const getSalesLeadIds = async () => {
  const depts = await Department.find({ key: 'sales' }).select('_id').lean();
  const deptIds = depts.map((d) => d._id);
  if (deptIds.length === 0) return getUserIdsByRoles(MANAGER_ROLES);
  const users = await User.find({
    active: { $ne: false },
    $or: [
      { role: { $in: SALES_MANAGER_ROLES } },
      { role: { $in: MANAGER_ROLES }, departmentId: { $in: deptIds } },
      { isDepartmentHead: true, departmentId: { $in: deptIds } },
    ],
  }).select('_id');
  return users.map((u) => u._id);
};

/// The people who answer a concern: the admins, the `hr` logins and (not for a confidential one, which they cannot open)
/// whoever heads the HR department.
export const getHrTeamIds = async ({ confidential = false } = {}) => {
  const ids = await getUserIdsByRoles([...ADMIN_ROLES, 'hr']);
  if (confidential) return ids;
  const depts = await Department.find({ key: 'hr' }).select('_id head').lean();
  if (depts.length === 0) return ids;
  const heads = await User.find({
    active: { $ne: false },
    $or: [
      { isDepartmentHead: true, departmentId: { $in: depts.map((d) => d._id) } },
      { employeeId: { $in: depts.map((d) => d.head).filter(Boolean) } },
    ],
  }).select('_id');
  return [...ids, ...heads.map((u) => u._id)];
};

/// Resolve the active user ids that hold any of [roles].
export const getUserIdsByRoles = async (roles) => {
  if (!roles || roles.length === 0) return [];
  const users = await User.find({
    role: { $in: roles },
    active: { $ne: false },
  }).select('_id');
  return users.map((u) => u._id);
};

/// Resolve active user ids whose ROLE grants a given feature permission.
/// Permission-driven, so custom roles (e.g. a "Project Head" role with the
/// `it` permission ticked) are reached — not just a single hardcoded role key.
export const getUserIdsByPermission = async (permission) => {
  if (!permission) return [];
  const roles = await Role.find({ permissions: permission, active: { $ne: false } })
    .select('key')
    .lean();
  const keys = roles.map((r) => r.key);
  return getUserIdsByRoles(keys);
};

/// Resolve the login-user ids linked to the given Employee ids (staff/driver/
/// artist accounts carry `employeeId`). Lets us notify "the assigned driver"
/// when the domain object references an employee rather than a user.
export const getUserIdsByEmployeeIds = async (employeeIds) => {
  const ids = (employeeIds || []).filter(Boolean);
  if (ids.length === 0) return [];
  const users = await User.find({
    employeeId: { $in: ids },
    active: { $ne: false },
  }).select('_id');
  return users.map((u) => u._id);
};

/**
 * Fan-out create one Notification per recipient. Never throws — a notification
 * failure must not break the business action that triggered it.
 *
 * @param {Object} opts
 * @param {Array}  opts.recipients   User ids (or docs) to notify.
 * @param {string} opts.type         One of NOTIFICATION_TYPES.
 * @param {string} opts.title
 * @param {string} opts.body
 * @param {*}      [opts.leadId]
 * @param {*}      [opts.bookingId]
 * @param {string} [opts.link]       In-app route the notification points at.
 * @param {Date}   [opts.forDate]    Dedup key for time-based follow-up events.
 * @param {*}      [opts.createdBy]  Actor who triggered the event.
 * @param {*}      [opts.excludeUserId] Recipient to drop (usually the actor).
 * @param {boolean}[opts.dedupe]     Skip if an identical (recipient,type,lead,forDate) exists.
 */
export const notify = async ({
  recipients = [],
  type,
  title = '',
  body = '',
  leadId = null,
  bookingId = null,
  link = '',
  forDate = null,
  createdBy = null,
  excludeUserId = null,
  dedupe = false,
  // false only for strictly personal notices sent in bulk (e.g. one "payslip
  // ready" per employee): admins then get a single summary from the caller
  // instead of dozens of copies.
  copyAdmins = true,
} = {}) => {
  try {
    const exclude = idStr(excludeUserId);
    const base = recipients.map(idStr).filter(Boolean);
    // Nobody to tell → nothing to copy admins on either.
    if (base.length === 0) return;
    // Admins get a copy of every notification (applied centrally, so every
    // controller and role fan-out obeys it).
    const adminIds = copyAdmins ? (await getUserIdsByRoles(ADMIN_ROLES)).map(idStr) : [];
    // Unique, non-empty recipient ids, minus the excluded actor.
    const ids = [...new Set([...base, ...adminIds])].filter((id) => id !== exclude);
    if (ids.length === 0) return;

    let targets = ids;
    if (dedupe) {
      const existing = await Notification.find({
        recipient: { $in: ids },
        type,
        leadId,
        forDate,
      }).select('recipient');
      const seen = new Set(existing.map((e) => String(e.recipient)));
      targets = ids.filter((id) => !seen.has(id));
    }
    if (targets.length === 0) return;

    const docs = targets.map((recipient) => ({
      recipient,
      type,
      title,
      body,
      leadId,
      bookingId,
      link,
      forDate,
      createdBy,
    }));
    await Notification.insertMany(docs, { ordered: false });
  } catch (err) {
    // Swallow — notifications are best-effort.
    console.error('notify() failed:', err.message);
  }
};

/// Convenience: notify everyone holding any of [roles].
export const notifyRoles = async ({ roles, ...rest }) => {
  const ids = await getUserIdsByRoles(roles);
  await notify({ ...rest, recipients: ids });
};

/// Notify every user whose role grants a feature permission (see
/// getUserIdsByPermission). Used to reach the whole "IT team" regardless of
/// which role keys the admin set up.
export const notifyPermission = async ({ permission, ...rest }) => {
  const ids = await getUserIdsByPermission(permission);
  await notify({ ...rest, recipients: ids });
};
