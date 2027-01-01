// ONE TIME (scripts/renameDropboxFolders.mjs; the user, 2026-12-28: "rename the existing folders, we can't understand"): the works'
// folders made before the Artist → Month → Bride layout (utils/workFootage.js artistFolderPath) get its names —
//   "2026-12/2026-12-10 · BK-7 · Amina K · Bridal"        (until 2026-12-23: one folder for everybody)   → the LEAD artist's folder
//   "2026-12/Anagha/2026-12-10 · Amina K · BK-7[/2026-12-11]"   (2026-12-23 to 2026-12-28: one per artist)     → that artist's folder
//   both → "Anagha/December 2026/Amina K 10 Dec 26[/11 Dec 26]"
// Files keep their names; Shoots/, Stories/ and every folder that is not one of the above stay as they are, and so does a folder whose
// booking is not found (listed). Two folders that become one are put together, a file whose name is taken there gets " (1)"; nothing is
// ever overwritten, and only old folders with nothing left in them are removed.
//
// What the CRM remembers follows: every saved path (PATHS below), and the upload pages are pointed at their folder's new place. The shared
// links saved in the CRM are tried before and after each folder: if one that opened stops opening, that folder goes back and the job stops.
// Every move is written to a journal first, so a run that was cut short goes on where it stopped, and all of it can be undone.
import mongoose from 'mongoose';
import * as D from './dropbox.js';
import { leadOf, WORK_FOLDER_FIELDS } from './shootDropbox.js';
import { collectUploads } from './uploadPages.js';
import Booking from '../models/Booking.js';
import ClientMedia from '../models/ClientMedia.js';
import Employee from '../models/Employee.js';
import MarketingAsset from '../models/MarketingAsset.js';
import MarketingShoot from '../models/MarketingShoot.js';
import PortfolioItem from '../models/PortfolioItem.js';
import PortfolioUpload from '../models/PortfolioUpload.js';
import ShootEdit from '../models/ShootEdit.js';
import WorkEdit from '../models/WorkEdit.js';
import WorkFootage from '../models/WorkFootage.js';
import { OLD_CLIENT_FOLDER as CLIENT_FOLDER } from '../utils/clientMedia.js';
import { escapeRegex } from '../utils/escapeRegex.js';
import { dayTeamOf, workDaysOf } from '../utils/galleryWorks.js';
import { artistFolderPath, cleanName, dayFolderName, folderLabel, NO_ARTIST_FOLDER, shootOfMakeupBooking } from '../utils/workFootage.js';

/** Where the CRM keeps Dropbox paths of a work's files. (A record found by one of these has every path in it changed, wherever it is.) */
export const PATHS = [
  [WorkFootage, ['folderPath', 'folders.path', 'files.path', 'links.folderPath']],
  [ClientMedia, ['folderPath', 'files.path']],
  [MarketingShoot, ['dropbox.path', 'dropbox.rawSeen', 'dropbox.editsSeen', 'dropbox.unsorted.path']],
  [PortfolioItem, ['dropboxPath', 'gather.path', 'raw.path', 'versions.dropboxPath']],
  [PortfolioUpload, ['path', 'savedPath']],
  [ShootEdit, ['versions.dropboxPath', 'finalPath']],
  [WorkEdit, ['versions.dropboxPath']],
];

const MONTH = /^\d{4}-\d{2}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DATED = /^(\d{4}-\d{2}-\d{2}) · (.+)$/;
const idOf = (v) => (v == null ? '' : String(v._id ?? v));
export const low = (s) => String(s ?? '').trim().toLowerCase();
export const parentOf = (p) => p.slice(0, p.lastIndexOf('/'));
export const under = (path) => new RegExp(`^${escapeRegex(path)}(/|$)`, 'i'); // Dropbox does not tell capitals apart
export const LINK_PAUSE_MS = Number(process.env.DROPBOX_RENAME_PAUSE_MS ?? 3000);
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Dropbox asking to slow down (or not reached for a moment) is waited for, not a failure. */
export const patient = async (fn, { tries = 6, pause = 2000 } = {}) => {
  for (let i = 1; ; i += 1) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries || !['rate', 'network', 'http'].includes(e?.code)) throw e;
      await wait(pause * i);
    }
  }
};

/** The folders in [path], by name — not in the order Dropbox lists them, so the rename does exactly what the preview showed. */
export const foldersIn = async (path) =>
  (await patient(() => D.listFolder(path)))
    .filter((e) => e['.tag'] === 'folder')
    .map((e) => ({ name: e.name, path: e.path_display ?? `${path}/${e.name}` }))
    .sort((a, b) => (a.name < b.name ? -1 : 1));

