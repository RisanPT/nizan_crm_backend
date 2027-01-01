// A shoot's folder in the company Dropbox, and the gallery's own copies (2026-12-17, Portfolio automation). Paths and names:
// utils/shootFolder.js. Every step is skipped quietly while Dropbox is not connected (people paste links, as before) or its switch is
// off (Portfolio Management → Setup → Automation). Nothing here deletes a file.
//
//   prepareShootFolder — the shoot's number (SH-0042), its folder with 01 Raw / 02 Edits / 03 Final, and an upload page into 01 Raw
//   pickUpRaw          — counts the camera files in 01 Raw → one "Raw footage" asset kept up to date; raw arrived = production done
//   pickUpEdits        — a file put in 02 Edits named "Reel 1…" becomes Reel 1's next version (in review); others wait as "unsorted"
//   copyToFinal        — an approved edit's file copied into 03 Final (from the company Dropbox, or fetched by Dropbox from its link)
//   shareWithEditors / unshareEditors — editors with a Dropbox email get the shoot folder on their computer while they edit it
//   gather*            — a pasted gallery video gets a company copy in its work's "Edited" folder (Dropbox fetches it itself)
import mongoose from 'mongoose';
import MarketingShoot from '../models/MarketingShoot.js';
import MarketingAsset from '../models/MarketingAsset.js';
import ShootEdit from '../models/ShootEdit.js';
import PortfolioItem from '../models/PortfolioItem.js';
import Booking from '../models/Booking.js';
import Employee from '../models/Employee.js';
import WorkFootage from '../models/WorkFootage.js';
import ClientMedia from '../models/ClientMedia.js';
import Counter from '../models/Counter.js';
import { MarketingTeamMember } from '../models/MarketingEod.js';
import * as D from './dropbox.js';
import * as F from '../utils/shootFolder.js';
import { artistFolderPath, editedFolderOf, folderLabel, shootOfMakeupBooking, workDayName } from '../utils/workFootage.js';
import { escapeRegex } from '../utils/escapeRegex.js';
import { dayTeamOf, workDaysOf } from '../utils/galleryWorks.js';
import { nextStatus } from '../utils/shootEdits.js';
import { loadPortfolioSettings } from './portfolioSettings.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
// the day's team (its lead's folder is the work's main one) needs the staff and the days
export const WORK_FOLDER_FIELDS =
  'bookingNumber customerName service workType shootId selectedDates bookingDate serviceStart bookingItems.selectedDates assignedStaff.employeeId assignedStaff.artistName assignedStaff.roleType bookingItems.assignedStaff.employeeId bookingItems.assignedStaff.artistName bookingItems.assignedStaff.roleType';
const BOOKING_FIELDS = WORK_FOLDER_FIELDS;
const problemText = (e) => String(e?.message ?? e ?? 'Dropbox trouble').slice(0, 300);

/** May the automation use Dropbox for [switchKey]? */
const on = async (switchKey) => D.dropboxEnabled() && (await loadPortfolioSettings()).switches[switchKey] !== false;

/** The shoot's number, given once (atomic counter) → the code. */
export const ensureShootCode = async (shoot) => {
  if (shoot.code) return shoot.code;
  const c = await Counter.findOneAndUpdate({ _id: 'shoot' }, { $inc: { seq: 1 } }, { upsert: true, new: true });
  const code = F.shootCode(c.seq);
  const r = await MarketingShoot.updateOne({ _id: shoot._id, code: { $in: ['', null] } }, { $set: { code } });
  if (r.modifiedCount) return code;
  return (await MarketingShoot.findById(shoot._id).select('code').lean())?.code ?? code;
};

