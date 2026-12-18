// A Marketing shoot's MAKEUP (2026-12-17): one shoot, run from Marketing → Shoot Planner. Its Makeup part (needed, packages, district,
// times) books the artists: the server makes the makeup booking (a work of type "Marketing shoot" — ₹0, its packages' price as the value
// given) and keeps it in step with the shoot — its day, time, place, packages and name ("SH-0042 · Saree editorial"). The booking is what
// operations run on (artist allocation by the Artist Head, vehicle, artist pay, Work Profit); Manage Booking keeps the parts the shoot
// decides locked (utils/shootWork.js shootOwnedEditMessage). Makeup turned off, or the shoot cancelled or deleted → the booking is
// cancelled and its artists freed. The rules are in utils/shootWork.js. Nothing here ever fails the save that called it.
import Booking from '../models/Booking.js';
import MarketingShoot from '../models/MarketingShoot.js';
import ServicePackage from '../models/Package.js';
import District from '../models/District.js';
import User from '../models/User.js';
import { notify, NOTIFICATION_TYPES, getSalesLeadIds } from '../utils/notify.js';
import * as W from '../utils/shootWork.js';
import { priceForLocation } from '../utils/websitePublic.js';
import { creationAudit } from '../utils/crmBookingAudit.js';
import { invalidateSalesRules } from '../utils/salesRules.js';
import { staffByUnit } from '../utils/bookingStaff.js';
import { autoAllocateBooking, syncAllocationsForBooking } from './artistAllocation.js';
import { geographyOf } from './geographySnapshot.js';
import { ensureShootCode } from './shootDropbox.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const WORK_LINK = (id) => `/booking/manage/${id}`;
const IST = 5.5 * 3600 * 1000;
const plain = (list) => (list ?? []).map((x) => (x?.toObject ? x.toObject() : x));
const quietly = async (what, fn) => {
  try {
    return await fn();
  } catch (e) {
    console.error(`shoot makeup: ${what} failed:`, e.message);
    return null;
  }
};

/** A day + HH:mm in India → the moment. */
const istAt = (day, time) => {
  const [y, m, d] = day.split('-').map(Number);
  const [h, mi] = (time || '09:00').split(':').map(Number);
  return new Date(Date.UTC(y, m - 1, d, h, mi) - IST);
};
/** The booking's own date (the server's midnight of that day — as every booking's bookingDate). */
const dateOnly = (day) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d);
};

/** Who allocates artists and runs the bookings: the sales leads and the Artist Heads (by role or flag — utils/allocationAccess.js). */
const bookingTeam = async () => {
  const heads = await User.find({ active: { $ne: false }, $or: [{ role: 'artist_head' }, { artistHead: true }] }).select('_id').lean();
  return [...new Set([...(await getSalesLeadIds()), ...heads.map((u) => u._id)].map(String))];
};
const tellTeam = (b, title, body, user) =>
  quietly('notice', async () =>
    notify({
      recipients: await bookingTeam(),
      type: NOTIFICATION_TYPES.SHOOT_WORK,
      title,
      body,
      bookingId: b._id,
      link: WORK_LINK(idOf(b)),
      createdBy: user?._id ?? null,
      excludeUserId: user?._id ?? null,
    }),
  );

/**
 * The checks on a shoot's Makeup part before it is saved: the packages and district exist; a shoot that covers another work (a bride's,
 * an influencer's) has no makeup of its own — that work is its makeup. [raw] = req.body.makeup; [bookingId] = the work the shoot will
 * cover. → { ok, value (undefined = not sent), message }
 */
export const checkMakeup = async (raw, { bookingId = null } = {}) => {
  const v = W.makeupInput(raw);
  if (v.error) return { ok: false, message: v.error };
  if (!v.value) return { ok: true, value: undefined };
  const m = v.value;
  if (m.packageIds.length) {
    const found = await ServicePackage.countDocuments({ _id: { $in: m.packageIds } });
    if (found !== m.packageIds.length) return { ok: false, message: 'A makeup package was not found.' };
  }
  if (m.districtId && !(await District.exists({ _id: m.districtId }))) return { ok: false, message: 'That district was not found.' };
  if (m.needed && bookingId) {
    const w = await Booking.findById(bookingId).select('bookingNumber workType status').lean();
    if (w && !W.isMarketingShootWork(w) && !W.isDeadWork(w)) {
      return { ok: false, message: `This shoot covers work ${w.bookingNumber || ''} — that booking is its makeup. Turn Makeup off, or stop covering that work.`.replace('  ', ' ') };
    }
  }
  return { ok: true, value: m };
};

