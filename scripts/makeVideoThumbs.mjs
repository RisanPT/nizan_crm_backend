#!/usr/bin/env node
// ONE-TIME (safe to run again): give the Artist Gallery's Dropbox videos added before 2026-12-03 their own picture — a frame about a
// second in, grabbed with ffmpeg and kept in Cloudinary (services/videoThumbs.js). Videos added from now on get theirs by themselves.
//
//   node scripts/makeVideoThumbs.mjs              # dry run: which videos have no picture, nothing written
//   node scripts/makeVideoThumbs.mjs --apply      # make them, one at a time
import 'dotenv/config';
import mongoose from 'mongoose';
import PortfolioItem from '../models/PortfolioItem.js';
import { makeVideoThumb } from '../services/videoThumbs.js';

const APPLY = process.argv.includes('--apply');
const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
if (!uri) {
  console.error('MONGO_URI is not set. Aborting.');
  process.exit(1);
}
await mongoose.connect(uri);
console.log(`Connected. Mode: ${APPLY ? 'APPLY (writing)' : 'DRY RUN (nothing is written)'}\n`);

const videos = await PortfolioItem.find({ status: 'published', mediaType: 'video', portfolioThumbUrl: { $in: ['', null] } })
  .select('link fileUrl fileName title mediaType portfolioThumbUrl')
  .sort({ createdAt: 1 })
  .lean();
console.log(`Videos without a picture: ${videos.length}`);
for (const v of videos) console.log(`  ${v._id}  ${v.title ? `"${v.title}" ` : ''}${v.fileName}`);
if (!APPLY) {
  if (videos.length) console.log('\nRun again with --apply to make their pictures.');
  await mongoose.disconnect();
  process.exit(0);
}

let made = 0;
for (const v of videos) {
  try {
    const url = await makeVideoThumb(v);
    if (url) made += 1;
    console.log(`  ${url ? 'made' : 'skipped'}  ${v.fileName}`);
  } catch (err) {
    console.log(`  FAILED ${v.fileName}: ${err?.message ?? err}`);
  }
}
console.log(`\nPictures made: ${made} of ${videos.length}`);
await mongoose.disconnect();
