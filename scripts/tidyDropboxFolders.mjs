#!/usr/bin/env node
// ONE-TIME (safe to run again): the brides' folders already in the company Dropbox get three folders inside — Raw, Edited, Client uploads —
// and the empty ones are removed. services/dropboxTidy.js says exactly what is and is not touched; no file is ever deleted.
//
//   node scripts/tidyDropboxFolders.mjs                 # preview: lists what would be done, changes nothing
//   node scripts/tidyDropboxFolders.mjs --apply --live  # does it, and changes the CRM's saved paths with it
//   node scripts/tidyDropboxFolders.mjs --undo --live   # puts the files, upload pages and saved paths back
//
// Run it on the server, from the backend folder, AFTER the backend with the three folders is live, when nobody is uploading. What was done
// is written to ~/dropbox-tidy.jsonl (keep it: --undo and a run that was cut short need it).
import 'dotenv/config';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import mongoose from 'mongoose';
import { dropboxEnabled } from '../services/dropbox.js';
import { finishCutShort, journalOf, shown, undoRename } from '../services/dropboxRename.js';
import { applyTidy, planTidy } from '../services/dropboxTidy.js';

const APPLY = process.argv.includes('--apply');
const UNDO = process.argv.includes('--undo');
const LIVE = process.argv.includes('--live');
const FILE = process.env.DROPBOX_TIDY_JOURNAL || join(homedir(), 'dropbox-tidy.jsonl');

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
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

await mongoose.connect(uri);
console.log(`Connected (${local ? 'this machine' : 'remote'}). Mode: ${APPLY ? 'TIDY' : UNDO ? 'PUT BACK' : 'PREVIEW (nothing is changed)'}\n`);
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
    const plan = await planTidy();
    const full = plan.brides.filter((b) => !b.empty);
    const empty = plan.brides.filter((b) => b.empty);
    console.log(`Brides' folders to put in order: ${full.length} · empty ones to remove: ${empty.length} · right already: ${plan.right}`);
    if (!APPLY) {
      for (const b of full) {
        console.log(`\n  ${shown(b.path)}`);
        const to = new Map();
        for (const m of b.moves) {
          const at = (m.folder ? m.to : m.to.slice(0, m.to.lastIndexOf('/'))).slice(b.path.length + 1);
          to.set(at, (to.get(at) ?? 0) + m.files);
        }
        for (const [at, n] of to) console.log(`      ${count(n, 'file', 'files')}  →  ${at}`);
        if (!to.size) console.log('      (its files stay; an empty folder in it is removed, or its upload page moved)');
      }
      if (empty.length) console.log('\nEmpty, to be removed:');
      for (const b of empty) console.log(`  ${shown(b.path)}`);
    }
    if (plan.left.length) console.log(`\nLeft as they are: ${plan.left.length}`);
    for (const l of plan.left) console.log(`  · ${shown(l.path)} — ${l.why}`);
    if (!APPLY) console.log('\nPreview — nothing was changed. Add --apply --live to do it.');
    else {
      console.log('');
      const r = await applyTidy(plan, journal, { log: say });
      console.log(`\nDone: ${r.done} · empty folders removed: ${r.removed}`);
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
