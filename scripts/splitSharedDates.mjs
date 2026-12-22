// Give each date of ONE booking whose dates share one record its own package line (utils/splitSharedDates.js), so each date keeps its
// own time, team, status, outfit, map and notes. The bill stays the same (checked before writing). Writes only bookingItems + addons.
//
//   node scripts/splitSharedDates.mjs --booking 2607104157                  dry run: prints the lines it would write
//   node scripts/splitSharedDates.mjs --booking 2607104157 --apply          writes (on this machine's database)
//   add --live to write to a database that is not on this machine
import 'dotenv/config';
import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import { billedTotal, splitSharedDates } from '../utils/splitSharedDates.js';

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const APPLY = process.argv.includes('--apply');
const LIVE = process.argv.includes('--live');
const number = String(arg('--booking') ?? '').trim();
if (!/^\w+$/.test(number)) {
  console.error('Give the booking number: --booking <number>');
  process.exit(1);
}
const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
if (!uri) {
  console.error('MONGO_URI is not set. Aborting.');
  process.exit(1);
}
const local = /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(uri);
if (APPLY && !local && !LIVE) {
  console.error('This database is not on this machine. Run the dry run first; add --live to write to it.');
  process.exit(1);
}

await mongoose.connect(uri);
try {
  const b = await Booking.findOne({ bookingNumber: number }).lean();
  if (!b) {
    console.log(`No booking ${number}.`);
    process.exit(0);
  }
  const next = splitSharedDates(b);
  console.log(`${b.bookingNumber} · ${b.customerName} · ${b.status} · updated ${new Date(b.updatedAt).toISOString()}`);
  if (!next) {
    console.log('Each date already has its own line — nothing to do.');
    process.exit(0);
  }
  const before = billedTotal(b);
  const after = billedTotal({ ...b, ...next });
  next.bookingItems.forEach((it, i) => {
    const team = (it.assignedStaff ?? []).map((s) => s.artistName || s.role).join(', ');
    console.log(
      `  line ${i + 1}: ${it.selectedDates[0]} · ${it.service} · ${it.eventSlot || '-'} · ${it.startTime || '-'}–${it.endTime || '-'} · ` +
        `₹${it.totalPrice} (adv ₹${it.advanceAmount})${it.packageId ? ' package' : ' custom'} · add-ons ${it.addons.length} · ` +
        `map ${it.mapUrl ? 'yes' : 'no'} · team: ${team || '-'}`,
    );
  });
  console.log(`  bill before ₹${before} · after ₹${after} · advance ₹${b.advanceAmount}`);
  if (Math.abs(before - after) > 0.5) {
    console.error('The bill would change — not writing.');
    process.exit(1);
  }
  if (!APPLY) {
    console.log('Dry run — add --apply to write.');
    process.exit(0);
  }
  // only if nobody saved the booking since it was read
  const res = await Booking.updateOne(
    { _id: b._id, updatedAt: b.updatedAt },
    { $set: { bookingItems: next.bookingItems, addons: next.addons } },
  );
  console.log(res.modifiedCount === 1 ? 'Written.' : 'Not written: the booking was saved meanwhile — run it again.');
} finally {
  await mongoose.disconnect();
}
