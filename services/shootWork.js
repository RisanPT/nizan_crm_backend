// A shoot WORK ↔ its SHOOT PLAN (2026-12-17): keeps the two halves linked and in step. The rules are in utils/shootWork.js; this reads
// and writes.
//  • An INFLUENCER COLLABORATION (a booking sales make) links once a plan is picked or made for it ("No shoot plan" is its default, and
//    lets a linked plan go); the plan then follows the work — day, time, place, artists; cancelled with it; production ticked when the
//    work is done — and cancelling the plan cancels the work.
//  • A MARKETING SHOOT is one shoot run from Marketing → Shoot Planner: its Makeup part makes and keeps its makeup booking
//    (services/shootMakeup.js) — the shoot leads. Here the plan only takes the booking's artists as crew and its production from the work
//    done; a makeup booking cancelled or deleted outside the shoot turns its Makeup off. (An older marketing-shoot booking with no plan
//    still gets a draft, with its makeup — from then on the shoot leads.)
// Nothing here ever fails the save that called it.
import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import MarketingShoot, { MILESTONE_KEYS } from '../models/MarketingShoot.js';
import { notify, NOTIFICATION_TYPES, getSalesLeadIds } from '../utils/notify.js';
import * as W from '../utils/shootWork.js';
import { bookingBrand } from '../utils/marketingRevenue.js';
import { defaultMilestoneDates } from '../utils/marketingPortfolioInput.js';
import { shiftMilestones } from '../utils/shootBoard.js';
import { addDays } from '../utils/marketingTeamStats.js';
import { WORK_TYPE_LABELS, workTypeOf } from '../utils/workType.js';
import { invalidateSalesRules } from '../utils/salesRules.js';
import { closeOpenEdits, reviewerIds } from './shootEdits.js';
import { prepareShootFolder } from './shootDropbox.js';
import { syncTalent } from './talent.js';
import { syncAllocationsForBooking } from './artistAllocation.js';
import { staffByUnit } from '../utils/bookingStaff.js';
import { afterMakeupShootDeleted, makeupLostByShoot } from './shootMakeup.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const SHOOT_LINK = (id) => `/marketing/portfolio?tab=planner&shoot=${id}`;
const WORK_LINK = (id) => `/booking/manage/${id}`;
const plain = (list) => (list ?? []).map((x) => (x?.toObject ? x.toObject() : x));
const log = (shoot, text) => shoot.autoLog.push({ at: new Date(), text: String(text).slice(0, 200) });
const quietly = async (what, fn) => {
  try {
    return await fn();
  } catch (e) {
    console.error(`shoot ↔ work: ${what} failed:`, e.message);
    return null;
  }
};

/**
 * The shoot plan a work asks for (Add / Manage Booking's "Shoot plan"): 'new' = make one; 'none' = no plan (an influencer collaboration);
 * '' = not said (the plan it has stays; a marketing shoot with none gets one). A plan that is cancelled, or already linked to another work
 * that is on, cannot be taken. → { ok, shoot (lean, or null), make, none, message }
 */
export const checkShootChoice = async (raw, bookingId = null) => {
  const v = String(raw ?? '').trim();
  if (!v) return { ok: true, shoot: null };
  if (v === 'new') return { ok: true, shoot: null, make: true };
  if (v === 'none') return { ok: true, shoot: null, none: true };
  if (!mongoose.isValidObjectId(v)) return { ok: false, message: 'That shoot plan was not found.' };
  const s = await MarketingShoot.findById(v).select('code title status bookingId').lean();
  if (!s) return { ok: false, message: 'That shoot plan was not found.' };
  if (s.status === 'cancelled') return { ok: false, message: `Shoot ${W.planLabel(s)} was cancelled — pick another plan or make a new one.` };
  if (s.bookingId && idOf(s.bookingId) !== idOf(bookingId)) {
    const other = await Booking.findById(s.bookingId).select('bookingNumber status').lean();
    if (other && !W.isDeadWork(other)) return { ok: false, message: `Shoot ${W.planLabel(s)} is already linked to work ${other.bookingNumber || ''}.`.replace(' .', '.') };
  }
  return { ok: true, shoot: s };
};