// ── the plan (reads only) ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** The booking a folder is: the CRM's own record of it, else the booking number in its name. → a booking or null */
const bookingOf = async (path, name) => {
  const at = under(path);
  const rec = (await WorkFootage.findOne({ $or: [{ folderPath: at }, { 'folders.path': at }] }).select('bookingId').lean()) ?? (await ClientMedia.findOne({ folderPath: at }).select('bookingId').lean());
  const byRecord = rec ? await Booking.findById(rec.bookingId).select(WORK_FOLDER_FIELDS).lean() : null;
  if (byRecord) return byRecord;
  const parts = name.split(' · ').map((s) => s.trim()).filter(Boolean);
  const found = await Booking.find({ bookingNumber: { $in: parts } }).select(WORK_FOLDER_FIELDS).limit(2).lean();
  return found.length === 1 ? found[0] : null;
};

/** The staff list's name of [person] { id, name } — what her folder is called. */
const staffName = async (person) => {
  const e = mongoose.isValidObjectId(person?.id) ? await Employee.findById(person.id).select('name').lean() : null;
  return String(e?.name ?? '').trim() || String(person?.name ?? '').trim();
};

/**
 * What would be renamed, changing nothing → { moves: [{ from, to }] in the order they are done, left: [{ path, why }], old: the folders
 * that should be empty afterwards }.
 */
export const planRename = async () => {
  const root = D.dropboxRoot().replace(/\/+$/, '');
  const moves = [];
  const left = [];
  const old = [];
  const owner = new Map(); // a bride's new folder → its booking
  /** Whose is the bride's folder [path]: a booking's id, 'somebody' (it is there, but the CRM does not know it), or '' (free). */
  const ownerOf = async (path, mine) => {
    if (owner.has(low(path))) return owner.get(low(path));
    const q = under(path);
    const known = await Promise.all([WorkFootage.distinct('bookingId', { 'folders.path': q }), WorkFootage.distinct('bookingId', { folderPath: q }), ClientMedia.distinct('bookingId', { folderPath: q }), PortfolioItem.distinct('bookingId', { dropboxPath: q }), MarketingShoot.distinct('bookingId', { 'dropbox.path': q })]);
    const ids = known.flat().map(idOf).filter(Boolean);
    if (ids.length) return ids.find((x) => x !== mine) ?? mine;
    return (await patient(() => D.pathExists(path))) ? 'somebody' : '';
  };
  /** The bride's folder for [booking]: "Amina K 10 Dec 26", or "… (2)" when that one is another bride's. */
  const brideFolder = async (booking, day, artist) => {
    const mine = idOf(booking);
    for (let nth = 1; ; nth += 1) {
      const path = artistFolderPath(root, booking, day, artist, workDaysOf(booking), { whole: true, nth });
      if (![mine, ''].includes(await ownerOf(path, mine))) continue;
      owner.set(low(path), mine);
      return path;
    }
  };
  const checked = async (path, name) => {
    const booking = await bookingOf(path, name);
    if (!booking) left.push({ path, why: 'no booking found for it' });
    else if (shootOfMakeupBooking(booking)) left.push({ path, why: "a Marketing shoot's makeup" });
    else return booking;
    return null;
  };

  const top = await foldersIn(root);
  for (const month of top.filter((f) => MONTH.test(f.name)).sort((a, b) => a.name.localeCompare(b.name))) {
    old.push(month.path);
    for (const f of await foldersIn(month.path)) {
      const dated = DATED.exec(f.name);
      if (dated) {
        // one folder for everybody → the lead artist's
        const booking = await checked(f.path, f.name);
        if (!booking) continue;
        const day = dated[1];
        const artist = await staffName(leadOf(booking, day));
        const bride = await brideFolder(booking, day, artist);
        const several = artistFolderPath(root, booking, day, artist, workDaysOf(booking)) !== artistFolderPath(root, booking, day, artist, workDaysOf(booking), { whole: true });
        const to = several ? `${bride}/${dayFolderName(day)}` : bride;
        // the bride's own photos are of the whole booking: never in a day's folder
        if (several && (await foldersIn(f.path)).some((x) => x.name === CLIENT_FOLDER)) moves.push({ from: `${f.path}/${CLIENT_FOLDER}`, to: `${bride}/${CLIENT_FOLDER}` });
        moves.push({ from: f.path, to });
        continue;
      }
      // an artist's folder of the month, a folder per bride in it
      old.push(f.path);
      for (const b of await foldersIn(f.path)) {
        const d = DATED.exec(b.name);
        if (!d) {
          left.push({ path: b.path, why: 'not a folder the CRM named' });
          continue;
        }
        const booking = await checked(b.path, b.name);
        if (!booking) continue;
        const rec = await WorkFootage.findOne({ bookingId: booking._id, 'folders.path': under(b.path) }).select('folders').lean();
        const kept = (rec?.folders ?? []).find((x) => under(b.path).test(x.path));
        const team = workDaysOf(booking).flatMap((day) => dayTeamOf(booking, day));
        const same = team.find((m) => low(cleanName(m.name, 60)) === low(f.name));
        const person = f.name === NO_ARTIST_FOLDER ? leadOf(booking, d[1]) : { id: idOf(kept?.employeeId) || same?.id || '', name: f.name };
        const to = await brideFolder(booking, d[1], await staffName(person));
        for (const s of await foldersIn(b.path)) if (DAY.test(s.name)) moves.push({ from: s.path, to: `${b.path}/${dayFolderName(s.name)}` });
        moves.push({ from: b.path, to });
      }
    }
  }
  const others = top.filter((f) => !MONTH.test(f.name)).map((f) => f.name);
  return { root, moves, left, old: old.reverse(), others };
};