/** The folder + its three parts + the raw upload page — once. → the shoot's dropbox part, or null (Dropbox off / switch off). */
export const prepareShootFolder = async (shootOrId, { force = false } = {}) => {
  const shoot = shootOrId?.shootDate ? shootOrId : await MarketingShoot.findById(idOf(shootOrId)).lean();
  if (!shoot) return null;
  if (!shoot.code) shoot.code = await ensureShootCode(shoot);
  if (!force && !(await on('dropboxFolders'))) return null;
  if (!D.dropboxEnabled()) return null;
  if (shoot.dropbox?.path && shoot.dropbox?.rawRequestUrl) return shoot.dropbox;
  try {
    const work = shoot.bookingId ? await Booking.findById(shoot.bookingId).select(BOOKING_FIELDS).lean() : null;
    // its own makeup booking is not a work it sits in — that booking's folder IS this one (workFolderOf)
    const booking = work && !shootOfMakeupBooking(work) ? work : null;
    const main = booking && !shoot.dropbox?.path ? await workFolderOf(booking, String(shoot.shootDate ?? '')) : null;
    const base = shoot.dropbox?.path || F.shootFolderPath(D.dropboxRoot(), shoot, booking, main ? { lead: main.owner, days: workDaysOf(booking), nth: main.nth } : {});
    for (const part of ['raw', 'edits', 'final']) await D.ensureFolder(F.subPath(base, part));
    const fr = shoot.dropbox?.rawRequestUrl ? { url: shoot.dropbox.rawRequestUrl, id: shoot.dropbox.rawRequestId } : await D.createFileRequest(F.subPath(base, 'raw'), `Raw · ${shoot.code} · ${shoot.title}`);
    const set = { 'dropbox.path': base, 'dropbox.rawRequestUrl': fr.url, 'dropbox.rawRequestId': fr.id ?? '', 'dropbox.preparedAt': new Date(), 'dropbox.problem': '' };
    await MarketingShoot.updateOne({ _id: shoot._id }, { $set: set });
    return { ...(shoot.dropbox ?? {}), path: base, rawRequestUrl: fr.url, rawRequestId: fr.id ?? '' };
  } catch (e) {
    await MarketingShoot.updateOne({ _id: shoot._id }, { $set: { 'dropbox.problem': problemText(e) } });
    return null;
  }
};

/** The lead of [day] of [booking] (the day's team, lead first; else the lead of its first day) → { id, name } or null. */
export const leadOf = (booking, day) => {
  const m = dayTeamOf(booking, day)[0] ?? dayTeamOf(booking, workDaysOf(booking)[0] ?? '')[0];
  return m ? { id: m.id || '', name: String(m.name ?? '').trim() } : null;
};

/** The artist whose folder it is: [who] = { id, name } (the name the booking has for her), or null = the day's lead. → { id, name } or null */
const personOf = (booking, day, who) => {
  if (!who) return leadOf(booking ?? {}, day);
  const member = who.id ? dayTeamOf(booking ?? {}, day).find((m) => m.id && m.id === String(who.id)) : null;
  return { id: String(who.id ?? ''), name: String(member?.name || who.name || '').trim() };
};

const folderFor = (booking, day, person, { owner = person?.name ?? '', nth = 1 } = {}) => {
  const path = artistFolderPath(D.dropboxRoot(), booking ?? {}, day, owner, workDaysOf(booking ?? {}), { nth, part: 'raw' });
  return { path, name: folderLabel(path, D.dropboxRoot()), title: workDayName(booking ?? {}, day), artist: person?.name ?? '', employeeId: person?.id || null, owner, nth };
};

/**
 * Whose folder, and where (utils/workFootage.js artistFolderPath — Artist → Month → Bride → Raw), worked out from the booking alone, to SHOW
 * before anything is in it; files go where workFolderOf / folderOnRecord say. [who] = { id, name } an artist of the work (her own folder),
 * or null = the work's MAIN folder (the day's lead). A Marketing shoot's makeup booking: the folder named after its shoot.
 * → { path, name (where it is, under the root — what an artist looks for), title (the work day's name, whoever's folder:
 *     "2026-12-27 · Amina K · BK-1"), artist (as the booking names her: portfolio credits go by it), employeeId, owner (the name on
 *     the artist's folder), nth (2 = the second bride of that name, artist and day) }
 */
export const workFolderNow = (booking, day, who = null) => folderFor(booking, day, personOf(booking, day, who));