/** The plans a shoot work (marketing shoot, influencer collaboration) on [days] could be linked to: not cancelled or completed, no work of their own (or this one). */
export const shootOptions = async ({ days = [], bookingId = null } = {}) => {
  const wanted = days.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).slice(0, 31);
  const or = [{ bookingId: null }];
  if (bookingId && mongoose.isValidObjectId(bookingId)) or.push({ bookingId: new mongoose.Types.ObjectId(String(bookingId)) });
  const rows = wanted.length
    ? await MarketingShoot.find({ shootDate: { $in: wanted }, status: { $nin: ['cancelled', 'completed'] }, $or: or }).select('code title shootDate startTime status brand').sort({ shootDate: 1, startTime: 1 }).limit(30).lean()
    : [];
  return rows.map(planBrief);
};

/** A plan as the booking screens name it. */
export const planBrief = (s) => (s ? { id: idOf(s), code: s.code ?? '', title: s.title ?? '', shootDate: s.shootDate ?? '', startTime: s.startTime ?? '', status: s.status ?? '' } : null);

/** Marketing's reviewers (Creative Directors, Marketing Managers) — told about plans made or changed by a work. */
const tellMarketing = async (shoot, title, body, actor) =>
  quietly('notice', async () =>
    notify({ recipients: await reviewerIds(), type: NOTIFICATION_TYPES.SHOOT_WORK, title, body, link: SHOOT_LINK(idOf(shoot)), createdBy: actor?._id ?? null, excludeUserId: actor?._id ?? null }),
  );

/** A new plan for a work that has none: made from it, numbered, its folder prepared (Dropbox on), Marketing told to finish it. */
const makePlanFor = async (b, user) => {
  const fields = W.draftPlanFromWork(b, bookingBrand(b, null, new Map()));
  if (!fields.shootDate) return null;
  const dates = defaultMilestoneDates(fields.shootDate, addDays);
  const shoot = await MarketingShoot.create({
    ...fields,
    bookingId: b._id,
    // the brief is Marketing's to write: nothing is done yet
    milestones: MILESTONE_KEYS.map((key) => ({ key, date: dates[key] ?? null, doneAt: null })),
    editsManaged: true,
    createdBy: user?._id ?? null,
    autoLog: [{ at: new Date(), text: `Planned from its work ${b.bookingNumber || ''} — add its brief, outputs and crew`.slice(0, 200) }],
  });
  await quietly('talent', () => syncTalent(shoot._id));
  await quietly('folder', async () => prepareShootFolder((await MarketingShoot.findById(shoot._id).lean()) ?? shoot.toObject()));
  const fresh = (await MarketingShoot.findById(shoot._id)) ?? shoot;
  await tellMarketing(
    fresh,
    `${W.isMarketingShootWork(b) ? 'A marketing shoot' : 'An influencer collaboration'} was booked — finish its plan`,
    `${b.bookingNumber || 'A work'} · ${b.customerName || ''} · ${fields.shootDate}: a draft shoot plan ${W.planLabel(fresh)} was made from it. Add its brief, outputs and crew.`,
    user,
  );
  return fresh;
};

/**
 * The plan follows its work: day (its milestones move with it), time, place, the artists as makeup crew; cancelled when the work is off,
 * production ticked when the work is done. [shoot] = a document. → { texts (what it says it did), saved }
 */
