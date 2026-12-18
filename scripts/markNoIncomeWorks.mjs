#!/usr/bin/env node
// ONE-TIME (safe to run again): the influencer works booked BEFORE the work type existed (2026-12-17, utils/workType.js) were
// entered as normal sales — a package price (often discounted to nothing), an advance, counted in Bookings and Sales Targets. This
// lists them and, when told to, makes them no-income works: work type "Influencer collaboration", the package price kept as the
// value given, and price / advance / discount set to 0 (out of sales; no dues, invoice or sales voucher).
//
//   MONGO_URI=… node scripts/markNoIncomeWorks.mjs                        # dry run: lists them, writes nothing
//   MONGO_URI=… node scripts/markNoIncomeWorks.mjs --apply                # marks group A only
//   MONGO_URI=… node scripts/markNoIncomeWorks.mjs --apply --ids=<id>,<id> # also marks those group-B works (after checking each)
//   add --live to write to a database that is not on this machine (the dry run never needs it)
//
// The works are the live bookings that look like influencer works (utils/bookingIntel.js isInfluencerBooking: the Influencer tick, or
// the word "influencer" in the name / service / remarks) and are still client works:
//   A  charged nothing already (price − discount = 0) and nothing received → marked by --apply
//   B  has a price but nothing received → listed; marked only when its id is given in --ids (a person decides: free, or a sale?)
//   C  money received → a paid booking (a reduced-price influencer is a client with a discount): never changed
// "Received" = the advance (unless still waiting for Accounts or rejected) + what was collected — the invoice rule.
// A marked work's sales voucher and advance receipt are removed from the books — except in a month Accounts has closed, which
// keeps its vouchers as they are (services/posting.js).
import 'dotenv/config';
import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import { isInfluencerBooking } from '../utils/bookingIntel.js';
import { isNonPayingWork } from '../utils/workType.js';
import { postDoc, safePost } from '../services/posting.js';

const APPLY = process.argv.includes('--apply');
const LIVE = process.argv.includes('--live');
const IDS = new Set(
  (process.argv.find((a) => a.startsWith('--ids=')) ?? '')
    .slice('--ids='.length)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
);
const DEAD = ['cancelled', 'canceled', 'rejected', 'lost', 'draft'];
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const money = (n) => `₹${round2(n).toLocaleString('en-IN')}`;

const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
if (!uri) {
  console.error('MONGO_URI is not set. Aborting.');
  process.exit(1);
}
const local = /^mongodb(\+srv)?:\/\/([^@/]*@)?(127\.0\.0\.1|localhost)(:\d+)?\//i.test(uri);
if (APPLY && !local && !LIVE) {
  console.error('This database is not on this machine. Run the dry run first; add --live to write to it.');
  process.exit(1);
}

await mongoose.connect(uri);
console.log(`Connected (${local ? 'this machine' : 'remote'}). Mode: ${APPLY ? 'APPLY' : 'DRY RUN (nothing is written)'}\n`);

const rows = await Booking.find({
  status: { $nin: DEAD },
  workType: { $nin: ['influencer', 'marketing_shoot', 'complimentary'] },
  $or: [
    { influencerWork: true },
    { customerName: /influencer/i },
    { service: /influencer/i },
    { internalRemarks: /influencer/i },
    { 'bookingItems.service': /influencer/i },
    { 'bookingItems.internalRemarks': /influencer/i },
  ],
})
  .select('bookingNumber customerName service status bookingDate createdAt totalPrice discountAmount advanceAmount advanceStatus collectedAmount influencerWork internalRemarks bookingItems workType')
  .sort({ bookingDate: 1 })
  .lean();

const received = (b) =>
  round2((['pending', 'rejected'].includes(b.advanceStatus || '') ? 0 : Number(b.advanceAmount) || 0) + (Number(b.collectedAmount) || 0));
const groupOf = (b) => {
  if (received(b) > 0) return 'C';
  return round2((Number(b.totalPrice) || 0) - (Number(b.discountAmount) || 0)) <= 0 ? 'A' : 'B';
};

const works = rows.filter((b) => isInfluencerBooking(b) && !isNonPayingWork(b)).map((b) => ({ b, group: groupOf(b) }));
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '—');
const GROUPS = {
  A: 'A · charged nothing, nothing received — marked by --apply',
  B: 'B · has a price, nothing received — mark only with --ids',
  C: 'C · money received — a paid booking, never changed',
};
for (const g of ['A', 'B', 'C']) {
  const list = works.filter((w) => w.group === g);
  console.log(`${GROUPS[g]}: ${list.length}`);
  for (const { b } of list) {
    console.log(
      `  ${String(b._id)}  ${b.bookingNumber || '—'}  event ${day(b.bookingDate)}  ${String(b.customerName || '').slice(0, 28)}  · ${String(b.service || '').slice(0, 30)}` +
        `  · price ${money(b.totalPrice)} − discount ${money(b.discountAmount)} · advance ${money(b.advanceAmount)}${b.advanceStatus ? ` (${b.advanceStatus})` : ''} · collected ${money(b.collectedAmount)}`,
    );
  }
  console.log('');
}

const unknown = [...IDS].filter((id) => !works.some((w) => String(w.b._id) === id && w.group === 'B'));
if (unknown.length) console.log(`Not marked (not a group-B work in this list): ${unknown.join(', ')}\n`);

const toMark = works.filter((w) => w.group === 'A' || (w.group === 'B' && IDS.has(String(w.b._id))));
console.log(`${APPLY ? 'Marking' : 'Would mark'} ${toMark.length} work(s) as "Influencer collaboration" (no income).`);
if (!APPLY) {
  await mongoose.disconnect();
  process.exit(0);
}

let done = 0;
for (const { b } of toMark) {
  const valueGiven = round2(Math.max(0, Number(b.totalPrice) || 0));
  const set = {
    workType: 'influencer',
    influencerWork: true,
    valueGiven,
    totalPrice: 0,
    advanceAmount: 0,
    discountAmount: 0,
    discountValue: 0,
    ...(b.advanceStatus === 'pending' ? { advanceStatus: '' } : {}),
  };
  if ((b.bookingItems ?? []).length) {
    set['bookingItems.$[].totalPrice'] = 0;
    set['bookingItems.$[].advanceAmount'] = 0;
  }
  // only while it is still the same client work (a person may have changed it since the list was read)
  const r = await Booking.updateOne({ _id: b._id, workType: { $nin: ['influencer', 'marketing_shoot', 'complimentary'] } }, { $set: set });
  if (!r.modifiedCount) continue;
  done += 1;
  // the sales voucher and the advance receipt go (open period only — services/posting.js keeps a locked month as it is)
  const fresh = await Booking.findById(b._id).lean();
  await safePost(() => postDoc('Booking', fresh));
  await safePost(() => postDoc('BookingAdvance', fresh));
  console.log(`  ✓ ${b.bookingNumber || b._id} — value given ${money(valueGiven)}`);
}
console.log(`\nMarked ${done} work(s).`);
await mongoose.disconnect();
