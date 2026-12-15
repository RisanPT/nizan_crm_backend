/**
 * CHECK OUR GEOGRAPHY against the official India Post pincode file — READ-ONLY (nothing is written, no collection or index is created).
 *
 * For every pincode in our list (Pincode): does India Post know it, is it under the right district (India Post's, matched to our
 * spelling — a pincode whose post offices span two districts may be under either), is that district under a region and the right
 * state, and does our India Post directory (PincodeDirectory) name it after its town. Then the districts: spelling, duplicates, state,
 * coverage (India Post pincodes of the district missing from our list). And the last 12 months' bookings: pincodes missing from the
 * list, and bookings priced under another district than their pincode's.
 *
 * Usage:
 *   node scripts/checkGeography.js --file ~/path/pincode.csv [--out report.csv]
 * The report CSV has one line per pincode of our list (the verdict and a suggestion) — pincodes and place names only, no personal data.
 */
import dotenv from 'dotenv';
import fs from 'fs';
import mongoose from 'mongoose';
import os from 'os';
import path from 'path';
import readline from 'readline';
import { fileURLToPath } from 'url';
import Booking from '../models/Booking.js';
import District from '../models/District.js';
import Pincode from '../models/Pincode.js';
import PincodeDirectory from '../models/PincodeDirectory.js';
import Region from '../models/Region.js';
import State from '../models/State.js';
import Zone from '../models/Zone.js';
import { headerIndex, officeOf, parseCsvLine, pincodeRowOf } from '../utils/pincodeDirectory.js';
import { districtKey, matchDistrict } from '../utils/pincodeLookup.js';
import { officePlaceName } from '../services/placeOfPincode.js';