const followWork = async (shoot, b, user, { made = false } = {}) => {
  const facts = W.workFacts(b);
  // a Marketing shoot leads its makeup booking: only an influencer collaboration's plan takes the work's day, time and place
  const leads = !W.isMarketingShootWork(b);
  if (!leads && W.isDeadWork(b)) {
    // its makeup booking was cancelled outside the shoot: the shoot goes on, its Makeup is off (told to all of Marketing — whoever
    // opened the shoot did not do it)
    await makeupLostByShoot(shoot, b, String(b.status ?? 'cancelled').toLowerCase());
    await tellMarketing(shoot, 'A Marketing shoot\'s makeup was cancelled', `${W.planLabel(shoot)}: its makeup booking ${b.bookingNumber || ''} was ${String(b.status).toLowerCase()} — Makeup is off. Turn it on to book the artists again.`, null);
    return { texts: ['makeup lost'], saved: true };
  }
  const changes = leads ? W.planChangesFromWork(shoot, facts) : {};
  const texts = [];
  if (changes.shootDate) {
    shoot.milestones = shiftMilestones(plain(shoot.milestones), shoot.shootDate, changes.shootDate);
    if (!made) {
      shoot.rescheduleCount = (shoot.rescheduleCount ?? 0) + 1;
      texts.push(`Moved to ${changes.shootDate} with its work ${b.bookingNumber || ''}`);
    }
  }
  Object.assign(shoot, changes);
  const crew = W.crewWithWork(plain(shoot.crew), facts.artists);
  if (!W.sameCrew(plain(shoot.crew), crew)) shoot.crew = crew;
  const step = W.planStepForWork(shoot, b);
  if (step === 'cancel') {
    shoot.status = 'cancelled';
    texts.push(`Cancelled — its work ${b.bookingNumber || ''} was ${String(b.status).toLowerCase()}`);
  } else if (step === 'produced') {
    shoot.autoDone = { ...(shoot.autoDone?.toObject ? shoot.autoDone.toObject() : shoot.autoDone ?? {}), production: new Date() };
    texts.push(`Production done — its work ${b.bookingNumber || ''} was completed`);
  }
  for (const t of texts) log(shoot, t);
  const saved = shoot.isModified();
  if (saved) await shoot.save();
  if (step === 'cancel') {
    await quietly('close edits', () => closeOpenEdits(shoot._id, user));
    await tellMarketing(shoot, `${W.shootNoun(b)} was cancelled`, `${W.planLabel(shoot)} was cancelled with its work ${b.bookingNumber || ''} (${shoot.shootDate}).`, user);
  } else if (changes.shootDate && !made) {
    await tellMarketing(shoot, `${W.shootNoun(b)} moved`, `${W.planLabel(shoot)} moved to ${changes.shootDate} with its work ${b.bookingNumber || ''}.`, user);
  }
  return { texts, saved };
};

/** A plan lets go of its work: no longer named by it, the work's artists off its crew. [shoot] = a document. */
const letGo = async (shoot, b, text) => {
  if (idOf(shoot.bookingId) === idOf(b)) {
    shoot.bookingId = null;
    shoot.crew = plain(shoot.crew).filter((c) => !c.fromWork);
  }
  log(shoot, text);
  await shoot.save();
  await quietly('talent', () => syncTalent(shoot._id));
};

/**
 * After a work is saved (Add / Manage Booking). A shoot work gets its plan — the one picked ([choice] from checkShootChoice), else the
 * one it has, else (a marketing shoot, or "Make a new shoot plan") a new draft — and the plan follows it. An influencer collaboration
 * set to "No shoot plan" lets its plan go. A work that stopped being a shoot work keeps its plan, which stops following it.
 * [before] = the work as it was ({ workType }). → the plan's id, or null
 */
