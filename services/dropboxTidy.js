// ONE TIME, safe to run again (scripts/tidyDropboxFolders.mjs; the user, 2027-01-01: "inside the bride three folders — raw, edited and the
// user's — and no folder when nothing was uploaded"): the brides' folders made before then get the new inside —
//   "Anagha/December 2026/Amina K 10 Dec 26/Video 1.mp4"            → ".../Raw/Video 1.mp4"
//   ".../11 Dec 26/Video 2.mp4", ".../11 Dec 26/Edited/Reel.mp4"    → ".../Raw/11 Dec 26/Video 2.mp4", ".../Edited/11 Dec 26/Reel.mp4"
//   ".../From the client"                                           → ".../Client uploads"
// The upload pages get a folder of their own (services/uploadPages.js), and every folder of a bride with NOTHING in it is removed — then
// the bride's, the month's and the artist's, when they are empty too. A file is never deleted or overwritten. Folders made by hand, a
// shoot's folder in the bride's, and Shoots/, Stories/ … stay as they are; so does a bride whose upload is going on just now.
// Moves, journal, link checks and undo: services/dropboxRename.js.
import mongoose from 'mongoose';
import * as D from './dropbox.js';
import { foldersIn, LINK_PAUSE_MS, linksUnder, low, moveFile, moveInto, opening, parentOf, PATHS, patient, pointUploadPages, relink, shown, under, undoRename, wait } from './dropboxRename.js';
import { uploadPageFolder } from './uploadPages.js';
import ClientMedia from '../models/ClientMedia.js';
import PortfolioItem from '../models/PortfolioItem.js';
import PortfolioUpload from '../models/PortfolioUpload.js';
import WorkFootage from '../models/WorkFootage.js';
import { OLD_CLIENT_FOLDER } from '../utils/clientMedia.js';
import { escapeRegex } from '../utils/escapeRegex.js';
import { PART_FOLDERS } from '../utils/workFootage.js';

const MON = 'Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec';
const MONTH = /^(January|February|March|April|May|June|July|August|September|October|November|December) \d{4}$/;
const DAY = new RegExp(`^\\d{1,2} (${MON}) \\d{2}$`);
const BRIDE = new RegExp(`\\S \\d{1,2} (${MON}) \\d{2}( \\(\\d+\\))?$`); // "Amina K 10 Dec 26", "… (2)"
const SHOOT = /^Shoot( |$)/;
const PARTS = new Set(Object.values(PART_FOLDERS));
const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const UPLOAD_ALIVE_MS = 24 * 3600e3;

const listed = async (path) => {
  const all = (await patient(() => D.listFolder(path))).map((e) => ({ name: e.name, folder: e['.tag'] === 'folder', path: e.path_display ?? `${path}/${e.name}` }));
  return all.sort((a, b) => (a.name < b.name ? -1 : 1));
};

/** How many files are in [path], however deep. */
const filesIn = async (path) => {
  let n = 0;
  for (const e of await listed(path)) n += e.folder ? await filesIn(e.path) : 1;
  return n;
};

/** Where the CRM's raw folder [path] of the bride [bride] is from now on ('' = it is no such folder, or is right already). */
const rawOf = (bride, path) => {
  const p = String(path ?? '');
  if (low(p) === low(bride)) return `${p}/${PART_FOLDERS.raw}`;
  const day = low(parentOf(p)) === low(bride) ? p.slice(bride.length + 1) : '';
  return DAY.test(day) ? `${p.slice(0, bride.length)}/${PART_FOLDERS.raw}/${day}` : '';
};

