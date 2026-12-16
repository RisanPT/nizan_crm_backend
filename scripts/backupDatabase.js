/**
 * Read-only full backup of the database in MONGO_URI: every collection is
 * written as canonical Extended JSON (keeps ObjectId, Date, Decimal… exact,
 * restorable with mongoimport --jsonArray or a small script), plus each
 * collection's indexes and a manifest with document counts.
 *
 * Usage:
 *   node scripts/backupDatabase.js [outputDir]
 *   (default: ../backups/db-<dbName>-<YYYY-MM-DD-HHmm>)
 */
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';

const { EJSON } = mongoose.mongo.BSON;

const stamp = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
};

const run = async () => {
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
  if (!uri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
  const db = mongoose.connection.db;
  const out = path.resolve(process.argv[2] || `../backups/db-${db.databaseName}-${stamp()}`);
  fs.mkdirSync(path.join(out, 'collections'), { recursive: true });
  console.log(`Backing up "${db.databaseName}" (read-only) to ${out}`);

  const cols = (await db.listCollections({}, { nameOnly: false }).toArray())
    .filter((c) => c.type !== 'view' && !c.name.startsWith('system.'))
    .sort((a, b) => a.name.localeCompare(b.name));
  const manifest = { database: db.databaseName, startedAt: new Date().toISOString(), collections: [] };

  for (const c of cols) {
    const coll = db.collection(c.name);
    const file = path.join(out, 'collections', `${c.name}.json`);
    const ws = fs.createWriteStream(file);
    ws.write('[\n');
    let n = 0;
    for await (const doc of coll.find({})) {
      ws.write((n ? ',\n' : '') + EJSON.stringify(doc, { relaxed: false }));
      n += 1;
    }
    ws.write('\n]\n');
    await new Promise((r, j) => ws.end((e) => (e ? j(e) : r())));
    const indexes = await coll.indexes().catch(() => []);
    manifest.collections.push({ name: c.name, count: n, indexes, options: c.options || {} });
    console.log(`  ${c.name}: ${n}`);
  }
  manifest.finishedAt = new Date().toISOString();
  manifest.totalDocuments = manifest.collections.reduce((s, c) => s + c.count, 0);
  fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(`\nDone: ${manifest.collections.length} collections, ${manifest.totalDocuments} documents.`);
  await mongoose.disconnect();
};

run().catch(async (e) => {
  console.error(e);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