export const afterWorkSaved = async (bookingId, { user = null, choice = null, before = null } = {}) =>
  quietly('link after a work was saved', async () => {
    const b = await Booking.findById(bookingId).lean();
    if (!b) return null;
    if (!W.isShootWork(b)) {
      if (before && W.isShootWork(before) && b.shootId) {
        await MarketingShoot.updateOne(
          { _id: b.shootId },
          { $push: { autoLog: { at: new Date(), text: `Its work ${b.bookingNumber || ''} is now ${WORK_TYPE_LABELS[workTypeOf(b.workType)] ?? 'a client work'} — the plan no longer follows its day and artists`.slice(0, 200) } } },
        );
        await Booking.updateOne({ _id: b._id }, { $set: { shootId: null } });
      }
      return null;
    }
    let shoot = b.shootId ? await MarketingShoot.findById(b.shootId) : null;
    // "No shoot plan" (an influencer collaboration — a marketing shoot always has its plan): the plan it had lets go
    if (choice?.none && !W.isMarketingShootWork(b)) {
      if (shoot) await letGo(shoot, b, `Its work ${b.bookingNumber || ''} was set to no shoot plan — the plan no longer follows its day and artists`);
      if (b.shootId) await Booking.updateOne({ _id: b._id }, { $set: { shootId: null } });
      return null;
    }
    const picked = choice?.shoot ? idOf(choice.shoot) : '';
    if (shoot && picked && picked !== idOf(shoot)) {
      // linked to another plan: the old one lets go of the work
      await letGo(shoot, b, `Its work ${b.bookingNumber || ''} was linked to another plan`);
      shoot = null;
    }
    if (!shoot && picked) shoot = await MarketingShoot.findById(picked);
    let made = false;
    if (!shoot) {
      if (W.isDeadWork(b)) return null; // a work that is off gets no new plan
      // an influencer collaboration gets a plan only when one is asked for
      if (!W.isMarketingShootWork(b) && !choice?.make) {
        if (b.shootId) await Booking.updateOne({ _id: b._id }, { $set: { shootId: null } }); // its plan was deleted
        return null;
      }
      shoot = await makePlanFor(b, user);
      made = true;
      if (!shoot) return null;
    }
    if (idOf(shoot.bookingId) !== idOf(b)) {
      shoot.bookingId = b._id;
      log(shoot, `Linked to its work ${b.bookingNumber || ''}`);
      await quietly('talent', async () => {
        await shoot.save();
        await syncTalent(shoot._id);
      });
      shoot = (await MarketingShoot.findById(shoot._id)) ?? shoot;
    }
    if (idOf(b.shootId) !== idOf(shoot)) await Booking.updateOne({ _id: b._id }, { $set: { shootId: shoot._id } });
    await followWork(shoot, b, user, { made });
    return shoot._id;
  });

/**
 * Before a plan edit is saved (Shoot Planner): a plan linked to a live shoot work keeps its day, time and place; a shoot work that
 * already has another plan cannot be picked. → the message, or null
 */
export const checkShootEdit = async (shoot, fields) => {
  const target = fields.bookingId !== undefined ? fields.bookingId : shoot?.bookingId;
  if (target && idOf(target) !== idOf(shoot?.bookingId)) {
    const w = await Booking.findById(target).select('bookingNumber workType status shootId').lean();
    if (w && W.isShootWork(w) && w.shootId && idOf(w.shootId) !== idOf(shoot)) {
      const other = await MarketingShoot.findById(w.shootId).select('code title status').lean();
      if (other && other.status !== 'cancelled') return `Work ${w.bookingNumber || ''} already has its shoot plan ${W.planLabel(other)}.`;
    }
    return null;
  }
  if (!shoot?.bookingId) return null;
  const work = await Booking.findById(shoot.bookingId).select('bookingNumber workType status').lean();
  return W.lockedEditMessage(shoot, fields, work);
};

/** Cancel the work of a plan that was cancelled: its artists are freed (the allocation follows), the booking team is told. */
const cancelWorkOf = async (shoot, b, user) => {
  if (W.isDeadWork(b) || String(b.status ?? '').toLowerCase() === 'completed') return false;
  const now = new Date();
  const updated = await Booking.findOneAndUpdate(
    { _id: b._id, status: b.status },
    { $set: { status: 'cancelled', cancelledAt: now }, $push: { statusHistory: { status: 'cancelled', from: b.status ?? '', at: now, by: user?._id ?? null, byName: user?.name ?? '' } } },
    { new: true },
  ).lean();
  if (!updated) return false;
  invalidateSalesRules();
  await quietly('allocation', () => syncAllocationsForBooking(updated, { before: staffByUnit(b), user, source: 'manage' }));
  await MarketingShoot.updateOne({ _id: shoot._id }, { $push: { autoLog: { at: now, text: `Its work ${b.bookingNumber || ''} was cancelled with it`.slice(0, 200) } } });
  await quietly('notice', async () =>
    notify({
      // the sales leads, and whoever booked it
      recipients: [...(await getSalesLeadIds()), b.createdBy].filter(Boolean),
      type: NOTIFICATION_TYPES.SHOOT_WORK,
      title: `${W.workNoun(b)} was cancelled`,
      body: `${b.bookingNumber || 'A work'} · ${b.customerName || ''}: its shoot plan ${W.planLabel(shoot)} was cancelled in Marketing, so the work was cancelled too.`,
      bookingId: b._id,
      link: WORK_LINK(idOf(b)),
      createdBy: user?._id ?? null,
      excludeUserId: user?._id ?? null,
    }),
  );
  return true;
};