// ── the plan (reads only) ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** What is to be done in the bride's folder [bride] → { path, moves: [{ from, to, folder, files }], records: [{ from, to }], pages, left, files } */
const planBride = async (bride) => {
  const moves = [];
  const left = [];
  let files = 0;
  let stays = false; // a folder in it that is not ours to remove, empty or not
  const file = (e, to) => {
    files += 1;
    moves.push({ from: e.path, to: `${to}/${e.name}`, folder: false, files: 1 });
  };
  const folder = async (e, to) => {
    const n = await filesIn(e.path);
    files += n;
    if (n) moves.push({ from: e.path, to, folder: true, files: n });
  };
  for (const e of await listed(bride)) {
    if (!e.folder) file(e, `${bride}/${PART_FOLDERS.raw}`);
    else if (e.name === OLD_CLIENT_FOLDER) await folder(e, `${bride}/${PART_FOLDERS.client}`);
    else if (DAY.test(e.name)) {
      for (const x of await listed(e.path)) {
        if (!x.folder) file(x, `${bride}/${PART_FOLDERS.raw}/${e.name}`);
        else if (x.name === PART_FOLDERS.edited) await folder(x, `${bride}/${PART_FOLDERS.edited}/${e.name}`);
        else if (x.name === OLD_CLIENT_FOLDER) await folder(x, `${bride}/${PART_FOLDERS.client}`);
        else if (SHOOT.test(x.name)) {
          const n = await filesIn(x.path);
          files += n;
          stays = true;
          moves.push({ from: x.path, to: `${bride}/${x.name}`, folder: true, files: n });
        }
        else {
          files += await filesIn(x.path);
          stays = true;
          left.push({ path: x.path, why: 'a folder made by hand' });
        }
      }
    } else if (PARTS.has(e.name)) files += await filesIn(e.path);
    else {
      files += await filesIn(e.path);
      stays = true;
      if (!SHOOT.test(e.name)) left.push({ path: e.path, why: 'a folder made by hand' });
    }
  }
  // what the CRM remembers of these folders, and the upload pages that still drop their files straight into them
  const at = under(bride);
  const records = new Map();
  const pages = [];
  for (const r of await WorkFootage.find({ $or: [{ folderPath: at }, { 'folders.path': at }, { 'links.folderPath': at }] }).select('folderPath fileRequestId uploadPath folders links').lean()) {
    for (const p of [r.folderPath, ...(r.folders ?? []).map((f) => f.path), ...(r.links ?? []).map((l) => l.folderPath)]) {
      const to = rawOf(bride, p);
      if (to) records.set(p, to);
    }
    const page = (p, id, field, key) => pages.push({ id, model: 'WorkFootage', doc: idOf(r), field, from: p, to: uploadPageFolder(shown(rawOf(bride, p) || p).split('/').join(' · '), key) });
    if (r.fileRequestId && !r.uploadPath && at.test(r.folderPath ?? '')) page(r.folderPath, r.fileRequestId, 'uploadPath', idOf(r));
    (r.folders ?? []).forEach((f, i) => {
      if (f.fileRequestId && !f.uploadPath && at.test(f.path)) page(f.path, f.fileRequestId, `folders.${i}.uploadPath`, idOf(f));
    });
  }
  for (const c of await ClientMedia.find({ folderPath: at }).select('bookingId folderPath fileRequestId uploadPath').lean()) {
    const to = `${bride}/${PART_FOLDERS.client}`;
    if (c.folderPath.split('/').pop() === OLD_CLIENT_FOLDER) records.set(c.folderPath, to);
    if (c.fileRequestId && !c.uploadPath) pages.push({ id: c.fileRequestId, model: 'ClientMedia', doc: idOf(c), field: 'uploadPath', from: c.folderPath, to: uploadPageFolder(to.split('/').slice(-2).join(' · '), idOf(c.bookingId)) });
  }
  return { path: bride, moves, records: [...records].map(([from, to]) => ({ from, to })), pages, left, files, empty: !files && !stays };
};

/** Is a file on its way into [bride] (from the app, or fetched by Dropbox from a link)? */
const uploading = async (bride) =>
  !!(await PortfolioUpload.exists({ state: 'open', path: under(bride), updatedAt: { $gt: new Date(Date.now() - UPLOAD_ALIVE_MS) } })) || !!(await PortfolioItem.exists({ 'gather.state': 'pending', 'gather.path': under(bride) }));

/** What would be done, changing nothing → { brides: [planBride…], empty: [bride folders with nothing in them], left: [{ path, why }], right } */
export const planTidy = async () => {
  const root = D.dropboxRoot().replace(/\/+$/, '');
  const out = { brides: [], left: [], right: 0 };
  for (const artist of await foldersIn(root)) {
    for (const month of (await foldersIn(artist.path)).filter((f) => MONTH.test(f.name) || f.name === 'No date')) {
      for (const b of await foldersIn(month.path)) {
        if (!BRIDE.test(b.name)) {
          out.left.push({ path: b.path, why: 'not a folder the CRM named' });
          continue;
        }
        if (await uploading(b.path)) {
          out.left.push({ path: b.path, why: 'a file is being uploaded into it — run this again later' });
          continue;
        }
        const p = await planBride(b.path);
        out.left.push(...p.left);
        if (p.empty || p.moves.length || p.records.length || p.pages.length || (await emptyParts(b.path)).length) out.brides.push(p);
        else out.right += 1;
      }
    }
  }
  return out;
};

