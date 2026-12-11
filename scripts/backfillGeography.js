/**
 * BACKFILL THE STORED GEOGRAPHY of records saved before it existed (or whose pincode could not be placed then):
 *   booking  → Booking.venueGeo  (from its pincode / address / map link)
 *   customer → Customer.geo      (from its pincode / address)
 *   lead     → Lead.geo          (from its pincode / address)
 * Worked out by services/geographySnapshot.js from what we already hold (our pincode list, the India Post directory, the map cache) —
 * no map lookups are made. It never changes districtId / regionId / district / region (pricing, territory, lead visibility).
 *
 * Written through the raw collection, so a record's updatedAt does not change (the artist allocation's save check depends on it).
 *
 * Usage (a DRY RUN unless --apply):
 *   node scripts/backfillGeography.js --model booking [--refresh] [--limit 500]
 *   node scripts/backfillGeography.js --model booking --apply            # a local / test database
 *   node scripts/backfillGeography.js --model booking --apply --live     # the live (Atlas) database — only with the OK
 *   --refresh  also redo records whose stored geography has no map position yet (after the directory import)
 * Safe to run again: a record that already has its geography is skipped (unless --refresh and it is unplaced).
 */
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import path from 'path';
import { fileURLToPath } from 'url';
import Booking from '../models/Booking.js';
import Customer from '../models/Customer.js';
import Lead from '../models/Lead.js';
import { geoLine, geographyOf } from '../services/geographySnapshot.js';

dotenv.config({ path: path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.env') });

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] ?? '' : '';
};

const MODELS = {
  booking: { Model: Booking, field: 'venueGeo', select: 'pincode address mapUrl venueGeo', inputs: (d) => ({ pincode: d.pincode, address: d.address, mapUrl: d.mapUrl }) },
  customer: { Model: Customer, field: 'geo', select: 'pincode address geo', inputs: (d) => ({ pincode: d.pincode, address: d.address }) },
  lead: { Model: Lead, field: 'geo', select: 'pincode address geo', inputs: (d) => ({ pincode: d.pincode, address: d.address }) },
};

const main = async () => {
  const which = MODELS[value('model')];
  if (!which) throw new Error('Choose --model booking | customer | lead');
  const apply = flag('apply');
  const refresh = flag('refresh');
  const limit = Math.max(0, Number(value('limit')) || 0);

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

  const { Model, field, select, inputs } = which;
  // records with something to place (a pincode, an address that may end in one, a map link) and no geography yet
  const missing = { $or: [{ [field]: { $exists: false } }, { [field]: null }, ...(refresh ? [{ [`${field}.lat`]: null }] : [])] };
  const something = { $or: [{ pincode: { $nin: ['', null] } }, { address: { $nin: ['', null] } }, ...(field === 'venueGeo' ? [{ mapUrl: { $nin: ['', null] } }] : [])] };
  const query = { $and: [missing, something] };
  const total = await Model.countDocuments(query);
  console.log(`${total} ${value('model')} record(s) to look at${limit ? ` (this run: at most ${limit})` : ''}.`);

  const counts = { set: 0, nothing: 0, placed: 0, unplaced: 0, bySource: {} };
  const samples = [];
  let ops = [];
  const flush = async () => {
    if (apply && ops.length) await Model.collection.bulkWrite(ops, { ordered: false });
    ops = [];
  };
  let seen = 0;
  for await (const doc of Model.find(query).select(select).lean().cursor()) {
    if (limit && seen >= limit) break;
    seen += 1;
    const snap = await geographyOf(inputs(doc), { queue: false });
    if (!snap) {
      counts.nothing += 1;
      continue;
    }
    counts.set += 1;
    counts.bySource[snap.source || 'none'] = (counts.bySource[snap.source || 'none'] ?? 0) + 1;
    if (snap.lat != null) counts.placed += 1;
    else counts.unplaced += 1;
    if (samples.length < 5) samples.push(`${doc._id}: ${geoLine(snap)}`);
    ops.push({ updateOne: { filter: { _id: doc._id }, update: { $set: { [field]: snap } } } });
    if (ops.length >= 500) await flush();
  }
  await flush();
  console.log(`${apply ? 'Set' : 'Would set'} ${counts.set} (${counts.placed} with a map position, ${counts.unplaced} without); ${counts.nothing} had no usable pincode or map link.`);
  console.log(`By source: ${Object.entries(counts.bySource).map(([k, n]) => `${k} ${n}`).join(', ') || '—'}`);
  for (const s of samples) console.log(`  e.g. ${s}`);
};

main()
  .catch((e) => {
    console.error(`✖ ${e.message}`);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