/** Is the bride's folder [path] another booking's (a bride of the same name, artist and day)? Dropbox does not tell "Amina" from "amina". */
const isAnotherWorks = async (path, bookingId) => {
  if (!bookingId) return false;
  const inside = new RegExp(`^${escapeRegex(path)}(/|$)`, 'i');
  const others = { bookingId: { $nin: [bookingId, null] } };
  const found = await Promise.all([
    WorkFootage.exists({ ...others, 'folders.path': inside }),
    ClientMedia.exists({ ...others, folderPath: inside }),
    PortfolioItem.exists({ ...others, dropboxPath: inside }), // the Creative Director's files, on a work without footage
    MarketingShoot.exists({ ...others, 'dropbox.path': inside }),
  ]);
  return found.some(Boolean);
};

/**
 * A work day's Dropbox folder, for files → what workFolderNow gives, with: the artist's folder named as the STAFF LIST has her (one
 * folder per artist, however an older booking spells her), and "(2)" on the bride's folder when that name is another bride's already.
 * A Marketing shoot's makeup booking has no folder of its own: its artists' footage and edits go in its SHOOT's folder — the one the
 * shoot saved (so a renamed shoot is still one folder), else the one it will make. [booking] with WORK_FOLDER_FIELDS.
 */
export const workFolderOf = async (booking, day, who = null) => {
  if (shootOfMakeupBooking(booking)) {
    const shoot = await MarketingShoot.findById(booking.shootId).select('code title shootDate dropbox.path').lean();
    if (shoot) {
      const path = shoot.dropbox?.path || F.shootFolderPath(D.dropboxRoot(), shoot);
      const name = path.split('/').pop();
      return { path, name, title: name, artist: '', employeeId: null };
    }
  }
  const person = personOf(booking, day, who);
  const staff = mongoose.isValidObjectId(person?.id) ? await Employee.findById(person.id).select('name').lean() : null;
  const owner = String(staff?.name ?? '').trim() || (person?.name ?? '');
  const whole = (nth) => artistFolderPath(D.dropboxRoot(), booking ?? {}, day, owner, workDaysOf(booking ?? {}), { whole: true, nth });
  let nth = 1;
  while (nth < 50 && (await isAnotherWorks(whole(nth), booking?._id))) nth += 1;
  return folderFor(booking, day, person, { owner, nth });
};

/**
 * The folder of [f]'s artist already on the day's record [rec], if she has one: once used, it stays hers for that day — a work begun
 * before the folders were renamed (2026-12-28), or whose bride was renamed since, is never split over two folders. A Marketing shoot's
 * makeup booking has one folder, the shoot's. → an entry of rec.folders, or null
 */
export const keptFolder = (rec, f, booking) => {
  const all = rec?.folders ?? [];
  return all.find((x) => x.path === f.path) ?? (f.employeeId ? all.find((x) => idOf(x.employeeId) === String(f.employeeId)) : null) ?? (shootOfMakeupBooking(booking) ? all[0] : null) ?? null;
};

/** Every folder a work day's files can be in: the one made before 2026-12-23 (rec.folderPath) and each artist's.
 *  → [{ path, artist, uploadPath (where her upload page drops its files: services/uploadPages.js, when it has a place of its own) }] */
export const recordFolders = (rec) => {
  const out = [];
  const seen = new Set();
  for (const f of [...(rec?.folderPath ? [{ path: rec.folderPath, artist: '', uploadPath: rec.uploadPath }] : []), ...(rec?.folders ?? [])]) {
    if (!f?.path || seen.has(f.path)) continue;
    seen.add(f.path);
    out.push({ path: f.path, artist: f.artist ?? '', ...(f.uploadPath ? { uploadPath: f.uploadPath } : {}) });
  }
  return out;
};

/**
 * [who]'s folder of this day (null = the main one), kept on the day's record [rec] (a WorkFootage document — added, not saved), so the
 * day's files are read from it from then on. → { path, name, artist, employeeId, entry }
 */