// ── doing it ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The CRM's own folders in the bride's folder [bride] with no file in them (never one made by hand, or a shoot's). */
const emptyParts = async (bride) => {
  const out = [];
  for (const e of await foldersIn(bride)) if ((PARTS.has(e.name) || e.name === OLD_CLIENT_FOLDER || DAY.test(e.name)) && !(await filesIn(e.path))) out.push(e.path);
  return out;
};

/** [path] and the empty folders in it are removed, the deepest first; one with a file in it stays. */
const removeEmpty = async (path) => {
  for (const e of await foldersIn(path)) await removeEmpty(e.path);
  return patient(() => D.deleteEmptyFolder(path));
};

/** Every saved path that IS [from] (not one under it) → [to], written to the journal first. */
const rename1 = async (journal, from, to) => {
  const same = new RegExp(`^${escapeRegex(from)}$`, 'i');
  const docs = [];
  for (const [Model, fields] of PATHS) {
    for (const doc of await Model.collection.find({ $or: fields.map((f) => ({ [f]: same })) }).toArray()) {
      const was = {};
      const walk = (v, key) => {
        if (typeof v === 'string') {
          if (key && same.test(v)) was[key] = v;
        } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${key}.${i}`));
        else if (v && typeof v === 'object' && (v.constructor === Object || !v.constructor)) for (const [k, x] of Object.entries(v)) walk(x, key ? `${key}.${k}` : k);
      };
      walk(doc, '');
      if (Object.keys(was).length) docs.push({ model: Model.modelName, id: idOf(doc), was });
    }
  }
  if (!docs.length) return;
  journal.add({ from, to, stage: 'saved', merged: true, docs });
  for (const d of docs) await mongoose.model(d.model).collection.updateOne({ _id: new mongoose.Types.ObjectId(d.id), ...d.was }, { $set: Object.fromEntries(Object.keys(d.was).map((k) => [k, to])) });
  // Marketing's link of the day's files opens the raw folder now (never the finished ones waiting for the Creative Director)
  if (await patient(() => D.pathExists(to))) await relink(to);
};

/** Does [plan]. Stops (that bride put back) when a link of the CRM's that opened stops opening → { done, removed, stopped, problems } */
export const applyTidy = async (plan, journal, { log = () => {} } = {}) => {
  const problems = [];
  let done = 0;
  let removed = 0;
  for (const b of plan.brides) {
    const before = await opening(await linksUnder(b.path));
    const since = journal.entries().at(-1)?.id ?? 0;
    let stuck = '';
    for (const p of b.pages) {
      try {
        await patient(() => D.ensureFolder(p.to));
        await patient(() => D.moveFileRequest(p.id, p.to));
        journal.add({ from: p.from, to: p.to, stage: 'saved', page: { id: p.id, model: p.model, doc: p.doc, field: p.field } });
        await mongoose.model(p.model).collection.updateOne({ _id: new mongoose.Types.ObjectId(p.doc) }, { $set: { [p.field]: p.to } });
      } catch (e) {
        stuck = `"${shown(b.path)}" was left as it was: its upload page could not be moved (${e.message})`;
        break;
      }
    }
    if (stuck) {
      await undoRename(journal, { since, problems });
      problems.push(stuck);
      continue;
    }
    for (const m of b.moves) {
      if (!m.folder) await moveFile(journal, m.from, m.to);
      else {
        await moveInto(journal, m.from, m.to);
        if (SHOOT.test(m.to.split('/').pop())) await pointUploadPages(m.to, problems);
      }
    }
    for (const r of b.records) await rename1(journal, r.from, r.to);
    const used = new Set(await linksUnder(b.path));
    let broken = before.filter((u) => used.has(u));
    for (let i = 0; i < 4 && broken.length; i += 1) {
      if (i) await wait(LINK_PAUSE_MS);
      const ok = new Set(await opening(broken));
      broken = broken.filter((u) => !ok.has(u));
    }
    if (broken.length) {
      await undoRename(journal, { since, problems });
      return { done, removed, stopped: `${broken.length} of the CRM's ${before.length} links into "${shown(b.path)}" stopped opening, so that folder was put back.`, problems };
    }
    for (const path of await emptyParts(b.path)) if (await removeEmpty(path)) removed += 1;
    // the bride's folder, her month's and the artist's — only with nothing at all in them
    const root = D.dropboxRoot().replace(/\/+$/, '');
    for (let p = b.path; p.length > root.length && (await patient(() => D.deleteEmptyFolder(p))); p = parentOf(p)) removed += 1;
    done += 1;
    log(`  ✔ ${shown(b.path)}${b.empty ? '  (empty: removed)' : ''}`);
  }
  return { done, removed, stopped: '', problems };
};
