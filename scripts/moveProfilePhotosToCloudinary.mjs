#!/usr/bin/env node
// ONE-TIME (safe to run again): moves the profile photos artists set while they were kept in the company Dropbox (2026-12-11 to
// 2026-12-21) into Cloudinary, where a new one goes now — services/profilePhotoMove.js says exactly what is and is not touched.
//
//   node scripts/moveProfilePhotosToCloudinary.mjs                 # dry run: lists them, writes nothing
//   node scripts/moveProfilePhotosToCloudinary.mjs --apply         # moves them
//   add --live to write to a database that is not on this machine (the dry run never needs it)
//
// Run it on the server, from the backend folder, AFTER the backend that keeps new photos in Cloudinary is live (its .env has the
// database, Dropbox and Cloudinary settings). Each artist's photo address changes to a Cloudinary one; the app shows the new one
// the next time it loads her profile.
import 'dotenv/config';
import mongoose from 'mongoose';
import { dropboxEnabled } from '../services/dropbox.js';
import { moveProfilePhotos, planProfilePhotoMove } from '../services/profilePhotoMove.js';

const APPLY = process.argv.includes('--apply');
const LIVE = process.argv.includes('--live');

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

try {
  const plan = await planProfilePhotoMove();
  console.log(`To move into Cloudinary: ${plan.toMove.length}`);
  for (const { employee } of plan.toMove) console.log(`  · ${employee.name}`);
  console.log(`Left as they are (a Dropbox photo no longer on her profile): ${plan.notShown.length}`);
  for (const { employee, photo, why } of plan.notShown) console.log(`  · ${employee?.name ?? String(photo.employeeId)} — ${why}`);
  console.log(`Moved before, Dropbox file still to remove: ${plan.leftovers.length}`);
  console.log(`Already only in Cloudinary: ${plan.inCloudinary}\n`);

  if (!APPLY) {
    console.log('Dry run — nothing was changed. Add --apply to move them.');
  } else if (!plan.toMove.length && !plan.leftovers.length) {
    console.log('Nothing to move.');
  } else if (!dropboxEnabled()) {
    console.error('Dropbox is not connected in this .env — the photos cannot be read from it. Nothing was changed.');
    process.exitCode = 1;
  } else {
    const r = await moveProfilePhotos({ log: (line) => console.log(line) });
    console.log(`\nMoved: ${r.moved.length} · failed: ${r.failed.length} · changed meanwhile (left as they are): ${r.changed.length}`);
    if (r.leftoversRemoved) console.log(`Dropbox files of earlier moves removed: ${r.leftoversRemoved}`);
    if (r.dropboxLeft) console.log(`Dropbox files still to remove: ${r.dropboxLeft} — run it again to remove them.`);
    if (r.failed.length) {
      console.log('Failed (their photo is unchanged — run it again):');
      for (const f of r.failed) console.log(`  · ${f.name}: ${f.why}`);
      process.exitCode = 1;
    }
  }
} finally {
  await mongoose.disconnect();
}
