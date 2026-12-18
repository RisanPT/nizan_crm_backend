// Training assigned BY HR → the trainee is told (and the trainer): one notice each, opening My Training (utils/myTraining.js says what).
// Assigned by anyone else allowed to (admin / manager, a department head, LMS staff): no notice — the user, 2026-12-08: "only HR assign
// send notification". The training still shows in My Training. Best-effort — a notice that fails never undoes the assignment.
import mongoose from 'mongoose';
import User from '../models/User.js';
import { notify, NOTIFICATION_TYPES } from '../utils/notify.js';
import { MY_TRAINING_LINK, TRAINING_APPROVAL_LINK, trainingNotices, trainingSubmittedNotice } from '../utils/myTraining.js';
import { hrUserIds } from './hrPeople.js';
import { hrTrainingRecipients } from './trainingNeedNotify.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));

/**
 * Whether [actor] is HR: the `hr` role, or one of the HR department's people (services/hrPeople.js) — the same HR that is told a
 * training is needed (services/trainingNeedNotify.js).
 */
export const isHrActor = async (actor) => {
  if (!actor?._id) return false;
  if (String(actor.role ?? '').trim().toLowerCase() === 'hr') return true;
  return (await hrUserIds()).includes(idOf(actor._id));
};

/**
 * Tell everyone the [rows] just assigned concern — only when HR ([actor]) assigned them. [actor] (whoever assigned them) is not told about their own action. Personal notices,
 * possibly many at once (a learning path for a whole batch): admins are not copied on each — they see them in Training & LMS.
 */
export const notifyTrainingsAssigned = async (rows, { actor = null, pathTitle = '' } = {}) => {
  try {
    if (!(await isHrActor(actor))) return;
    const notices = trainingNotices(rows, { pathTitle });
    if (!notices.length) return;
    const ids = [...new Set(notices.map((n) => n.employeeId))].filter((x) => mongoose.isValidObjectId(x));
    const users = await User.find({ employeeId: { $in: ids.map((x) => new mongoose.Types.ObjectId(x)) }, active: { $ne: false } })
      .select('_id employeeId')
      .lean();
    const usersBy = new Map();
    for (const u of users) usersBy.set(idOf(u.employeeId), [...(usersBy.get(idOf(u.employeeId)) ?? []), u._id]);
    for (const n of notices) {
      const recipients = usersBy.get(n.employeeId) ?? [];
      if (!recipients.length) continue; // no login (yet) — they see it once they have one
      await notify({
        recipients,
        type: NOTIFICATION_TYPES.TRAINING_ASSIGNED,
        title: n.title,
        body: n.body,
        link: MY_TRAINING_LINK,
        createdBy: actor?._id ?? null,
        excludeUserId: actor?._id ?? null,
        copyAdmins: false,
      });
    }
  } catch (err) {
    console.error('[training] notify failed:', err?.message ?? err);
  }
};

/**
 * A trainer submitted [row] for approval → HR is told (the `hr` role and the HR department — the same HR told a training is needed),
 * never [actor] themselves. Nothing goes to the artists (user, 2026-12-08: an artist is notified only when HR assigns a training).
 * Admins get their copy, as of every notice (2026-12-17).
 */
export const notifyTrainingSubmitted = async (row, { actor = null } = {}) => {
  try {
    const recipients = (await hrTrainingRecipients()).filter((id) => id !== idOf(actor?._id));
    if (!recipients.length) return;
    const notice = trainingSubmittedNotice(row, { byName: actor?.name ?? '' });
    await notify({
      recipients,
      type: NOTIFICATION_TYPES.TRAINING_SUBMITTED,
      title: notice.title,
      body: notice.body,
      link: TRAINING_APPROVAL_LINK,
      createdBy: actor?._id ?? null,
      excludeUserId: actor?._id ?? null,
    });
  } catch (err) {
    console.error('[training] submitted notice failed:', err?.message ?? err);
  }
};
