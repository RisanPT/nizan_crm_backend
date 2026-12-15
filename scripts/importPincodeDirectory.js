/**
 * IMPORT THE INDIA POST PINCODE DIRECTORY into PincodeDirectory (models/PincodeDirectory.js) — one row per pincode with its post offices,
 * district, state and map position. Reference data only: our own pincode list (Pincode — the pincodes we serve and price) is not touched.
 *
 * The file: the government's open "All India Pincode Directory" CSV (data.gov.in), columns CircleName, RegionName, DivisionName,
 * OfficeName, Pincode, OfficeType, Delivery, District, StateName, Latitude, Longitude (any case). It is NOT committed to the repo.
 *
 * Usage (a DRY RUN unless --apply):
 *   node scripts/importPincodeDirectory.js --file ~/Downloads/pincodes.csv [--state Kerala] [--date 2026-11-01]
 *   node scripts/importPincodeDirectory.js --file … --apply                 # writes (a local / test database)
 *   node scripts/importPincodeDirectory.js --file … --apply --live          # writes on an Atlas (live) database — only with the OK
 *   … --state Kerala --to-master   also ADD each pincode of that state that is missing from OUR pincode list (Pincode), filed under
 *                                  our district its India Post district matches (one clear match only). Pincodes already in our list
 *                                  are never changed; a district that matches none of ours is listed, not guessed.
 *
 * Safe to run again: each pincode is upserted by its code, a pincode whose content is unchanged (same hash) is not rewritten, and nothing
 * is ever deleted. It prints the database host first. The rules are in utils/pincodeDirectory.js.
 */
import dotenv from 'dotenv';
import fs from 'fs';
import mongoose from 'mongoose';
import os from 'os';
import path from 'path';
import readline from 'readline';
import { fileURLToPath } from 'url';
import District from '../models/District.js';
import Pincode from '../models/Pincode.js';
import PincodeDirectory from '../models/PincodeDirectory.js';
import { groupDirectory, headerIndex, officeOf, parseCsvLine } from '../utils/pincodeDirectory.js';
import { districtKey, matchDistrict } from '../utils/pincodeLookup.js';

dotenv.config({ path: path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.env') });

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] ?? '' : '';
};

const BATCH = 1000;

