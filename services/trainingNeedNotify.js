// A photo / video of a work was rejected (kept out of the gallery "for training") → HR is told: who was on it, why, and to assign a
// training — the notice opens HRMS → Artist Training, where it is the newest (utils/artistTraining.js trainingNeedNotice says what).
// The artists on it are NOT told of the rejection: they hear of it only when HR assigns the training (services/trainingNotify.js;
// user, 2026-12-08). Admins get their copy, as of every notice (2026-12-17 — it was left out while the artists were told too); with no
// HR login at all, the admins are told instead of nobody. Best-effort: a notice that fails never undoes the rejection.
import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import Employee from '../models/Employee.js';
import User from '../models/User.js';
import { notify, getUserIdsByRoles, ADMIN_ROLES, NOTIFICATION_TYPES } from '../utils/notify.js';
import { ARTIST_TRAINING_LINK, trainingNeedNotice } from '../utils/artistTraining.js';
import { hrUserIds } from './hrPeople.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));

/** HR's logins: the `hr` role, and the HR department (its head and its people — services/hrPeople.js). */
export const hrTrainingRecipients = async () => {
  const [dept, byRole] = await Promise.all([
    hrUserIds(),
    User.find({ role: 'hr', active: { $ne: false } }).select('_id').lean(),
  ]);
  return [...new Set([...dept.map(idOf), ...byRole.map((u) => idOf(u._id))])].filter(Boolean);
};

/**
 * Tell HR that [items] (rejected photos / videos of ONE work, [work] when already loaded) need a training. [actor] — who rejected them —
 * is not told about their own action.
 */
export const notifyTrainingNeeded = async ({ items, work = null, actor = null } = {}) => {
  try {
    const rejected = (items ?? []).filter((i) => i?.status === 'rejected');
    if (!rejected.length) return;
    // no HR login (yet): the admins, rather than nobody (2026-12-17)
    const hr = await hrTrainingRecipients();
    const recipients = hr.length ? hr : (await getUserIdsByRoles(ADMIN_ROLES)).map(idOf);
    if (!recipients.length) return;
    const booking =
      work?.bookingNumber !== undefined || !mongoose.isValidObjectId(idOf(rejected[0].bookingId))
        ? work
        : await Booking.findById(idOf(rejected[0].bookingId)).select('bookingNumber customerName').lean();
    const ids = [...new Set(rejected.flatMap((i) => (i.artistIds ?? []).map(idOf)))].filter((x) => mongoose.isValidObjectId(x));
    const emps = ids.length ? await Employee.find({ _id: { $in: ids } }).select('name artistRole').lean() : [];
    const byId = new Map(emps.map((e) => [idOf(e._id), e]));
    // in the order they are on the work, the artists before the assistants
    const people = ids
      .map((id) => byId.get(id))
      .filter(Boolean)
      .sort((a, b) => Number(a.artistRole === 'assistant') - Number(b.artistRole === 'assistant'));
    const notice = trainingNeedNotice({ items: rejected, work: booking, people });
    if (!notice) return;
    await notify({
      recipients,
      type: NOTIFICATION_TYPES.TRAINING_NEEDED,
      title: notice.title,
      body: notice.body,
      link: ARTIST_TRAINING_LINK,
      createdBy: actor?._id ?? null,
      excludeUserId: actor?._id ?? null,
    });
  } catch (err) {
    console.error('[training-needed] notify failed:', err?.message ?? err);
  }
};