/** The makeup booking's day, time, place, packages and name as the shoot says → the fields to set (and the value given). */
const fieldsFromShoot = async (shoot, existing = null) => {
  const m = shoot.makeup ?? {};
  const day = shoot.shootDate;
  const { start, end } = W.makeupTimes(shoot);
  const packages = new Map((await ServicePackage.find({ _id: { $in: m.packageIds ?? [] } }).select('name price regionPrices districtPrices').lean()).map((p) => [idOf(p), p]));
  const district = m.districtId ? await District.findById(m.districtId).populate('region', 'name').lean() : null;
  const districtId = district ? district._id : null;
  const regionId = district?.region?._id ?? district?.region ?? null;
  // the same package keeps its line (its artists, notes); lines without a package (an old booking) stay
  const old = new Map(plain(existing?.bookingItems).filter((i) => i.packageId).map((i) => [idOf(i.packageId), i]));
  const loose = plain(existing?.bookingItems).filter((i) => !i.packageId);
  const ids = (m.packageIds ?? []).map(idOf).filter((id) => packages.has(id));
  let value = 0;
  const items = ids.map((id) => {
    const p = packages.get(id);
    value += priceForLocation(p, { districtId, regionId });
    const was = old.get(id) ?? {};
    return {
      ...was,
      packageId: p._id,
      service: p.name,
      selectedDates: [day],
      totalPrice: 0,
      advanceAmount: 0,
      startTime: start,
      endTime: end,
      timeNotFixed: !start,
      districtId: districtId ? String(districtId) : '',
      regionId: regionId ? String(regionId) : '',
      assignedStaff: was.assignedStaff ?? [],
      addons: [],
    };
  });
  for (const i of loose) items.push({ ...i, selectedDates: [day], startTime: start, endTime: end, totalPrice: 0, advanceAmount: 0 });
  const address = String(shoot.location ?? '').replace(/\s+/g, ' ').trim();
  return {
    customerName: W.makeupBookingName(shoot),
    service: [...new Set(items.map((i) => i.service).filter(Boolean))].join(' + ') || 'Marketing shoot makeup',
    packageId: items[0]?.packageId ?? null,
    bookingItems: items,
    selectedDates: [day],
    bookingDate: dateOnly(day),
    serviceStart: istAt(day, start || '09:00'),
    serviceEnd: istAt(day, end || '10:00'),
    address,
    pincode: m.pincode ?? '',
    mapUrl: String(shoot.logistics?.mapUrl ?? '').trim(),
    districtId,
    regionId,
    district: district?.name ?? '',
    region: district?.region?.name ?? '',
    workType: 'marketing_shoot',
    valueGiven: Math.round(value),
    totalPrice: 0,
    advanceAmount: 0,
    discountAmount: 0,
    discountValue: 0,
    addons: [],
    shootId: shoot._id,
    staffInstructions: `Marketing shoot ${W.makeupBookingName(shoot)} — run from Marketing → Shoot Planner.`.slice(0, 500),
  };
};

/** A new makeup booking for the shoot: made, its artists offered (allocation), the booking team told. → the booking (lean) */
const makeBooking = async (shoot, user) => {
  const f = await fieldsFromShoot(shoot);
  const venueGeo = await quietly('geography', () => geographyOf({ pincode: f.pincode, address: f.address, mapUrl: f.mapUrl }));
  const b = await Booking.create({
    ...f,
    ...(venueGeo ? { venueGeo } : {}),
    phone: '',
    email: '',
    status: 'confirmed',
    tripStatus: 'unassigned',
    createdBy: user?._id ?? null,
    createdByName: String(user?.name ?? '').trim(),
    ...creationAudit({ status: 'confirmed', user }),
  });
  invalidateSalesRules();
  await quietly('allocation', () => syncAllocationsForBooking(b.toObject(), { user, source: 'create' }));
  await quietly('auto allocation', () => autoAllocateBooking(b.toObject(), { user, source: 'create' }));
  const { start, end } = W.makeupTimes(shoot);
  await tellTeam(
    b,
    'A Marketing shoot needs makeup artists',
    `${f.customerName} · ${shoot.shootDate}${start ? ` · ${start}–${end}` : ''} · ${f.service}: work ${b.bookingNumber || ''} was made from Marketing → Shoot Planner. Assign its artists.`.replace('  ', ' '),
    user,
  );
  return b.toObject();
};