export const folderOnRecord = async (rec, booking, day, who = null) => {
  const kept = keptFolder(rec, workFolderNow(booking, day, who), booking);
  // a shoot's makeup booking: the shoot's saved folder decides (it may have been made, or changed, since)
  if (kept && !shootOfMakeupBooking(booking)) return { ...workFolderNow(booking, day, who), path: kept.path, name: folderLabel(kept.path, D.dropboxRoot()), artist: kept.artist, entry: kept };
  const f = await workFolderOf(booking, day, who);
  let entry = (rec.folders ?? []).find((x) => x.path === f.path);
  if (!entry) {
    rec.folders.push({ employeeId: f.employeeId || null, artist: f.artist, path: f.path });
    entry = rec.folders[rec.folders.length - 1];
  }
  return { ...f, entry };
};

/** The camera files in 01 Raw → the shoot's raw count, size, first-arrival time and one "Raw footage" asset. → { added, total } */
export const pickUpRaw = async (shootOrId) => {
  const shoot = shootOrId?.shootDate ? shootOrId : await MarketingShoot.findById(idOf(shootOrId)).lean();
  if (!shoot?.dropbox?.path || !D.dropboxEnabled()) return { added: 0, total: 0 };
  const rawPath = F.subPath(shoot.dropbox.path, 'raw');
  try {
    const entries = (await D.listFolder(rawPath)).filter((e) => e['.tag'] === 'file' && F.isFootageFile(e.name));
    const seen = new Set(shoot.dropbox.rawSeen ?? []);
    const added = entries.filter((e) => !seen.has(e.path_display));
    const bytes = entries.reduce((t, e) => t + (Number(e.size) || 0), 0);
    const set = { 'dropbox.rawFiles': entries.length, 'dropbox.rawBytes': bytes, 'dropbox.checkedAt': new Date(), 'dropbox.problem': '' };
    if (entries.length && !shoot.dropbox.rawAt) set['dropbox.rawAt'] = new Date();
    await MarketingShoot.updateOne({ _id: shoot._id }, { $set: set, ...(added.length ? { $push: { 'dropbox.rawSeen': { $each: added.map((e) => e.path_display), $slice: -3000 } } } : {}) });
    if (entries.length) {
      // one asset stands for the raw folder: the shoot's "footage captured" (its size), opened as the folder
      let url = '';
      try {
        url = await D.sharedLinkFor(rawPath);
      } catch {
        url = shoot.dropbox.rawRequestUrl;
      }
      const fields = { title: `Raw footage · ${entries.length} file${entries.length === 1 ? '' : 's'} · ${shoot.title}`.slice(0, 200), sizeMb: Math.round((bytes / 1e6) * 10) / 10, url };
      const existing = await MarketingAsset.findOne({ shootId: shoot._id, tags: 'raw-folder' }).select('_id').lean();
      if (existing) await MarketingAsset.updateOne({ _id: existing._id }, { $set: fields });
      else await MarketingAsset.create({ ...fields, brand: shoot.brand ?? 'main', kind: 'other', media: 'video', stage: 'raw', tags: ['raw-folder'], shootId: shoot._id, bookingId: shoot.bookingId ?? null, ownerName: 'Dropbox' });
    }
    return { added: added.length, total: entries.length };
  } catch (e) {
    await MarketingShoot.updateOne({ _id: shoot._id }, { $set: { 'dropbox.problem': problemText(e) } });
    return { added: 0, total: 0, problem: problemText(e) };
  }
};