/**
 * After a plan is saved (Shoot Planner): the work it names points back (one it let go of no longer does); a marketing-shoot work's
 * day, time, place and artists are copied onto it; a plan just cancelled cancels its work.
 */
export const afterShootSaved = async (shootId, { oldBookingId = '', user = null, cancelled = false } = {}) =>
  quietly('link after a plan was saved', async () => {
    const shoot = await MarketingShoot.findById(shootId);
    if (!shoot) return;
    const now = idOf(shoot.bookingId);
    if (oldBookingId && String(oldBookingId) !== now) {
      await Booking.updateOne({ _id: oldBookingId, shootId: shoot._id }, { $set: { shootId: null } });
      const before = plain(shoot.crew);
      if (before.some((c) => c.fromWork)) {
        shoot.crew = before.filter((c) => !c.fromWork);
        await shoot.save();
      }
    }
    if (!now) return;
    const b = await Booking.findById(now).lean();
    if (!b || !W.isShootWork(b)) return;
    if (idOf(b.shootId) !== idOf(shoot)) await Booking.updateOne({ _id: b._id }, { $set: { shootId: shoot._id } });
    // a Marketing shoot's makeup booking: made, moved and cancelled by its shoot (services/shootMakeup.js) — here only its artists
    if (W.isMarketingShootWork(b)) {
      if (!W.isDeadWork(b)) await followWork(shoot, b, user);
      return;
    }
    if (cancelled && shoot.status === 'cancelled') {
      await cancelWorkOf(shoot, b, user);
      return;
    }
    await followWork(shoot, b, user);
  });

/**
 * The plans that follow a marketing-shoot work, brought up to date — artists are given on the allocation screens and a status can move
 * outside Manage Booking, so the Shoot Planner reads them again (a plan opened, and the portfolio automation's tick). [ids] = only these
 * plans. → how many changed
 */
export const followLinkedWorks = async ({ ids = null, user = null } = {}) =>
  (await quietly('follow linked works', async () => {
    const q = { bookingId: { $ne: null }, status: { $nin: ['completed', 'cancelled'] } };
    if (ids) q._id = { $in: ids };
    const plans = await MarketingShoot.find(q).limit(500);
    if (!plans.length) return 0;
    const works = new Map((await Booking.find({ _id: { $in: plans.map((p) => p.bookingId) }, workType: { $in: W.SHOOT_WORK_TYPES } }).lean()).map((b) => [idOf(b), b]));
    let changed = 0;
    for (const p of plans) {
      const b = works.get(idOf(p.bookingId));
      if (!b) continue;
      if (idOf(b.shootId) !== idOf(p)) {
        // the work names another plan (or none): only the plan it names follows it
        if (b.shootId) continue;
        await Booking.updateOne({ _id: b._id, shootId: null }, { $set: { shootId: p._id } });
      }
      if ((await followWork(p, b, user)).saved) changed += 1;
    }
    return changed;
  })) ?? 0;

/** A plan deleted: its work no longer names it — a Marketing shoot's makeup booking is cancelled with it. */
export const afterShootDeleted = async (shoot, user = null) =>
  quietly('unlink a deleted plan', async () => {
    if (!shoot?.bookingId) return;
    await afterMakeupShootDeleted(shoot, user);
    await Booking.updateOne({ _id: shoot.bookingId, shootId: shoot._id }, { $set: { shootId: null } });
  });

/** A work deleted: the plans that named it let go of it (their artists from the work leave the crew). */
export const afterWorkDeleted = async (booking) =>
  quietly('unlink a deleted work', async () => {
    const plans = await MarketingShoot.find({ bookingId: booking._id });
    for (const s of plans) {
      s.bookingId = null;
      s.crew = plain(s.crew).filter((c) => !c.fromWork);
      // a Marketing shoot's makeup booking deleted: its Makeup is off (turn it on to book again)
      if (W.isMarketingShootWork(booking) && s.makeup?.needed) s.makeup.needed = false;
      log(s, `Its ${W.isMarketingShootWork(booking) ? 'makeup booking' : 'work'} ${booking.bookingNumber || ''} was deleted`);
      await s.save();
    }
  });