const main = async () => {
  const file = value('file').replace(/^~(?=\/)/, os.homedir());
  if (!file || !fs.existsSync(file)) throw new Error('Give the CSV: --file path/to/pincode-directory.csv');
  const state = value('state');
  const dateArg = value('date');
  const datasetDate = dateArg && !Number.isNaN(new Date(dateArg).getTime()) ? new Date(dateArg) : new Date();
  const apply = flag('apply');

  if (!process.env.MONGO_URI) throw new Error('MONGO_URI is not set.');
  // a dry run only READS: mongoose must not create collections or build indexes on connect
  mongoose.set('autoIndex', false);
  mongoose.set('autoCreate', false);
  await mongoose.connect(process.env.MONGO_URI);
  const host = mongoose.connection.host;
  const live = /mongodb\.net$/i.test(host);
  console.log(`Database: ${host} / ${mongoose.connection.name}${live ? '  (ATLAS — live)' : ''}`);
  console.log(apply ? 'Mode: APPLY (writes)' : 'Mode: dry run (nothing is written; add --apply to write)');
  if (apply && live && !flag('live')) throw new Error('This is the live (Atlas) database: add --live as well to write to it.');
  if (apply) await PincodeDirectory.createCollection().then(() => PincodeDirectory.syncIndexes()).catch((e) => {
    if (!/already exists/i.test(e?.message ?? '')) throw e;
    return PincodeDirectory.syncIndexes();
  });

  // read the file, one office per line
  const offices = [];
  let lines = 0;
  let skipped = 0;
  let idx = null;
  const rl = readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity });
  for await (const raw of rl) {
    const line = raw.replace(/^﻿/, '');
    if (!line.trim()) continue;
    const fields = parseCsvLine(line);
    if (!idx) {
      idx = headerIndex(fields);
      continue;
    }
    lines += 1;
    const o = officeOf(fields, idx);
    if (o) offices.push(o);
    else skipped += 1;
  }
  if (!idx) throw new Error('The file is empty.');
  const rows = groupDirectory(offices, { state, datasetDate });
  const placed = rows.filter((r) => r.lat != null).length;
  const officesPlaced = offices.filter((o) => o.lat != null).length;
  console.log(`Read ${lines} office rows (${skipped} without a valid pincode)${state ? `, kept state "${state}"` : ''}.`);
  console.log(`→ ${rows.length} pincodes, ${placed} with a map position (${rows.length - placed} without); ${officesPlaced}/${offices.length} offices had a usable position.`);
  if (!rows.length) {
    console.log('Nothing to import.');
    return;
  }

  // district names that do not match one of OURS (for the states we have districts in) — the lookup can't suggest our district for them
  const ours = await District.find({}).select('name').lean();
  const ourKeys = new Set(ours.map((d) => districtKey(d.name)));
  const ourStates = new Set(rows.filter((r) => ourKeys.has(r.districtKey)).map((r) => r.state));
  const unmatched = new Map();
  for (const r of rows) if (ourStates.has(r.state) && !ourKeys.has(r.districtKey)) unmatched.set(`${r.district} (${r.state})`, (unmatched.get(`${r.district} (${r.state})`) ?? 0) + 1);
  if (unmatched.size) {
    console.log(`District names in ${[...ourStates].join(', ')} that match none of ours (pincodes): ${[...unmatched].map(([k, n]) => `${k} ${n}`).join('; ')}`);
  }

  // new / changed / unchanged, in batches
  let created = 0;
  let changed = 0;
  let same = 0;
  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH);
    const existing = await PincodeDirectory.find({ code: { $in: batch.map((r) => r.code) } }).select('code hash').lean();
    const hashOf = new Map(existing.map((e) => [e.code, e.hash]));
    const ops = [];
    for (const r of batch) {
      if (!hashOf.has(r.code)) created += 1;
      else if (hashOf.get(r.code) !== r.hash) changed += 1;
      else {
        same += 1;
        continue;
      }
      ops.push({ updateOne: { filter: { code: r.code }, update: { $set: r }, upsert: true } });
    }
    if (apply && ops.length) await PincodeDirectory.bulkWrite(ops, { ordered: false });
  }
  console.log(`${apply ? 'Wrote' : 'Would write'}: ${created} new, ${changed} changed; ${same} unchanged.`);
  // --to-master: our pincode list gets every pincode of the state it is missing, under OUR matching district
  if (flag('to-master')) {
    if (!state) throw new Error('--to-master needs --state (e.g. --state Kerala): our list is only filled for the states we serve.');
    const active = await District.find({ status: { $ne: 'inactive' } }).select('name').lean();
    const have = new Set((await Pincode.find({ code: { $in: rows.map((r) => r.code) } }).select('code').lean()).map((p) => String(p.code)));
    const add = [];
    const noMatch = new Map();
    for (const r of rows) {
      if (have.has(r.code)) continue;
      const d = matchDistrict(r.district, active);
      if (d) add.push({ code: r.code, district: d._id, status: 'active' });
      else noMatch.set(r.district, (noMatch.get(r.district) ?? 0) + 1);
    }
    const byDistrict = new Map();
    for (const a of add) {
      const name = active.find((d) => String(d._id) === String(a.district))?.name ?? '?';
      byDistrict.set(name, (byDistrict.get(name) ?? 0) + 1);
    }
    console.log(`Our pincode list: ${have.size} of these ${rows.length} already in it; ${apply ? 'adding' : 'would add'} ${add.length} — ${[...byDistrict].map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}.`);
    if (noMatch.size) console.log(`Not added (India Post district matches none of ours): ${[...noMatch].map(([k, n]) => `${k} ${n}`).join('; ')}`);
    if (apply && add.length) {
      for (let i = 0; i < add.length; i += BATCH) {
        await Pincode.bulkWrite(add.slice(i, i + BATCH).map((doc) => ({ updateOne: { filter: { code: doc.code }, update: { $setOnInsert: doc }, upsert: true } })), { ordered: false });
      }
    }
  }
  const sample = rows.find((r) => r.lat != null) ?? rows[0];
  console.log(`Example: ${sample.code} ${sample.area} · ${sample.district} · ${sample.state} · ${sample.lat ?? '—'}, ${sample.lng ?? '—'} (${sample.offices.length} offices)`);
};

main()
  .catch((e) => {
    console.error(`✖ ${e.message}`);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