/** What a makeup booking's shoot decides, as one comparable value. */
const owned = (x) =>
  JSON.stringify({
    name: x.customerName ?? '',
    service: x.service ?? '',
    days: (x.selectedDates ?? []).join(),
    start: x.serviceStart ? new Date(x.serviceStart).getTime() : 0,
    end: x.serviceEnd ? new Date(x.serviceEnd).getTime() : 0,
    place: [x.address ?? '', x.pincode ?? '', x.mapUrl ?? ''],
    area: [idOf(x.districtId), idOf(x.regionId), x.district ?? '', x.region ?? ''],
    value: x.valueGiven ?? 0,
    shoot: idOf(x.shootId),
    type: x.workType ?? '',
    items: plain(x.bookingItems).map((i) => [idOf(i.packageId), i.service ?? '', i.startTime ?? '', i.endTime ?? '', (i.selectedDates ?? []).join(), i.districtId ?? ''].join('/')),
  });

/** The makeup booking brought in step with its shoot (day, time, place, packages, name). → what changed for people ('' = nothing) */
const updateBooking = async (shoot, bookingId, user) => {
  const doc = await Booking.findById(bookingId);
  if (!doc) return '';
  const before = doc.toObject();
  const f = await fieldsFromShoot(shoot, before);
  const changed = owned(before) !== owned({ ...before, ...f });
  if (!changed) return '';
  const dayMoved = (before.selectedDates ?? []).join() !== f.selectedDates.join();
  const timeMoved = new Date(before.serviceStart).getTime() !== f.serviceStart.getTime() || new Date(before.serviceEnd).getTime() !== f.serviceEnd.getTime();
  const packs = (items) => plain(items).map((i) => idOf(i.packageId)).join();
  const itemsChanged = packs(before.bookingItems) !== packs(f.bookingItems);
  const placeMoved = before.address !== f.address || before.pincode !== f.pincode || before.mapUrl !== f.mapUrl;
  Object.assign(doc, f);
  if (placeMoved) {
    const venueGeo = await quietly('geography', () => geographyOf({ pincode: f.pincode, address: f.address, mapUrl: f.mapUrl }));
    doc.venueGeo = venueGeo ?? undefined;
  }
  const saved = await doc.save();
  await quietly('allocation', () => syncAllocationsForBooking(saved.toObject(), { before: staffByUnit(before), user, source: 'manage' }));
  const what = [dayMoved ? `moved to ${shoot.shootDate}` : '', timeMoved ? `now ${W.makeupTimes(shoot).start}–${W.makeupTimes(shoot).end}` : '', itemsChanged && !dayMoved && !timeMoved ? 'its packages changed' : '', placeMoved ? 'its place changed' : '']
    .filter(Boolean)
    .join(', ');
  if (what) await tellTeam(saved, 'A Marketing shoot\'s makeup changed', `${f.customerName} (work ${saved.bookingNumber || ''}): ${what}. Check its artists.`, user);
  return what;
};

/** The makeup booking cancelled (makeup turned off, the shoot cancelled or deleted): its artists freed, the booking team told. */
export const cancelMakeupBooking = async (shoot, b, user, reason) => {
  if (!b || W.isDeadWork(b) || String(b.status ?? '').toLowerCase() === 'completed') return false;
  const now = new Date();
  const updated = await Booking.findOneAndUpdate(
    { _id: b._id, status: b.status },
    { $set: { status: 'cancelled', cancelledAt: now }, $push: { statusHistory: { status: 'cancelled', from: String(b.status ?? '').toLowerCase(), at: now, by: user?._id ?? null, byName: String(user?.name ?? '').trim() } } },
    { new: true },
  ).lean();
  if (!updated) return false;
  invalidateSalesRules();
  await quietly('allocation', () => syncAllocationsForBooking(updated, { before: staffByUnit(b), user, source: 'manage' }));
  await tellTeam(updated, 'A Marketing shoot\'s makeup was cancelled', `${b.customerName || 'A Marketing shoot'} (work ${b.bookingNumber || ''}): ${reason}, so its makeup booking was cancelled and its artists are free.`, user);
  return true;
};

