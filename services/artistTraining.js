// HRMS → Artist Training: loads what utils/artistTraining.js reads — the photos / videos kept out of the gallery as Rejected (for
// training), the artists and assistants credited on each (the work's team that day: utils/postCredit.js manualCredit), their details,
// their trainings (models/TrainingAssignment.js) and the works they show.
import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import Course from '../models/Course.js';
import Employee from '../models/Employee.js';
import PortfolioItem from '../models/PortfolioItem.js';
import TrainingAssignment from '../models/TrainingAssignment.js';
import { addDays, istStart, istEnd } from '../utils/istDate.js';
import { ITEM_REJECTION_REASONS } from '../utils/portfolioRejection.js';
import {
  HISTORY_DAYS,
  LIST_LIMIT,
  afterTraining,
  artistTrainingList,
  dayOf,
  reasonCounts,
  roleLabelOf,
  suggestCourses,
  trainingState,
  trainingSince,
  trainingView,
  nameOnly,
} from '../utils/artistTraining.js';
import { itemView } from '../controllers/artistGalleryController.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const validIds = (ids) => [...new Set(ids.map(idOf))].filter((x) => mongoose.isValidObjectId(x));
/** A period's rejections, however many there are, are read up to this many (the newest). */
const READ_CAP = 3000;

/** The person as the screen shows her: who she is and how to reach her. */
const personView = (e) => ({
  id: idOf(e),
  name: e.name ?? '',
  artistRole: e.artistRole ?? '',
  roleLabel: roleLabelOf(e.artistRole),
  employeeCode: e.employeeCode ?? '',
  department: e.department ?? '',
  phone: e.phone ?? '',
  photo: e.profileImage ?? '',
  joined: dayOf(e.dateOfJoining),
  active: e.status !== 'inactive',
});
const PERSON_FIELDS = 'name artistRole employeeCode department phone profileImage dateOfJoining status';

const TRAINING_FIELDS = 'courseId courseTitle trainerName traineeId date time status notes approvedAt createdAt portfolioItemId';

/**
 * The people credited on [items], their trainings and the works → the maps the list needs. [ids]: the people the viewer may manage (a
 * department head's), null = all — anyone else on those works is shown by name only (2026-12-17: their phone numbers and codes were
 * shown to another department's head).
 */
const loadAround = async (items, { ids = null } = {}) => {
  const personIds = validIds(items.flatMap((i) => i.artistIds ?? []));
  const bookingIds = validIds(items.map((i) => i.bookingId));
  const [people, trainings, bookings] = await Promise.all([
    personIds.length ? Employee.find({ _id: { $in: personIds.map(oid) } }).select(PERSON_FIELDS).lean() : [],
    personIds.length ? TrainingAssignment.find({ traineeId: { $in: personIds.map(oid) } }).select(TRAINING_FIELDS).lean() : [],
    bookingIds.length ? Booking.find({ _id: { $in: bookingIds.map(oid) } }).select('bookingNumber customerName').lean() : [],
  ]);
  const mine = ids ? new Set(ids.map(String)) : null;
  const peopleBy = new Map(people.map((e) => [idOf(e), !mine || mine.has(idOf(e)) ? personView(e) : nameOnly(personView(e))]));
  const trainingsBy = new Map();
  for (const t of trainings) trainingsBy.set(idOf(t.traineeId), [...(trainingsBy.get(idOf(t.traineeId)) ?? []), t]);
  const workBy = new Map(bookings.map((b) => [idOf(b), b]));
  const view = (it) => {
    const v = itemView(it);
    const w = workBy.get(idOf(it.bookingId));
    return { ...v, work: { bookingId: v.bookingId, bookingNumber: String(w?.bookingNumber ?? ''), client: w?.customerName ?? '', day: v.workDay || v.publishedDay }, addedByName: it.addedByName ?? '' };
  };
  return { peopleBy, trainingsBy, view };
};

const rejectedIn = (from, to, ids) => ({
  status: 'rejected',
  'rejection.at': { $gte: istStart(from), $lte: istEnd(to) },
  ...(ids ? { artistIds: { $in: validIds(ids).map(oid) } } : {}),
});

/**
 * The period's rejected photos / videos (newest first) with the artists and assistants on each, their details and their training since
 * — narrowed by [filter] ({ type, reason, person, untrained }) — and the period's figures. [ids] = only these people's work (a department
 * head), null = all.
 */
export const artistTraining = async ({ from, to, ids = null, filter = {} }) => {
  const [items, courses] = await Promise.all([
    PortfolioItem.find(rejectedIn(from, to, ids)).sort({ 'rejection.at': -1, _id: -1 }).limit(READ_CAP).lean(),
    Course.find({ active: { $ne: false } }).select('title subject group').lean(),
  ]);
  const around = await loadAround(items, { ids });
  const out = artistTrainingList({ items, ...around, filter, limit: LIST_LIMIT });
  // the courses that teach what each reason points at — the assign dialog suggests them for the photo / video it was opened from
  const coursesByReason = Object.fromEntries(ITEM_REJECTION_REASONS.map(({ key }) => [key, suggestCourses([key], courses)]));
  return { ...out, coursesByReason };
};

export const PERSON_ITEMS = 60;

/**
 * One artist / assistant: her details, her photos / videos rejected in the period (newest first, the list's shape), the reasons, her
 * trainings (newest first), whether her rejections dropped after the last finished one and the courses to suggest. null when she is not
 * an employee. [ids] as for the list: the others on her works whom the viewer may not manage are shown by name only (2026-12-17).
 */
export const artistTrainingPerson = async ({ employeeId, from, to, today, ids = null }) => {
  const e = await Employee.findById(employeeId).select(PERSON_FIELDS).lean();
  if (!e) return null;
  const me = oid(employeeId);
  const historyFrom = [from, addDays(today, -HISTORY_DAYS)].sort()[0];
  const [items, history, trainings, courses] = await Promise.all([
    PortfolioItem.find({ ...rejectedIn(from, to, null), artistIds: me }).sort({ 'rejection.at': -1, _id: -1 }).limit(READ_CAP).lean(),
    PortfolioItem.find({ ...rejectedIn(historyFrom, [to, today].sort().reverse()[0], null), artistIds: me }).select('rejection.at').lean(),
    TrainingAssignment.find({ traineeId: me }).sort({ date: -1, createdAt: -1 }).select(TRAINING_FIELDS).lean(),
    Course.find({ active: { $ne: false } }).select('title subject group').lean(),
  ]);
  const around = await loadAround(items.slice(0, PERSON_ITEMS), { ids });
  const { items: shown } = artistTrainingList({ items: items.slice(0, PERSON_ITEMS), ...around, limit: PERSON_ITEMS });
  const latest = items[0]?.rejection?.at ?? null;
  const since = latest ? trainingSince(trainings, latest, idOf(items[0])) : null;
  return {
    person: personView(e),
    counts: { rejected: items.length, videos: items.filter((i) => i.mediaType === 'video').length, photos: items.filter((i) => i.mediaType === 'image').length },
    reasons: reasonCounts(items),
    items: shown,
    trainings: trainings.map(trainingView),
    // after her latest rejection: none | open | done
    trainingState: latest ? trainingState(since) : 'none',
    improvement: afterTraining({ rejectionDays: history.map((h) => dayOf(h.rejection?.at)).filter(Boolean), trainings, today }),
    suggested: suggestCourses(items.flatMap((i) => i.rejection?.reasons ?? []), courses),
  };
};
