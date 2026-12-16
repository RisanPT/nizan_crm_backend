/**
 * One-time fix for the booking form after it moved from "one form per booking"
 * (first version, 2026-12-07) to "one form per lead" (2026-12-08).
 *
 * The first version created a UNIQUE index on BookingForm.booking. New forms
 * are made before any booking exists (booking = null), so the second new form
 * hits that index and "Save quote to lead" fails. Mongoose never drops old
 * indexes by itself.
 *
 * This script:
 *   • lists the bookingforms indexes;
 *   • drops "booking_1" if it is unique (the new model re-creates it, non-unique);
 *   • lists old first-version forms (no lead) — they are unused; with
 *     --delete-old they are deleted (a JSON backup is written first).
 *
 * DRY RUN by default — reads only, changes nothing.
 *
 * Usage:
 *   node scripts/fixBookingFormIndexes.js                      # dry run
 *   node scripts/fixBookingFormIndexes.js --apply              # drop the old index
 *   node scripts/fixBookingFormIndexes.js --apply --delete-old # also delete old forms
 */
import 'dotenv/config';
import fs from 'fs';
import mongoose from 'mongoose';
import BookingForm from '../models/BookingForm.js';

const APPLY = process.argv.includes('--apply');
const DELETE_OLD = process.argv.includes('--delete-old');

const run = async () => {
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
  if (!uri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }
  await mongoose.connect(uri, { autoIndex: false });
  const dbName = mongoose.connection.db.databaseName;
  console.log(`Connected to "${dbName}". Mode: ${APPLY ? 'APPLY (writing)' : 'DRY RUN (no writes)'}\n`);

  const coll = BookingForm.collection;
  const indexes = await coll.indexes().catch(() => []);
  console.log('Indexes on bookingforms:');
  for (const i of indexes) console.log(`  ${i.name}  ${JSON.stringify(i.key)}${i.unique ? '  UNIQUE' : ''}`);

  const stale = indexes.find((i) => i.name === 'booking_1' && i.unique);
  if (!stale) {
    console.log('\nNo old unique "booking_1" index — nothing to drop.');
  } else if (APPLY) {
    await coll.dropIndex('booking_1');
    await coll.createIndex({ booking: 1 }); // as the current model has it (non-unique)
    console.log('\nDropped the old UNIQUE "booking_1" index and re-created it non-unique.');
  } else {
    console.log('\nWould drop the old UNIQUE "booking_1" index (run with --apply).');
  }

  const old = await coll.find({ $or: [{ lead: { $exists: false } }, { lead: null }] }).toArray();
  console.log(`\nOld first-version forms (no lead): ${old.length}`);
  for (const f of old) console.log(`  ${f._id}  status=${f.status}  booking=${f.booking ?? ''}  created=${f.createdAt?.toISOString?.() ?? ''}`);
  if (old.length && APPLY && DELETE_OLD) {
    const file = `bookingforms-old-backup-${Date.now()}.json`;
    fs.writeFileSync(file, JSON.stringify(old, null, 2));
    const r = await coll.deleteMany({ _id: { $in: old.map((f) => f._id) } });
    console.log(`Backed up to ${file} and deleted ${r.deletedCount}.`);
  } else if (old.length) {
    console.log('  (kept — add --apply --delete-old to delete them after a JSON backup)');
  }

  if (APPLY && !indexes.some((i) => i.name === 'lead_1')) {
    try {
      await coll.createIndex({ lead: 1 }, { unique: true });
      console.log('\nCreated the unique "lead_1" index.');
    } catch (e) {
      console.log(`\nCould not create the unique "lead_1" index yet: ${e.message}`);
    }
  }

  await mongoose.disconnect();
};

run().catch(async (e) => {
  console.error(e);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