/**
 * After a shoot is saved (or its makeup changed): its makeup booking made, kept in step, or cancelled — makeupStep decides. The shoot
 * names the booking (bookingId) while it is on; a cancelled one is let go (it keeps naming the shoot, for the record).
 * → { step, bookingId }
 */
export const syncShootMakeup = async (shootId, { user = null } = {}) =>
  (await quietly('sync', async () => {
    let shoot = await MarketingShoot.findById(shootId).lean();
    if (!shoot) return { step: 'none', bookingId: null };
    const b = shoot.bookingId ? await Booking.findById(shoot.bookingId).lean() : null;
    const step = W.makeupStep(shoot, b);
    if (step === 'none') return { step, bookingId: shoot.bookingId ?? null };
    if (step === 'cancel') {
      const reason = shoot.status === 'cancelled' ? 'its shoot was cancelled in Marketing' : 'Makeup was turned off on its shoot';
      await cancelMakeupBooking(shoot, b, user, reason);
      await MarketingShoot.updateOne(
        { _id: shoot._id },
        { $set: { bookingId: null, crew: plain(shoot.crew).filter((c) => !c.fromWork) }, $push: { autoLog: { at: new Date(), text: `Makeup booking ${b.bookingNumber || ''} cancelled — ${shoot.status === 'cancelled' ? 'the shoot was cancelled' : 'Makeup turned off'}`.slice(0, 200) } } },
      );
      return { step, bookingId: null };
    }
    if (!shoot.code) shoot = { ...shoot, code: await ensureShootCode(shoot) };
    if (step === 'update') {
      await updateBooking(shoot, b._id, user);
      return { step, bookingId: b._id };
    }
    const made = await makeBooking(shoot, user);
    // the shoot names its booking only if nobody linked another meanwhile; the booking was made naming the shoot
    const r = await MarketingShoot.updateOne(
      { _id: shoot._id, bookingId: shoot.bookingId ?? null },
      { $set: { bookingId: made._id }, $push: { autoLog: { at: new Date(), text: `Makeup booked — work ${made.bookingNumber || ''} for the Artist Head to staff`.slice(0, 200) } } },
    );
    if (!r.modifiedCount) {
      await cancelMakeupBooking(shoot, made, user, 'its shoot was changed at the same moment');
      return { step: 'none', bookingId: null };
    }
    return { step, bookingId: made._id };
  })) ?? { step: 'none', bookingId: null };

/** A shoot deleted: its makeup booking (if on) is cancelled and no longer names it. */
export const afterMakeupShootDeleted = async (shoot, user = null) =>
  quietly('deleted shoot', async () => {
    if (!shoot?.bookingId) return;
    const b = await Booking.findById(shoot.bookingId).lean();
    if (!b || !W.isMarketingShootWork(b)) return;
    await cancelMakeupBooking(shoot, b, user, 'its shoot was deleted in Marketing');
    await Booking.updateOne({ _id: b._id, shootId: shoot._id }, { $set: { shootId: null } });
  });

/** The makeup booking cancelled or deleted OUTSIDE its shoot: the shoot lets it go and its Makeup is off (turn it on to book again). */
export const makeupLostByShoot = async (shoot, b, why) => {
  await MarketingShoot.updateOne(
    { _id: shoot._id, bookingId: b._id },
    {
      $set: { bookingId: null, 'makeup.needed': false, crew: plain(shoot.crew).filter((c) => !c.fromWork) },
      $push: { autoLog: { at: new Date(), text: `Its makeup booking ${b.bookingNumber || ''} was ${why} — Makeup is off; turn it on to book again`.slice(0, 200) } },
    },
  );
};
