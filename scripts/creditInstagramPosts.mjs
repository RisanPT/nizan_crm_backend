#!/usr/bin/env node
// ONE-TIME (safe to run again): credit the posts already in the Socials module to the artists whose work they are — the artists'
// portfolio (utils/postCredit.js has the rules: the post's work, else the @handles in its caption; Marketing's own credits are never
// touched). New posts are credited by themselves from now on (every Instagram sync, every post edit).
//
//   node scripts/creditInstagramPosts.mjs              # dry run: what would change, nothing written
//   node scripts/creditInstagramPosts.mjs --apply      # write the credits, then keep the credited posts' pictures
//
// Pictures: Instagram's picture links expire, so a credited post's picture is copied once into Cloudinary. For a post whose saved link
// has expired, a fresh one is asked from Instagram first (only when the Meta keys are on this server).
import 'dotenv/config';
import mongoose from 'mongoose';
import ContentItem from '../models/ContentItem.js';
import { planCredits, recreditPosts } from '../services/postCredit.js';
import { keepPictures } from '../services/portfolioThumbs.js';
import { igConfig } from '../utils/metaIg.js';
import { graphGet } from '../services/metaGraph.js';
import { pictureOf, mediaTypeOf } from '../utils/postCredit.js';

const APPLY = process.argv.includes('--apply');
const BATCH = 1000;

const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
if (!uri) {
  console.error('MONGO_URI is not set. Aborting.');
  process.exit(1);
}
await mongoose.connect(uri);
console.log(`Connected. Mode: ${APPLY ? 'APPLY (writing)' : 'DRY RUN (nothing is written)'}\n`);

const total = await ContentItem.countDocuments({ creditSource: { $ne: 'manual' } });
const bySource = { work: 0, caption: 0, '': 0 };
const samples = [];
let checked = 0;
let changed = 0;
for (let skip = 0; skip < total; skip += BATCH) {
  if (APPLY) {
    const r = await recreditPosts({}, { limit: BATCH, skip });
    checked += r.checked;
    changed += r.changed;
  } else {
    const r = await planCredits({}, { limit: BATCH, skip });
    checked += r.checked;
    changed += r.changes.length;
    for (const { post, next } of r.changes) {
      bySource[next.creditSource] = (bySource[next.creditSource] ?? 0) + 1;
      if (samples.length < 15) samples.push(`  "${String(post.title).slice(0, 50)}" → ${next.creditSource || 'nobody'} (${next.artistIds.length} artist${next.artistIds.length === 1 ? '' : 's'})`);
    }
  }
}
console.log(`Posts checked: ${checked} (Marketing's own credits not counted) · would change: ${changed}`);
if (!APPLY) {
  console.log(`  credited from the work: ${bySource.work} · from the caption: ${bySource.caption} · to nobody: ${bySource['']}`);
  if (samples.length) console.log(`\nSome of them:\n${samples.join('\n')}`);
  console.log('\nRun again with --apply to write them.');
  await mongoose.disconnect();
  process.exit(0);
}

// pictures: refresh the expired Instagram links of credited posts that have no kept picture, then keep them
const cfg = igConfig();
let refreshed = 0;
if (cfg.ready) {
  const stale = await ContentItem.find({ 'artistIds.0': { $exists: true }, portfolioThumbUrl: { $in: ['', null] }, igMediaId: { $gt: '' } }).select('igMediaId').lean();
  for (const p of stale) {
    try {
      const m = await graphGet(cfg, p.igMediaId, { fields: 'media_type,thumbnail_url,media_url' }, cfg.token);
      const url = pictureOf(m);
      if (url) {
        await ContentItem.updateOne({ _id: p._id }, { $set: { igPictureUrl: url, ...(mediaTypeOf(m) ? { mediaType: mediaTypeOf(m) } : {}) } });
        refreshed += 1;
      }
    } catch (e) {
      console.error(`  could not refresh the picture of Instagram post ${p.igMediaId}: ${e?.problem?.text ?? e?.message ?? e}`);
    }
  }
} else {
  console.log('The Meta keys are not on this server: pictures are kept only for posts whose saved link still works.');
}
let kept = 0;
for (let i = 0; i < 100; i += 1) {
  const n = await keepPictures({}, { max: 50 });
  kept += n;
  if (n === 0) break;
}
console.log(`Credits written: ${changed} · Instagram picture links refreshed: ${refreshed} · pictures kept: ${kept}`);
await mongoose.disconnect();
process.exit(0);