/** "Anagha/December 2026/Amina K 10 Dec 26" — [path] as the lists show it. */
export const shown = (path) => folderLabel(path, D.dropboxRoot());

// ── what the CRM remembers ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Every string in [doc] at or under [from], as { 'files.3.path': its new value } */
const changesIn = (doc, from, to) => {
  const at = under(from);
  const set = {};
  const was = {};
  const walk = (v, key) => {
    if (typeof v === 'string') {
      if (key && at.test(v)) {
        set[key] = `${to}${v.slice(from.length)}`;
        was[key] = v;
      }
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${key}.${i}`));
    else if (v && typeof v === 'object' && (v.constructor === Object || !v.constructor)) for (const [k, x] of Object.entries(v)) walk(x, key ? `${key}.${k}` : k);
  };
  walk(doc, '');
  return { set, was };
};

/** Every saved path at or under [from] → under [to] → the records changed, with what was there: [{ model, id, was }]. A record changed
 *  meanwhile is read again, never overwritten. */
export const repath = async (from, to) => {
  const out = [];
  for (const [Model, fields] of PATHS) {
    const or = { $or: fields.map((f) => ({ [f]: under(from) })) };
    for (let round = 0; round < 5; round += 1) {
      const docs = await Model.collection.find(or).toArray();
      if (!docs.length) break;
      for (const doc of docs) {
        const { set, was } = changesIn(doc, from, to);
        if (!Object.keys(set).length) continue;
        const r = await Model.collection.updateOne({ _id: doc._id, ...was }, { $set: set });
        if (r.modifiedCount) out.push({ model: Model.modelName, id: idOf(doc), was });
      }
    }
  }
  return out;
};

/** The upload pages that drop their files straight into a folder at or under [path] (a page with a place of its own stays there) → [{ id, path }] (called after repath: the records have the new paths). */
const uploadPagesUnder = async (path) => {
  const at = under(path);
  const out = [];
  for (const r of await WorkFootage.find({ $or: [{ folderPath: at }, { 'folders.path': at }] }).select('folderPath fileRequestId uploadPath folders').lean()) {
    if (r.fileRequestId && !r.uploadPath && at.test(r.folderPath)) out.push({ id: r.fileRequestId, path: r.folderPath });
    for (const f of r.folders ?? []) if (f.fileRequestId && !f.uploadPath && at.test(f.path)) out.push({ id: f.fileRequestId, path: f.path });
  }
  for (const r of await ClientMedia.find({ folderPath: at, fileRequestId: { $nin: ['', null] }, uploadPath: { $in: ['', null] } }).select('folderPath fileRequestId').lean()) out.push({ id: r.fileRequestId, path: r.folderPath });
  for (const s of await MarketingShoot.find({ 'dropbox.path': at, 'dropbox.rawRequestId': { $nin: ['', null] } }).select('dropbox').lean()) out.push({ id: s.dropbox.rawRequestId, path: `${s.dropbox.path}/01 Raw` });
  return out;
};

/** The shared links the CRM opens files and folders at or under [path] by. */
export const linksUnder = async (path) => {
  const at = under(path);
  const urls = new Set();
  for (const r of await WorkFootage.find({ $or: [{ folderPath: at }, { 'folders.path': at }] }).select('folderPath links').lean()) for (const l of r.links ?? []) if (l.source === 'dropbox' && at.test(l.folderPath || r.folderPath)) urls.add(l.url);
  for (const p of await PortfolioItem.find({ origin: 'upload', $or: [{ dropboxPath: at }, { 'versions.dropboxPath': at }] }).select('dropboxPath link versions').lean()) {
    if (at.test(p.dropboxPath ?? '')) urls.add(p.link);
    for (const v of p.versions ?? []) if (at.test(v.dropboxPath ?? '')) urls.add(v.link);
  }
  for (const Model of [ShootEdit, WorkEdit]) for (const e of await Model.find({ 'versions.dropboxPath': at }).select('versions').lean()) for (const v of e.versions ?? []) if (at.test(v.dropboxPath ?? '')) urls.add(v.url);
  return [...urls].filter((u) => /^https:\/\/([a-z0-9-]+\.)*dropbox\.com\//i.test(u ?? ''));
};

/** Marketing's link of the footage folder [path] → the folder's own link now (its old one died with a folder put together with another). */
export const relink = async (path) => {
  for (const rec of await WorkFootage.find({ $or: [{ folderPath: path }, { 'links.folderPath': path }] })) {
    for (const l of rec.links) {
      if (l.source !== 'dropbox' || (l.folderPath || rec.folderPath) !== path) continue;
      const url = await patient(() => D.sharedLinkFor(path));
      if (url === l.url) continue;
      await WorkFootage.updateOne({ _id: rec._id, 'links._id': l._id }, { $set: { 'links.$.url': url } }, { timestamps: false });
      if (l.assetId) await MarketingAsset.updateOne({ _id: l.assetId, url: l.url }, { $set: { url } }, { timestamps: false });
    }
  }
};

export const opening = async (urls) => {
  const ok = [];
  for (const u of urls) if (await patient(() => D.sharedLinkOpens(u))) ok.push(u);
  return ok;
};

// ── doing it ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The journal: [lines] = what an earlier run wrote (each { id, from, to, stage }); [write] = adds a line. A move is written as 'moving'
 * before Dropbox is asked, 'moved' once it is there, 'saved' when the CRM's records follow, 'undone' when it was put back.
 */
export const journalOf = (lines = [], write = () => {}) => {
  const by = new Map();
  for (const l of lines) by.set(l.id, { ...by.get(l.id), ...l });
  let next = Math.max(0, ...by.keys()) + 1;
  return {
    entries: () => [...by.values()].sort((a, b) => a.id - b.id),
    add: (e) => {
      const line = { id: next, ...e };
      next += 1;
      by.set(line.id, line);
      write(line);
      return line;
    },
    stage: (e, stage, more = {}) => {
      const line = { ...e, ...more, stage };
      by.set(e.id, line);
      write(line);
      return line;
    },
  };
};

/** One move in Dropbox and in the CRM's records → { conflict } (something is at [to] already: nothing moved). */
const step = async (journal, from, to) => {
  let e = journal.add({ from, to, stage: 'moving' });
  await patient(() => D.ensureFolder(parentOf(to)));
  const r = await patient(() => D.movePath(from, to));
  if (r.conflict || r.missing) {
    journal.stage(e, 'undone');
    return { conflict: !!r.conflict };
  }
  e = journal.stage(e, 'moved', { to: r.path });
  await repath(e.from, e.to);
  journal.stage(e, 'saved');
  return { conflict: false };
};

/** "clip.mp4" → "clip (2).mp4" */
const numberedName = (name, n) => name.replace(/(\.[^.]*)?$/, (ext) => ` (${n})${ext}`);

/** The file [from] becomes [to], or "… (1)" when a file of that name is there. */
export const moveFile = async (journal, from, to) => {
  const at = to.lastIndexOf('/') + 1;
  for (let n = 0; n < 200 && (await step(journal, from, n ? `${to.slice(0, at)}${numberedName(to.slice(at), n)}` : to)).conflict; n += 1);
};

/** [from] becomes [to]; when [to] is there already, what is in [from] is put in it (folders of one name together, files beside each other). */
export const moveInto = async (journal, from, to) => {
  if (!(await step(journal, from, to)).conflict) return;
  for (const e of await patient(() => D.listFolder(from))) {
    const path = e.path_display ?? `${from}/${e.name}`;
    if (e['.tag'] === 'folder') await moveInto(journal, path, `${to}/${e.name}`);
    else await moveFile(journal, path, `${to}/${e.name}`);
  }
  if (await patient(() => D.deleteEmptyFolder(from))) {
    // the folder itself (a record that names it, an upload page into it) → where its files are now
    const line = journal.add({ from, to, stage: 'moved', merged: true });
    const docs = await repath(from, to);
    journal.stage(line, 'saved', { docs });
    await relink(to);
  }
};

export const pointUploadPages = async (path, problems) => {
  for (const p of await uploadPagesUnder(path)) {
    try {
      const at = await patient(() => D.moveFileRequest(p.id, p.path));
      if (at && low(at) !== low(p.path)) problems.push(`The upload page of "${shown(p.path)}" still goes to "${shown(at)}".`);
    } catch (e) {
      problems.push(`The upload page of "${shown(p.path)}": ${e.message}`);
    }
  }
};

/** Puts the journal's moves after [since] back, the last one first (Dropbox and the CRM's records; the upload pages too). → how many */
export const undoRename = async (journal, { since = 0, problems = [], log = () => {} } = {}) => {
  let n = 0;
  for (const e of journal.entries().filter((x) => x.id > since && ['moved', 'saved'].includes(x.stage)).reverse()) {
    if (e.page) {
      // an upload page (services/dropboxTidy.js): drops its files where it did before; what came in meanwhile goes there too
      await patient(() => D.ensureFolder(e.from));
      await patient(() => D.moveFileRequest(e.page.id, e.from));
      await patient(() => collectUploads(e.to, e.from));
      await mongoose.model(e.page.model).collection.updateOne({ _id: new mongoose.Types.ObjectId(e.page.doc), [e.page.field]: e.to }, { $set: { [e.page.field]: '' } });
    } else if (e.merged) {
      await patient(() => D.ensureFolder(e.from));
      for (const d of e.docs ?? []) await mongoose.model(d.model).collection.updateOne({ _id: new mongoose.Types.ObjectId(d.id) }, { $set: d.was });
      await relink(e.from);
      await pointUploadPages(e.from, problems);
    } else {
      await patient(() => D.ensureFolder(parentOf(e.from)));
      const r = await patient(() => D.movePath(e.to, e.from));
      if (!r.path) {
        problems.push(`"${shown(e.to)}" could not go back to "${shown(e.from)}" (${r.conflict ? 'something is there' : 'it is not there any more'}).`);
        continue;
      }
      await repath(e.to, e.from);
      await pointUploadPages(e.from, problems);
      log(`  ↩ ${shown(e.to)}  →  ${shown(e.from)}`);
      // the new month's and artist's folder, when nothing is left in them
      const root = D.dropboxRoot().replace(/\/+$/, '');
      for (let p = parentOf(e.to); p.length > root.length && (await patient(() => D.deleteEmptyFolder(p))); p = parentOf(p));
    }
    journal.stage(e, 'undone');
    n += 1;
  }
  return n;
};

/** A run cut short between Dropbox and the CRM's records is finished first. → how many moves were finished */
export const finishCutShort = async (journal) => {
  let n = 0;
  for (const e of journal.entries()) {
    if (e.stage === 'moving') {
      if ((await patient(() => D.pathExists(e.from))) || !(await patient(() => D.pathExists(e.to)))) {
        journal.stage(e, 'undone');
        continue;
      }
    } else if (e.stage !== 'moved') continue;
    await repath(e.from, e.to);
    journal.stage(e, 'saved');
    n += 1;
  }
  return n;
};

/**
 * Does [plan]. Stops (that folder put back) when a link that opened stops opening → { done, stopped, problems, removed (the emptied old
 * folders) }.
 */
export const applyRename = async (plan, journal, { log = () => {} } = {}) => {
  const problems = [];
  let done = 0;
  for (const m of plan.moves) {
    const before = await opening(await linksUnder(m.from));
    const since = journal.entries().at(-1)?.id ?? 0;
    await moveInto(journal, m.from, m.to);
    // a link replaced (two folders put together) is not a broken one; Dropbox gets a moment before one is called broken
    const used = new Set(await linksUnder(m.to));
    let broken = before.filter((u) => used.has(u));
    for (let i = 0; i < 4 && broken.length; i += 1) {
      if (i) await wait(LINK_PAUSE_MS);
      const ok = new Set(await opening(broken));
      broken = broken.filter((u) => !ok.has(u));
    }
    if (broken.length) {
      await undoRename(journal, { since, problems });
      return { done, stopped: `${broken.length} of the CRM's ${before.length} links into "${shown(m.from)}" stopped opening after the move, so it was put back.`, problems, removed: 0 };
    }
    await pointUploadPages(m.to, problems);
    done += 1;
    log(`  ✔ ${shown(m.from)}  →  ${shown(m.to)}`);
  }
  let removed = 0;
  for (const path of plan.old) if (await patient(() => D.deleteEmptyFolder(path))) removed += 1;
  return { done, stopped: '', problems, removed };
};