/** Files in 02 Edits → versions of the edits they are named after; the rest wait as "unsorted". → { attached, unsorted } */
export const pickUpEdits = async (shootOrId, moveEdit) => {
  const shoot = shootOrId?.shootDate ? shootOrId : await MarketingShoot.findById(idOf(shootOrId)).lean();
  if (!shoot?.dropbox?.path || !D.dropboxEnabled()) return { attached: 0, unsorted: 0 };
  try {
    const entries = (await D.listFolder(F.subPath(shoot.dropbox.path, 'edits'))).filter((e) => e['.tag'] === 'file' && F.isFootageFile(e.name));
    const seen = new Set(shoot.dropbox.editsSeen ?? []);
    const fresh = entries.filter((e) => !seen.has(e.path_display));
    if (!fresh.length) return { attached: 0, unsorted: 0 };
    const edits = await ShootEdit.find({ shootId: shoot._id, status: { $ne: 'cancelled' } }).lean();
    let attached = 0;
    const unsorted = [];
    for (const f of fresh) {
      const e = F.matchEditByName(f.name, edits.map((x) => ({ ...x, id: idOf(x) })));
      const step = e ? nextStatus(e, 'version', { reviewer: true }) : { ok: false };
      if (!e || !step.ok) {
        unsorted.push({ path: f.path_display, name: f.name, size: Number(f.size) || 0, at: new Date() });
        continue;
      }
      const r = await attachFile({ edit: e, path: f.path_display, name: f.name, byName: e.editorName || 'Dropbox', moveEdit });
      if (r.ok) attached += 1;
      else unsorted.push({ path: f.path_display, name: f.name, size: Number(f.size) || 0, at: new Date() });
    }
    await MarketingShoot.updateOne(
      { _id: shoot._id },
      { $push: { 'dropbox.editsSeen': { $each: fresh.map((f) => f.path_display), $slice: -3000 }, ...(unsorted.length ? { 'dropbox.unsorted': { $each: unsorted, $slice: -100 } } : {}) }, $set: { 'dropbox.checkedAt': new Date() } },
    );
    return { attached, unsorted: unsorted.length };
  } catch (e) {
    await MarketingShoot.updateOne({ _id: shoot._id }, { $set: { 'dropbox.problem': problemText(e) } });
    return { attached: 0, unsorted: 0, problem: problemText(e) };
  }
};

/** A company-Dropbox file becomes [edit]'s next version (a shared link for the player). */
export const attachFile = async ({ edit, path, name, byName, actor = null, moveEdit }) => {
  const step = nextStatus(edit, 'version', { reviewer: true });
  if (!step.ok) return step;
  let url;
  try {
    url = await D.sharedLinkFor(path);
  } catch (e) {
    return { ok: false, message: problemText(e), code: 502 };
  }
  const version = { url, dropboxPath: path, fileName: name, note: '', at: new Date(), byName: byName ?? actor?.name ?? '', by: actor?._id ?? null };
  return moveEdit(edit, { action: 'version', to: step.status, version }, actor);
};

/** An approved edit's file → 03 Final ("Reel 1 · Title.mp4"); the gallery asset then points at the final copy. Quiet. */
export const copyToFinal = async (editOrId) => {
  try {
    if (!(await on('finalCopies'))) return null;
    const edit = editOrId?.shootId ? editOrId : await ShootEdit.findById(idOf(editOrId)).lean();
    if (!edit || edit.status !== 'approved') return null;
    const shoot = await MarketingShoot.findById(edit.shootId).lean();
    const base = shoot?.dropbox?.path || (await prepareShootFolder(shoot))?.path;
    if (!base) return null;
    const last = (edit.versions ?? [])[(edit.versions ?? []).length - 1];
    if (!last) return null;
    const ext = F.extOf(last.fileName) || F.extOf(last.dropboxPath) || (edit.output === 'reels' || edit.output === 'films' ? 'mp4' : 'jpg');
    const to = `${F.subPath(base, 'final')}/${F.finalFileName({ title: edit.title, shootTitle: shoot.title, ext })}`;
    if (last.dropboxPath) {
      const path = await D.copyFile(last.dropboxPath, to);
      await finishFinal(edit, path);
      return path;
    }
    // a pasted link: Dropbox fetches the file itself
    const r = await D.saveUrl(to, F.directDownloadUrl(last.url));
    if (r.done) await finishFinal(edit, r.path);
    else await ShootEdit.updateOne({ _id: edit._id }, { $set: { finalJobId: r.jobId } });
    return r.path ?? null;
  } catch (e) {
    console.error('copyToFinal failed:', problemText(e));
    return null;
  }
};

const finishFinal = async (edit, path) => {
  await ShootEdit.updateOne({ _id: edit._id }, { $set: { finalPath: path, finalJobId: '' } });
  if (!edit.assetId) return;
  try {
    const url = await D.sharedLinkFor(path);
    await MarketingAsset.updateOne({ _id: edit.assetId }, { $set: { url } });
  } catch {
    /* the asset keeps the version's link */
  }
};

