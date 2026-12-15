/**
 * RE-HOME THE PINCODES WHOSE DISTRICT WAS DELETED (found by scripts/checkGeography.js, 2026-12-02: 179 of the original pincodes pointed
 * to 13 district records that no longer exist — 673014, 673001… placed nothing).
 *
 * Each goes under India Post's district for it (PincodeDirectory, matched to our spelling); one India Post doesn't know goes under the
 * district its nearest pincodes of our list share (within ±10, all in one district). One with neither is listed, never guessed.
 * Only pincodes whose district is missing are touched, and only while it is still the same missing one (a pincode moved meanwhile is
 * left alone). An undo list (code, old district id) is written before anything changes.
 *
 * Usage (a DRY RUN unless --apply):
 *   node scripts/fixOrphanPincodes.js
 *   node scripts/fixOrphanPincodes.js --apply                 # a local / test database
 *   node scripts/fixOrphanPincodes.js --apply --live          # the live (Atlas) database — only with the OK
 *   --undo-file path   where the undo list goes (default: ../pincodes-rehomed-<date>.csv next to the repo)
 */
import dotenv from 'dotenv';
import fs from 'fs';
import mongoose from 'mongoose';
import path from 'path';
import { fileURLToPath } from 'url';
import District from '../models/District.js';
import Pincode from '../models/Pincode.js';
import PincodeDirectory from '../models/PincodeDirectory.js';
import { districtFromNeighbours, matchDistrict } from '../utils/pincodeLookup.js';
import { officePlaceName } from '../services/placeOfPincode.js';

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(here, '..', '.env') });
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] ?? '' : '';
};
const idOf = (v) => (v == null ? '' : String(v?._id ?? v));

const main = async () => {
  const apply = flag('apply');
  if (!process.env.MONGO_URI) throw new Error('MONGO_URI is not set.');
  mongoose.set('autoIndex', false);
  mongoose.set('autoCreate', false);
  await mongoose.connect(process.env.MONGO_URI);
  const host = mongoose.connection.host;
  const live = /mongodb\.net$/i.test(host);
  console.log(`Database: ${host} / ${mongoose.connection.name}${live ? '  (ATLAS — live)' : ''}`);
  console.log(apply ? 'Mode: APPLY (writes)' : 'Mode: dry run (nothing is written; add --apply to write)');
  if (apply && live && !flag('live')) throw new Error('This is the live (Atlas) database: add --live as well to write to it.');

  const districts = await District.find({}).select('name status').lean();
  const exists = new Set(districts.map(idOf));
  const active = districts.filter((d) => d.status !== 'inactive');
  const nameOf = new Map(districts.map((d) => [idOf(d), d.name]));
  const pins = await Pincode.find({}).select('code district').lean();
  const orphans = pins.filter((p) => !exists.has(idOf(p.district)));
  const placed = pins.filter((p) => exists.has(idOf(p.district)));
  console.log(`${pins.length} pincodes in the list; ${orphans.length} point to a deleted district.`);
  if (!orphans.length) return;

  const dir = new Map((await PincodeDirectory.find({ code: { $in: orphans.map((p) => p.code) } }).select('code area district state').lean()).map((d) => [d.code, d]));
  const plan = [];
  const unsure = [];
  for (const p of orphans.sort((a, b) => a.code.localeCompare(b.code))) {
    const d = dir.get(p.code);
    const byPost = d ? matchDistrict(d.district, active) : null;
    const byNear = byPost ? '' : districtFromNeighbours(p.code, placed);
    const target = byPost ? idOf(byPost) : byNear;
    const place = d ? officePlaceName(d.area) : '';
    if (!target) {
      unsure.push(`${p.code}${place ? ` ${place}` : ''} — ${d ? `India Post: ${d.district}, ${d.state} (no district of ours)` : 'India Post doesn\'t know it, and no nearby pincode of ours says'}`);
      continue;
    }
    plan.push({ id: idOf(p), code: p.code, from: idOf(p.district), to: target, how: byPost ? 'India Post' : 'nearby pincodes', place });
  }
  const by = new Map();
  for (const x of plan) by.set(`${nameOf.get(x.to)} (${x.how})`, (by.get(`${nameOf.get(x.to)} (${x.how})`) ?? 0) + 1);
  console.log(`${apply ? 'Moving' : 'Would move'} ${plan.length}: ${[...by].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ')}`);
  for (const x of plan.filter((y) => y.how !== 'India Post')) console.log(`  by nearby pincodes: ${x.code} → ${nameOf.get(x.to)}`);
  for (const x of plan.slice(0, 8)) console.log(`  e.g. ${x.code}${x.place ? ` ${x.place}` : ''} → ${nameOf.get(x.to)}`);
  if (unsure.length) console.log(`Left as they are (${unsure.length}) — decide by hand:\n  ${unsure.join('\n  ')}`);

  if (!apply) return;
  const undo = value('undo-file') || path.join(here, '..', '..', `pincodes-rehomed-${new Date().toISOString().slice(0, 10)}.csv`);
  fs.writeFileSync(undo, ['code,old_district_id,new_district_id,new_district', ...plan.map((x) => `${x.code},${x.from},${x.to},${nameOf.get(x.to)}`)].join('\n') + '\n');
  console.log(`Undo list: ${undo}`);
  const res = await Pincode.bulkWrite(
    plan.map((x) => ({ updateOne: { filter: { _id: x.id, district: x.from }, update: { $set: { district: x.to } } } })),
    { ordered: false },
  );
  console.log(`Moved ${res.modifiedCount ?? 0} of ${plan.length}.`);
};

main()
  .catch((e) => {
    console.error(`✖ ${e.message}`);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
