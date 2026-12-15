// Loads a list of served pincodes (supplied by the business) into the ServiceArea collection. No list is shipped in code.
//   node scripts/loadServiceAreas.js <file.json> [--replace]
// The file is a JSON array: [{ "pincode": "560001", "market": "bangalore", "city": "...", "district": "..." }, { "pincodePrefix": "5600", "market": "bangalore" }]
// Uses MONGO_URI from the environment (the same variable the server reads).
import 'dotenv/config';
import fs from 'node:fs';
import mongoose from 'mongoose';
import { loadServiceAreas } from '../services/serviceAreas.js';

const file = process.argv[2];
if (!file) {
  console.error('Usage: node scripts/loadServiceAreas.js <file.json> [--replace]');
  process.exit(1);
}
const uri = process.env.MONGO_URI;
if (!uri) {
  console.error('MONGO_URI is not set.');
  process.exit(1);
}
await mongoose.connect(uri);
const r = await loadServiceAreas(JSON.parse(fs.readFileSync(file, 'utf8')), { mode: process.argv.includes('--replace') ? 'replace' : 'add' });
console.log(r.ok ? `Loaded ${r.count} rows.` : r.errors.join('\n'));
await mongoose.disconnect();
process.exit(r.ok ? 0 : 1);
