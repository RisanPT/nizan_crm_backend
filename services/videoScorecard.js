// Each artist's videos to the Creative Director over some days (their works' event days) — utils/videoScorecard.js. For Marketing's
// Artist Quality tab (every artist) and the HR 5-Pillar hint (one person, one month).
import mongoose from 'mongoose';
import Employee from '../models/Employee.js';
import PortfolioItem from '../models/PortfolioItem.js';
import { EMPTY_CARD, SCORED_STATES, needsLookFirst, scorecardsByArtist } from '../utils/videoScorecard.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const oid = (id) => new mongoose.Types.ObjectId(String(id));

/** The videos artists sent for works of [from]–[to] (YYYY-MM-DD; [employeeIds] = only those crediting one of them). */
const sentVideos = (from, to, employeeIds = null) =>
  PortfolioItem.find({
    'submittedBy.employeeId': { $ne: null },
    status: { $in: SCORED_STATES },
    workDay: { $gte: from, $lte: to },
    ...(employeeIds ? { artistIds: { $in: employeeIds.filter((x) => mongoose.isValidObjectId(x)).map(oid) } } : {}),
  })
    .select('artistIds status approvedAt version versions.at versions.sentBack versions.byArtist sentBack submittedAt workDay')
    .lean();

/** Every artist with a video sent for a work in [from]–[to], the ones needing a look first → [{ id, name, ...card }]. */
export const videoScorecards = async (from, to) => {
  const cards = scorecardsByArtist(await sentVideos(from, to));
  if (!cards.size) return [];
  const people = await Employee.find({ _id: { $in: [...cards.keys()].map(oid) } }).select('name').lean();
  const names = new Map(people.map((e) => [idOf(e), e.name ?? '']));
  return [...cards]
    .filter(([id]) => names.has(id))
    .map(([id, card]) => ({ id, name: names.get(id), ...card }))
    .sort(needsLookFirst);
};

/** One person's card for [from]–[to] (all zero when she sent nothing). */
export const videoScorecardOf = async (employeeId, from, to) =>
  scorecardsByArtist(await sentVideos(from, to, [employeeId]), { only: [employeeId] }).get(idOf(employeeId)) ?? { ...EMPTY_CARD };