/** Final copies Dropbox is still fetching from a link: done ones are recorded. */
export const checkFinalJobs = async () => {
  if (!D.dropboxEnabled()) return 0;
  const waiting = await ShootEdit.find({ finalJobId: { $nin: ['', null] } }).limit(50).lean();
  let done = 0;
  for (const e of waiting) {
    const s = await D.saveUrlStatus(e.finalJobId);
    if (s.state === 'complete') {
      await finishFinal(e, s.path);
      done += 1;
    } else if (s.state === 'failed') await ShootEdit.updateOne({ _id: e._id }, { $set: { finalJobId: '' } });
  }
  return done;
};

/** Editors (with a Dropbox email) of the shoot's open edits get its folder; each once. → how many were added. */
export const shareWithEditors = async (shootOrId) => {
  try {
    if (!(await on('editorAccess'))) return 0;
    const shoot = shootOrId?.shootDate ? shootOrId : await MarketingShoot.findById(idOf(shootOrId)).lean();
    if (!shoot?.dropbox?.path || ['completed', 'cancelled'].includes(shoot.status)) return 0;
    const ids = await ShootEdit.distinct('editorMemberId', { shootId: shoot._id, status: { $in: ['to_edit', 'editing', 'changes', 'in_review'] }, editorMemberId: { $ne: null } });
    if (!ids.length) return 0;
    const members = await MarketingTeamMember.find({ _id: { $in: ids }, dropboxEmail: { $nin: ['', null] } }).select('dropboxEmail').lean();
    const have = new Set((shoot.dropbox.members ?? []).filter((m) => !m.removedAt).map((m) => m.email));
    const todo = members.filter((m) => !have.has(m.dropboxEmail));
    if (!todo.length) return 0;
    const folderId = shoot.dropbox.sharedFolderId || (await D.shareFolder(shoot.dropbox.path));
    let added = 0;
    for (const m of todo) {
      await D.addFolderMember(folderId, m.dropboxEmail);
      await MarketingShoot.updateOne({ _id: shoot._id }, { $set: { 'dropbox.sharedFolderId': folderId }, $push: { 'dropbox.members': { memberId: m._id, email: m.dropboxEmail, addedAt: new Date(), removedAt: null } } });
      added += 1;
    }
    return added;
  } catch (e) {
    console.error('shareWithEditors failed:', problemText(e));
    return 0;
  }
};

/** A shoot completed some days ago: its editors leave the folder (the company keeps every file). → how many left. */
export const unshareEditors = async (shoot) => {
  const folderId = shoot?.dropbox?.sharedFolderId;
  if (!folderId || !D.dropboxEnabled()) return 0;
  let n = 0;
  for (const m of shoot.dropbox.members ?? []) {
    if (m.removedAt) continue;
    try {
      if (await D.removeFolderMember(folderId, m.email)) {
        await MarketingShoot.updateOne({ _id: shoot._id, 'dropbox.members.email': m.email }, { $set: { 'dropbox.members.$.removedAt': new Date() } });
        n += 1;
      }
    } catch (e) {
      console.error('unshareEditors failed:', problemText(e));
    }
  }
  return n;
};

// ── the gallery's videos: a company copy of each pasted link ─────────────────────────────────────────────────────────────────
const GATHERABLE = { origin: 'link', dropboxPath: { $in: ['', null] }, status: { $nin: ['removed'] } };

/** Where a gallery item's company copy goes: the folder of its artist ([artist] = { id, name }; else the work's lead) for its work day —
 *  the one the day already uses, when it has one → Edited/<its file name>. */