dotenv.config({ path: path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.env') });

const args = process.argv.slice(2);
const value = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] ?? '' : '';
};
const idOf = (v) => (v == null ? '' : String(v?._id ?? v));
const csvCell = (v) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const main = async () => {
  const file = value('file').replace(/^~(?=\/)/, os.homedir());
  if (!file || !fs.existsSync(file)) throw new Error('Give the India Post CSV: --file path/to/pincode.csv');
  const out = value('out');

  // ── India Post, from the file ────────────────────────────────────────────────
  const offices = new Map(); // code → offices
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
    const o = officeOf(fields, idx);
    if (!o) continue;
    if (!offices.has(o.pincode)) offices.set(o.pincode, []);
    offices.get(o.pincode).push(o);
  }
  const ip = new Map();
  for (const [code, list] of offices) {
    const row = pincodeRowOf(code, list);
    ip.set(code, { ...row, districts: [...new Set(list.map((o) => o.district).filter(Boolean))], states: [...new Set(list.map((o) => o.state).filter(Boolean))] });
  }
  console.log(`India Post file: ${ip.size} pincodes.`);

  // ── ours, read-only ─────────────────────────────────────────────────────────
  if (!process.env.MONGO_URI) throw new Error('MONGO_URI is not set.');
  mongoose.set('autoIndex', false);
  mongoose.set('autoCreate', false);
  await mongoose.connect(process.env.MONGO_URI);
  const host = mongoose.connection.host;
  console.log(`Database: ${host} / ${mongoose.connection.name}${/mongodb\.net$/i.test(host) ? '  (ATLAS — live, READ-ONLY check)' : ''}`);
  const [zones, states, regions, districts, pins, dirRows] = await Promise.all([
    Zone.find({}).select('name status').lean(),
    State.find({}).select('name status zone').lean(),
    Region.find({}).select('name status state').lean(),
    District.find({}).select('name status region').lean(),
    Pincode.find({}).select('code district status').lean(),
    PincodeDirectory.find({}).select('code area').lean(),
  ]);
  const zoneBy = new Map(zones.map((x) => [idOf(x), x]));
  const stateBy = new Map(states.map((x) => [idOf(x), x]));
  const regionBy = new Map(regions.map((x) => [idOf(x), x]));
  const districtBy = new Map(districts.map((x) => [idOf(x), x]));
  const liveArea = new Map(dirRows.map((d) => [d.code, d.area ?? '']));
  const active = districts.filter((d) => d.status !== 'inactive');
  const chain = (districtId) => {
    const d = districtBy.get(idOf(districtId));
    const r = d ? regionBy.get(idOf(d.region)) : null;
    const s = r ? stateBy.get(idOf(r.state)) : null;
    const z = s ? zoneBy.get(idOf(s.zone)) : null;
    return { d, r, s, z };
  };
  const sameName = (a, b) => String(a ?? '').replace(/\s+/g, '').toLowerCase() === String(b ?? '').replace(/\s+/g, '').toLowerCase(); // "Tamilnadu" = "Tamil Nadu"

  // ── each pincode ───────────────────────────────────────────────────────────
  const verdicts = new Map();
  const count = (k) => verdicts.set(k, (verdicts.get(k) ?? 0) + 1);
  const report = [];
  const wrong = [];
  const notIp = [];
  const stateWrong = [];
  let nameOutdated = 0;
  let nameMissing = 0;
  for (const p of [...pins].sort((a, b) => a.code.localeCompare(b.code))) {
    const { d, r, s, z } = chain(p.district);
    const g = ip.get(p.code);
    let verdict = 'ok';
    let note = '';
    let suggest = '';
    if (!/^[1-9]\d{5}$/.test(p.code)) {
      verdict = 'not_a_pincode';
      note = 'not 6 digits';
    } else if (!g) {
      verdict = 'not_in_india_post';
      note = 'India Post has no such pincode (closed, mistyped or very new)';
      notIp.push(p.code);
    } else if (!d) {
      verdict = 'no_district';
      note = 'its district was deleted';
      suggest = matchDistrict(g.district, active)?.name ?? '';
    } else if (districtKey(d.name) === districtKey(g.district)) {
      verdict = 'ok';
    } else if (g.districts.some((x) => districtKey(x) === districtKey(d.name))) {
      verdict = 'ok_shared';
      note = `its post offices span ${g.districts.join(' + ')}`;
    } else {
      verdict = 'wrong_district';
      const m = matchDistrict(g.district, active);
      suggest = m?.name ?? '';
      note = `India Post: ${g.district}`;
      wrong.push(`${p.code} ${officePlaceName(g.area)}: ours ${d.name} → India Post ${g.district}${m ? '' : ' (no such district of ours)'}`);
    }
    if (d && !r) note = [note, 'district not under a region'].filter(Boolean).join('; ');
    if (g && s && g.states.length && !g.states.some((x) => sameName(x, s.name))) {
      note = [note, `state: ours ${s.name}, India Post ${g.states.join(' + ')}`].filter(Boolean).join('; ');
      stateWrong.push(p.code);
    }
    // the place name our directory gives it (before the 2026-12-02 fix many were a branch village)
    const shouldBe = g ? officePlaceName(g.area) : '';
    const is = officePlaceName(liveArea.get(p.code) ?? '');
    if (g && !liveArea.has(p.code)) nameMissing += 1;
    else if (g && is !== shouldBe) nameOutdated += 1;
    count(verdict);
    report.push([p.code, p.status ?? 'active', d?.name ?? '', r?.name ?? '', s?.name ?? '', z?.name ?? '', shouldBe, is, g?.districts.join(' + ') ?? '', g?.states.join(' + ') ?? '', verdict, suggest, note]);
  }

  console.log(`\n== OUR ${pins.length} PINCODES ==`);
  for (const [k, n] of [...verdicts].sort((a, b) => b[1] - a[1])) console.log(`  ${k.padEnd(18)} ${n}`);
  if (wrong.length) console.log(`  wrong district:\n    ${wrong.slice(0, 40).join('\n    ')}${wrong.length > 40 ? `\n    … +${wrong.length - 40}` : ''}`);
  if (notIp.length) console.log(`  not in India Post: ${notIp.join(', ')}`);
  if (stateWrong.length) console.log(`  under the wrong state: ${stateWrong.join(', ')}`);
  console.log(`  place names in our directory: ${nameOutdated} named after a branch village (old rule)${nameMissing ? `, ${nameMissing} missing` : ''}`);
  console.log(`  inactive: ${pins.filter((p) => p.status === 'inactive').length}`);
  // pincodes whose district was deleted: where India Post puts them, and which deleted district they pointed to
  const orphans = report.filter((r) => r[10] === 'no_district');
  if (orphans.length) {
    const bySuggest = new Map();
    for (const r of orphans) bySuggest.set(r[11] || '(no match of ours)', (bySuggest.get(r[11] || '(no match of ours)') ?? 0) + 1);
    const deadIds = new Map();
    for (const p of pins) if (!districtBy.has(idOf(p.district))) deadIds.set(idOf(p.district), (deadIds.get(idOf(p.district)) ?? 0) + 1);
    console.log(`  district deleted: ${orphans.length} pincodes → India Post's district: ${[...bySuggest].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ')}`);
    console.log(`    they point to ${deadIds.size} deleted district record(s): ${[...deadIds.values()].sort((a, b) => b - a).join(', ')} pincodes each`);
  }

  // ── districts ──────────────────────────────────────────────────────────────
  console.log(`\n== OUR ${districts.length} DISTRICTS ==`);
  const ipDistrictsOfState = new Map(); // state → Set(district names)
  for (const g of ip.values()) for (const st of g.states) for (const dn of g.districts) {
    if (!ipDistrictsOfState.has(st)) ipDistrictsOfState.set(st, new Set());
    ipDistrictsOfState.get(st).add(dn);
  }
  const pinsOf = new Map();
  for (const p of pins) pinsOf.set(idOf(p.district), [...(pinsOf.get(idOf(p.district)) ?? []), p.code]);
  const groups = new Map();
  for (const d of districts) groups.set(districtKey(d.name), [...(groups.get(districtKey(d.name)) ?? []), d]);
  for (const d of [...districts].sort((a, b) => String(a.name).localeCompare(String(b.name)))) {
    const { r, s } = chain(d);
    const codes = pinsOf.get(idOf(d)) ?? [];
    const ipNames = s ? [...ipDistrictsOfState].filter(([st]) => sameName(st, s.name)).flatMap(([, set]) => [...set]) : [];
    const known = ipNames.find((x) => districtKey(x) === districtKey(d.name));
    // India Post pincodes of this district (in its state) missing from our list
    const ipCodes = known ? [...ip.values()].filter((g) => g.districts.some((x) => districtKey(x) === districtKey(d.name)) && g.states.some((x) => sameName(x, s?.name))).map((g) => g.code) : [];
    const ours = new Set(pins.map((p) => p.code));
    const missing = ipCodes.filter((c) => !ours.has(c));
    const flags = [
      !r && 'NOT UNDER A REGION',
      r && !s && 'region not under a state',
      d.status === 'inactive' && 'inactive',
      (groups.get(districtKey(d.name)) ?? []).length > 1 && 'ENTERED TWICE',
      s && !known && `India Post has no district like this in ${s.name}`,
      known && known.toLowerCase() !== String(d.name).toLowerCase() && `India Post spells it ${known}`,
      missing.length && `${missing.length} of its India Post pincodes are not in our list`,
    ].filter(Boolean);
    console.log(`  ${String(d.name).padEnd(20)} ${String(codes.length).padStart(4)} pincodes · ${r?.name ?? '—'} › ${s?.name ?? '—'}${flags.length ? `  ⚠ ${flags.join('; ')}` : ''}`);
  }

  // ── the last 12 months' bookings ───────────────────────────────────────────
  const since = new Date(Date.now() - 365 * 86_400_000);
  const pinDistrict = new Map(pins.map((p) => [p.code, idOf(p.district)]));
  const bookings = await Booking.find({ createdAt: { $gte: since }, status: { $nin: ['cancelled', 'rejected', 'Cancelled', 'Rejected'] } }).select('bookingNumber pincode districtId').lean();
  let noPin = 0;
  let unknownPin = 0;
  const missingPins = new Map();
  const otherDistrict = [];
  let orphanPinBookings = 0;
  for (const b of bookings) {
    const pin = String(b.pincode ?? '').trim();
    if (!/^[1-9]\d{5}$/.test(pin)) {
      noPin += 1;
      continue;
    }
    if (!pinDistrict.has(pin)) {
      unknownPin += 1;
      missingPins.set(pin, (missingPins.get(pin) ?? 0) + 1);
      continue;
    }
    const priced = idOf(b.districtId);
    if (!districtBy.has(pinDistrict.get(pin))) {
      orphanPinBookings += 1;
      continue;
    }
    if (priced && priced !== pinDistrict.get(pin)) otherDistrict.push(`#${b.bookingNumber ?? '?'} ${pin}: priced ${districtBy.get(priced)?.name ?? '?'}, pincode in ${districtBy.get(pinDistrict.get(pin))?.name ?? '?'}`);
  }
  console.log(`\n== BOOKINGS, LAST 12 MONTHS (${bookings.length}) ==`);
  console.log(`  no / bad pincode: ${noPin}`);
  console.log(`  pincode not in our list: ${plural(unknownPin, 'booking')} (${plural(missingPins.size, 'pincode')})${missingPins.size ? `: ${[...missingPins].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([c, n]) => `${c}${ip.has(c) ? ` (${ip.get(c).district})` : ' (not India Post)'}×${n}`).join(', ')}` : ''}`);
  console.log(`  pincode's district deleted (can't be compared until fixed): ${orphanPinBookings}`);
  console.log(`  priced under another district than its pincode's: ${otherDistrict.length}${otherDistrict.length ? `\n    ${otherDistrict.slice(0, 20).join('\n    ')}` : ''}`);

  if (out) {
    const head = ['pincode', 'status', 'our district', 'region', 'state', 'zone', 'India Post place', 'place in our directory now', 'India Post district(s)', 'India Post state', 'verdict', 'suggested district', 'note'];
    fs.writeFileSync(out, [head, ...report].map((r) => r.map(csvCell).join(',')).join('\n') + '\n');
    console.log(`\nReport: ${out} (${report.length} lines)`);
  }
};

main()
  .catch((e) => {
    console.error(`✖ ${e.message}`);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
