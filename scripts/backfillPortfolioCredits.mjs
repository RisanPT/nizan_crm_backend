#!/usr/bin/env node
// ONE-TIME (safe to run again): who did which part of the works already in the Artist Gallery (utils/workParts.js; 2026-12-09). New
// works get their parts when they are added; this fills the ones added before, so each artist's / assistant's portfolio and the Skill
// filter (Makeup / Hair / Saree draping) cover them too.
//
//   node scripts/backfillPortfolioCredits.mjs                  # dry run: what would change, nothing written
//   node scripts/backfillPortfolioCredits.mjs --skills         # dry run, and propose each person's skills from what HR typed
//   node scripts/backfillPortfolioCredits.mjs --apply-skills   # write the proposed skills (only for people who have none)
//   node scripts/backfillPortfolioCredits.mjs --apply          # write the credits (run --apply-skills first, if wanted)
//
// Skills are proposed from each person's specialisation / works text and the roles Operations typed for her on her works ("Hair",
// "Draping"). A person who already has skills is never changed. Credits: each work's people as credited now (artistIds — nobody added
// or dropped), each with the part she most likely did on that day (the typed role, her skills, the lead → makeup); '' = part not set
// (listed, for the Creative Director to fix in the gallery). A credit already set is never changed. The Instagram posts credited
// automatically are re-credited the usual way (services/postCredit.js), which now writes their parts too.
import 'dotenv/config';
import mongoose from 'mongoose';
import Booking from '../models/Booking.js';
import ContentItem from '../models/ContentItem.js';
import Employee from '../models/Employee.js';
import PortfolioItem from '../models/PortfolioItem.js';
import { WORK_BOOKING_FIELDS } from '../services/workQuality.js';
import { planCredits, recreditPosts } from '../services/postCredit.js';
import { manualCredit } from '../utils/postCredit.js';
import { workOnDay, workDaysOf } from '../utils/galleryWorks.js';
import { PARTS, PART_LABELS, partsInText } from '../utils/workParts.js';

const APPLY = process.argv.includes('--apply');
const APPLY_SKILLS = process.argv.includes('--apply-skills');
const SKILLS = APPLY_SKILLS || process.argv.includes('--skills');
const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const oid = (v) => new mongoose.Types.ObjectId(String(v));

const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
if (!uri) {
  console.error('MONGO_URI is not set. Aborting.');
  process.exit(1);
}
await mongoose.connect(uri);
console.log(`Connected. Mode: ${APPLY || APPLY_SKILLS ? `APPLY (writing ${[APPLY_SKILLS && 'skills', APPLY && 'credits'].filter(Boolean).join(' + ')})` : 'DRY RUN (nothing is written)'}\n`);

// ── 1. skills ────────────────────────────────────────────────────────────────
const people = await Employee.find({ artistRole: { $in: ['artist', 'assistant'] } }).select('name artistRole specialization works skills status').lean();
const skillsById = new Map(people.map((e) => [idOf(e), e.skills ?? []]));
if (SKILLS) {
  const noSkills = people.filter((e) => !(e.skills ?? []).length && e.status !== 'inactive');
  // the roles typed for each person on her works (booking and packages), counted per part
  const typed = new Map();
  const ids = noSkills.map((e) => e._id);
  const bookings = ids.length
    ? await Booking.find({ $or: [{ 'assignedStaff.employeeId': { $in: ids } }, { 'bookingItems.assignedStaff.employeeId': { $in: ids } }] }).select('assignedStaff bookingItems.assignedStaff').lean()
    : [];
  for (const b of bookings) {
    for (const s of [...(b.assignedStaff ?? []), ...(b.bookingItems ?? []).flatMap((i) => i.assignedStaff ?? [])]) {
      const id = idOf(s?.employeeId);
      if (!id) continue;
      const counts = typed.get(id) ?? {};
      for (const p of partsInText(s.role)) counts[p] = (counts[p] ?? 0) + 1;
      typed.set(id, counts);
    }
  }
  const proposals = [];
  for (const e of noSkills) {
    const said = partsInText([e.specialization, ...(e.works ?? [])].join(' '));
    const counts = typed.get(idOf(e)) ?? {};
    // a part typed for her on at least 2 works counts too
    const fromWorks = PARTS.filter((p) => (counts[p] ?? 0) >= 2);
    let skills = PARTS.filter((p) => said.includes(p) || fromWorks.includes(p));
    if (!skills.length && e.artistRole === 'artist') skills = ['makeup']; // an artist (not an assistant) does the makeup
    if (skills.length) proposals.push({ e, skills, why: [said.length ? `profile: ${said.join('+')}` : '', fromWorks.length ? `works: ${fromWorks.map((p) => `${p}×${counts[p]}`).join(' ')}` : '', !said.length && !fromWorks.length ? 'artist → makeup' : ''].filter(Boolean).join(' · ') });
  }
  console.log(`Skills: ${people.length} artists / assistants · ${people.length - noSkills.length} have skills already (kept) · ${proposals.length} proposed · ${noSkills.length - proposals.length} left without (nothing says)`);
  for (const { e, skills, why } of proposals.slice(0, 60)) console.log(`  ${e.name} (${e.artistRole}) → ${skills.map((s) => PART_LABELS[s]).join(', ')}   [${why}]`);
  if (proposals.length > 60) console.log(`  … and ${proposals.length - 60} more`);
  const left = noSkills.filter((e) => !proposals.some((p) => p.e === e));
  if (left.length) console.log(`  Nobody can tell (set by hand in HR or the gallery): ${left.slice(0, 40).map((e) => e.name).join(', ')}${left.length > 40 ? ' …' : ''}`);
  // the proposals are what the credits below are worked out with (as they would be once written)
  for (const { e, skills } of proposals) skillsById.set(idOf(e), skills);
  if (APPLY_SKILLS && proposals.length) {
    const r = await Employee.bulkWrite(
      proposals.map(({ e, skills }) => ({ updateOne: { filter: { _id: e._id, $or: [{ skills: { $exists: false } }, { skills: { $size: 0 } }] }, update: { $set: { skills } } } })),
      { ordered: false },
    );
    console.log(`  Skills written: ${r.modifiedCount}`);
  }
  console.log('');
}