export const gatherPathOf = async (item, booking, artist = null) => {
  const day = item.workDay || '';
  const name = (item.fileName || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').trim() || `Video ${idOf(item).slice(-6)}.${item.mediaType === 'image' ? 'jpg' : 'mp4'}`;
  const rec = booking?._id && day ? await WorkFootage.findOne({ bookingId: booking._id, day }).select('folders').lean() : null;
  const kept = rec ? keptFolder(rec, workFolderNow(booking, day, artist), booking) : null;
  return `${editedFolderOf(kept?.path ?? (await workFolderOf(booking ?? {}, day, artist)).path)}/${name}`;
};

/** The dry run: how many gallery items are pasted links without a company copy, and their state. */
export const gatherCounts = async () => {
  const [waiting, pending, done, failed] = await Promise.all([
    PortfolioItem.countDocuments({ ...GATHERABLE, 'gather.state': { $exists: false } }),
    PortfolioItem.countDocuments({ 'gather.state': 'pending' }),
    PortfolioItem.countDocuments({ 'gather.state': 'done' }),
    PortfolioItem.countDocuments({ 'gather.state': 'failed' }),
  ]);
  const uploads = await PortfolioItem.countDocuments({ origin: 'upload' });
  return { toCopy: waiting, copying: pending, copied: done, failed, alreadyInCompany: uploads };
};

/** One step of the gather: Dropbox's jobs checked, then up to [batch] new copies started. → { started, done, failed } */
export const gatherStep = async ({ batch = 20 } = {}) => {
  const out = { started: 0, done: 0, failed: 0 };
  if (!D.dropboxEnabled()) return out;
  const settings = await loadPortfolioSettings();
  if (!settings.switches.keepCompanyCopies) return out;
  // jobs Dropbox is running
  for (const it of await PortfolioItem.find({ 'gather.state': 'pending' }).select('gather').limit(50).lean()) {
    const s = await D.saveUrlStatus(it.gather.jobId);
    if (s.state === 'complete') {
      await PortfolioItem.updateOne({ _id: it._id }, { $set: { dropboxPath: s.path || it.gather.path, 'gather.state': 'done', 'gather.at': new Date() } });
      out.done += 1;
    } else if (s.state === 'failed') {
      await PortfolioItem.updateOne({ _id: it._id }, { $set: { 'gather.state': 'failed', 'gather.error': s.error ?? 'failed', 'gather.at': new Date() } });
      out.failed += 1;
    }
  }
  // new ones (oldest first, so the gather goes through everything in order and can stop and go on)
  const items = await PortfolioItem.find({ ...GATHERABLE, 'gather.state': { $exists: false } }).sort({ createdAt: 1 }).limit(batch).select('link fileName mediaType workDay bookingId artistIds').lean();
  const bookings = await Booking.find({ _id: { $in: items.map((i) => i.bookingId).filter(Boolean) } }).select(BOOKING_FIELDS).lean();
  const byId = new Map(bookings.map((b) => [idOf(b), b]));
  const artistIds = [...new Set(items.map((i) => idOf(i.artistIds?.[0])).filter(Boolean))];
  const names = new Map((artistIds.length ? await Employee.find({ _id: { $in: artistIds } }).select('name').lean() : []).map((e) => [idOf(e), e.name ?? '']));
  for (const it of items) {
    const first = idOf(it.artistIds?.[0]);
    const path = await gatherPathOf(it, byId.get(idOf(it.bookingId)), first ? { id: first, name: names.get(first) ?? '' } : null);
    try {
      const r = await D.saveUrl(path, F.directDownloadUrl(it.link));
      if (r.done) {
        await PortfolioItem.updateOne({ _id: it._id }, { $set: { dropboxPath: r.path, gather: { state: 'done', path: r.path, at: new Date() } } });
        out.done += 1;
      } else {
        await PortfolioItem.updateOne({ _id: it._id }, { $set: { gather: { state: 'pending', jobId: r.jobId, path, at: new Date() } } });
      }
      out.started += 1;
    } catch (e) {
      await PortfolioItem.updateOne({ _id: it._id }, { $set: { gather: { state: 'failed', path, error: problemText(e), at: new Date() } } });
      out.failed += 1;
    }
  }
  return out;
};

/** Failed copies are tried again (a manager's "Try the failed ones again"). → how many. */
export const retryFailedGathers = async () => (await PortfolioItem.updateMany({ 'gather.state': 'failed' }, { $unset: { gather: '' } })).modifiedCount;

export const isValidId = (v) => mongoose.isValidObjectId(v);
