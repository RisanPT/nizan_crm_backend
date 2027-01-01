#!/usr/bin/env node
// ONE-TIME (safe to run again): the works' folders already in the company Dropbox get the new names — Artist → Month → Bride:
//   "2026-12/2026-12-10 · BK-7 · Amina K · Bridal"  →  "Anagha/December 2026/Amina K 10 Dec 26"
// services/dropboxRename.js says exactly what is and is not touched.
//
//   node scripts/renameDropboxFolders.mjs                 # preview: lists every old and new name, changes nothing
//   node scripts/renameDropboxFolders.mjs --apply --live  # renames them, and the CRM's saved paths with them
//   node scripts/renameDropboxFolders.mjs --undo --live   # puts back everything the runs above renamed
//
// Run it on the server, from the backend folder, AFTER the backend with the new folder names is live. What was done is written to
// ~/dropbox-rename.jsonl (keep it: --undo and a run that was cut short need it).
import 'dotenv/config';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import mongoose from 'mongoose';
import { dropboxEnabled } from '../services/dropbox.js';
import { applyRename, finishCutShort, journalOf, planRename, shown, undoRename } from '../services/dropboxRename.js';

const APPLY = process.argv.includes('--apply');
const UNDO = process.argv.includes('--undo');
const LIVE = process.argv.includes('--live');
const FILE = process.env.DROPBOX_RENAME_JOURNAL || join(homedir(), 'dropbox-rename.jsonl');

const stop = (m) => {
  console.error(m);
  process.exit(1);
};
if (APPLY && UNDO) stop('Choose one: --apply or --undo.');
const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
if (!uri) stop('MONGO_URI is not set. Aborting.');
const local = /^mongodb(\+srv)?:\/\/([^@/]*@)?(127\.0\.0\.1|localhost)(:\d+)?\//i.test(uri);
if ((APPLY || UNDO) && !local && !LIVE) stop('This database is not on this machine. Run the preview first; add --live to change it.');
if (!dropboxEnabled()) stop('Dropbox is not connected in this .env. Nothing was changed.');

const lines = existsSync(FILE) ? readFileSync(FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
const journal = journalOf(lines, (l) => appendFileSync(FILE, `${JSON.stringify(l)}\n`));
const say = (l) => console.log(l);

await mongoose.connect(uri);
console.log(`Connected (${local ? 'this machine' : 'remote'}). Mode: ${APPLY ? 'RENAME' : UNDO ? 'PUT BACK' : 'PREVIEW (nothing is changed)'}\n`);
try {
  if (UNDO) {
    const problems = [];
    await finishCutShort(journal);
    const n = await undoRename(journal, { problems, log: say });
    console.log(`\nPut back: ${n}`);
    for (const p of problems) console.log(`  ! ${p}`);
    if (problems.length) process.exitCode = 1;
  } else {
    if (APPLY) {
      const n = await finishCutShort(journal);
      if (n) console.log(`Finished from a run that was cut short: ${n}\n`);
    }
    const plan = await planRename();
    console.log(`Folders to rename: ${plan.moves.length}`);
    if (!APPLY) for (const m of plan.moves) console.log(`  ${shown(m.from)}\n      →  ${shown(m.to)}`);
    if (plan.left.length) console.log(`\nLeft as they are: ${plan.left.length}`);
    for (const l of plan.left) console.log(`  · ${shown(l.path)} — ${l.why}`);
    if (plan.others.length) console.log(`\nNot touched: ${plan.others.join(', ')}`);
    if (!APPLY) console.log('\nPreview — nothing was changed. Add --apply --live to rename them.');
    else {
      console.log('');
      const r = await applyRename(plan, journal, { log: say });
      console.log(`\nRenamed: ${r.done} · old empty folders removed: ${r.removed}`);
      for (const p of r.problems) console.log(`  ! ${p}`);
      if (r.stopped) console.log(`\nSTOPPED: ${r.stopped}`);
      if (r.stopped || r.problems.length) process.exitCode = 1;
      else console.log("✔ Done. The CRM's links that opened before were tried again and still open.");
    }
  }
} catch (e) {
  console.error(`\nStopped: ${e.message}\nNothing is lost: run the same command again and it goes on from here.`);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