// ── 2. Dropbox works (and the Instagram posts credited by hand): parts for the people credited now ─────────────────────────────
const noCredits = { $or: [{ credits: { $exists: false } }, { credits: { $size: 0 } }], 'artistIds.0': { $exists: true } };
const items = await PortfolioItem.find({ ...noCredits, status: { $in: ['published', 'rejected'] } }).select('bookingId workDay artistIds publishedDate').lean();
const manualPosts = await ContentItem.find({ ...noCredits, creditSource: 'manual' }).select('bookingId artistIds publishedDate title hashtags brand').lean();
const workIds = [...new Set([...items, ...manualPosts].map((x) => idOf(x.bookingId)).filter((x) => mongoose.isValidObjectId(x)))];
const works = new Map((workIds.length ? await Booking.find({ _id: { $in: workIds } }).select(WORK_BOOKING_FIELDS).lean() : []).map((b) => [idOf(b), b]));
const names = new Map(people.map((e) => [idOf(e), e.name]));

const tally = { makeup: 0, hair: 0, draping: 0, '': 0 };
const unset = [];
const plan = (docs, Model, label) => {
  const ops = [];
  for (const d of docs) {
    const booking = works.get(idOf(d.bookingId)) ?? null;
    const day = Model === PortfolioItem && booking && d.workDay && workDaysOf(booking).includes(d.workDay) ? d.workDay : '';
    const work = booking && day ? workOnDay(booking, day) : booking;
    const ids = (d.artistIds ?? []).map(idOf);
    const { credits } = manualCredit(d, { work, artistIds: ids, skillsById });
    for (const c of credits) {
      tally[c.part] += 1;
      if (!c.part && unset.length < 40) unset.push(`  ${label} ${idOf(d)}${day ? ` (${day})` : ''}: ${names.get(c.employeeId) ?? c.employeeId}`);
    }
    ops.push({ updateOne: { filter: { _id: d._id, ...noCredits }, update: { $set: { credits: credits.map((c) => ({ employeeId: oid(c.employeeId), part: c.part })) } } } });
  }
  return ops;
};
const itemOps = plan(items, PortfolioItem, 'Dropbox work');
const postOps = plan(manualPosts, ContentItem, 'Instagram post (credited by hand)');
console.log(`Dropbox works without parts: ${items.length} · Instagram posts credited by hand without parts: ${manualPosts.length}`);
console.log(`  credits: Makeup ${tally.makeup} · Hair ${tally.hair} · Saree draping ${tally.draping} · part not set ${tally['']}`);
if (unset.length) console.log(`  Part not set (the Creative Director can set it from the gallery's "Edit credits", or set her skill):\n${unset.join('\n')}${tally[''] > unset.length ? '\n  …' : ''}`);

// ── 3. Instagram posts credited automatically: the usual re-credit (writes their parts now) ─────────────────────────────────────
const autoTotal = await ContentItem.countDocuments({ creditSource: { $ne: 'manual' } });
let autoChanged = 0;
for (let skip = 0; skip < autoTotal; skip += 1000) {
  if (APPLY) autoChanged += (await recreditPosts({}, { limit: 1000, skip })).changed;
  else autoChanged += (await planCredits({}, { limit: 1000, skip })).changes.length;
}
console.log(`Instagram posts credited automatically: ${autoTotal} · ${APPLY ? 'changed' : 'would change'}: ${autoChanged}`);

if (APPLY) {
  const [a, b] = await Promise.all([itemOps.length ? PortfolioItem.bulkWrite(itemOps, { ordered: false }) : null, postOps.length ? ContentItem.bulkWrite(postOps, { ordered: false }) : null]);
  console.log(`\nCredits written: ${a?.modifiedCount ?? 0} Dropbox works · ${b?.modifiedCount ?? 0} Instagram posts`);
} else {
  console.log(`\nNothing written. Run again with ${SKILLS ? '--apply-skills and/or ' : ''}--apply to write.`);
}
await mongoose.disconnect();
