// My Training: loads what utils/myTraining.js shows — one employee's trainings (as the trainee, and the open ones they give as the
// trainer), each with its course's outline and, when it was assigned from a rejected photo / video they were on, that work — and their own
// orientation plan(s) as a new joiner, day by day (read-only).
import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import Course from '../models/Course.js';
import PortfolioItem from '../models/PortfolioItem.js';
import TrainingAssignment from '../models/TrainingAssignment.js';
import OrientationAssignment from '../models/OrientationAssignment.js';
import { todayIst } from '../utils/istDate.js';
import { MINE_LIMIT, ORIENTATION_LIMIT, myTrainingView, onTheWork, orientationView, splitMine } from '../utils/myTraining.js';
import { itemView } from '../controllers/artistGalleryController.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const validIds = (ids) => [...new Set(ids.map(idOf))].filter((x) => mongoose.isValidObjectId(x));
const COURSE_FIELDS = 'title subject description level durationText coverUrl presentationUrl modules';

/** → { today, taking: { open, done }, giving, orientations, counts } for [employeeId]. */
export const myTraining = async (employeeId, { today = todayIst() } = {}) => {
  const me = oid(employeeId);
  const [taking, giving, orientationRows] = await Promise.all([
    TrainingAssignment.find({ traineeId: me }).sort({ date: -1, time: -1 }).limit(MINE_LIMIT).lean(),
    TrainingAssignment.find({ trainerId: me, traineeId: { $ne: me }, status: { $ne: 'approved' } }).sort({ date: 1, time: 1 }).limit(MINE_LIMIT).lean(),
    OrientationAssignment.find({ employeeId: me }).sort({ createdAt: -1 }).limit(ORIENTATION_LIMIT).lean(),
  ]);
  const courseIds = validIds([...taking, ...giving].map((r) => r.courseId));
  const itemIds = validIds(taking.map((r) => r.portfolioItemId).filter(Boolean));
  const [courses, items] = await Promise.all([
    courseIds.length ? Course.find({ _id: { $in: courseIds.map(oid) } }).select(COURSE_FIELDS).lean() : [],
    itemIds.length ? PortfolioItem.find({ _id: { $in: itemIds.map(oid) } }).lean() : [],
  ]);
  // only the works they were on — anyone else's rejected work is not theirs to see
  const shown = items.filter((it) => onTheWork(it, employeeId));
  const bookingIds = validIds(shown.map((it) => it.bookingId));
  const bookings = bookingIds.length ? await Booking.find({ _id: { $in: bookingIds.map(oid) } }).select('bookingNumber customerName').lean() : [];
  const courseBy = new Map(courses.map((c) => [idOf(c), c]));
  const bookingBy = new Map(bookings.map((b) => [idOf(b), b]));
  const workBy = new Map(
    shown.map((it) => {
      const v = itemView(it);
      const b = bookingBy.get(idOf(it.bookingId));
      return [idOf(it), { ...v, work: { bookingId: v.bookingId, bookingNumber: String(b?.bookingNumber ?? ''), client: b?.customerName ?? '', day: v.workDay || v.publishedDay } }];
    }),
  );
  const course = (r) => courseBy.get(idOf(r.courseId));
  const mine = splitMine(taking.map((r) => myTrainingView(r, { course: course(r), work: workBy.get(idOf(r.portfolioItemId)) ?? null, today })));
  // the trainer is shown whom and when — not the trainee's rejected work, nor whose it was in the note (2026-12-17)
  const given = giving.map((r) => myTrainingView(r, { course: course(r), today, asTrainer: true }));
  const orientations = orientationRows.map(orientationView);
  return {
    today,
    taking: mine,
    giving: given,
    orientations,
    counts: { open: mine.open.length, done: mine.done.length, giving: given.length, orientations: orientations.length },
  };
};
