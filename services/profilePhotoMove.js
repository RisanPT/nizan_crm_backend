// ONE-TIME move (safe to run again; scripts/moveProfilePhotosToCloudinary.mjs): the profile photos artists set from 2026-12-11 to
// 2026-12-21 are in the company Dropbox and show at our own address (/api/artist-portfolio/photos/<token>). Since 2026-12-21 a new
// one is kept in Cloudinary (the user: "the profile picture need save to the cloudinary not in the dropbox" → "yes write the
// script"). This moves each Dropbox photo STILL IN USE — her current one, still on her profile — into Cloudinary (the same folder
// and naming as a new one, services/profilePhotos.js), makes the Cloudinary address her photo, and then removes the Dropbox file.
//
// Safe while the app is in use: each step only goes ahead if nothing changed meanwhile (she set or took off her photo, or HR set
// one) — otherwise the Cloudinary copy just made is removed again and the photo is left as it is. A failed one is listed and is
// tried again on the next run; a Dropbox file that could not be removed after a move is removed on the next run.
// Never touched: a photo HR set, a photo she replaced (the stories clean-up removes those), and every story file.
import ArtistPhoto from '../models/ArtistPhoto.js';
import Employee from '../models/Employee.js';
import { profilePhotoTokenOf } from '../utils/storyRules.js';
import { deleteDropboxFile } from './storyMedia.js';
import { deleteKeptPhoto, dropboxPhotoLink, profilePhotoName, saveProfilePhotoFile } from './profilePhotos.js';

const BLANK = ['', null];
const idOf = (v) => (v == null ? '' : String(v._id ?? v));

/**
 * What there is to do — writes nothing →
 * { toMove: [{ photo, employee }], notShown: [{ photo, employee, why }], leftovers: [photo], inCloudinary: n }
 *   toMove       her current photo, in Dropbox, still on her profile
 *   notShown     a current Dropbox photo no longer on her profile (HR set another, or she is gone) — left as it is
 *   leftovers    moved already, its Dropbox file still there (its removal failed) — removed by the move
 *   inCloudinary current photos already in Cloudinary only
 */
export const planProfilePhotoMove = async () => {
  const inDropbox = await ArtistPhoto.find({ current: true, path: { $nin: BLANK } }).sort({ createdAt: 1 }).lean();
  const people = await Employee.find({ _id: { $in: inDropbox.map((p) => p.employeeId) } }).select('name profileImage').lean();
  const byId = new Map(people.map((e) => [idOf(e), e]));
  const plan = { toMove: [], notShown: [], leftovers: [], inCloudinary: 0 };
  for (const photo of inDropbox) {
    if (photo.cloudinaryId) {
      plan.leftovers.push(photo);
      continue;
    }
    const employee = byId.get(idOf(photo.employeeId)) ?? null;
    if (!employee) plan.notShown.push({ photo, employee, why: 'her employee record is gone' });
    else if (profilePhotoTokenOf(employee.profileImage) !== photo.token) plan.notShown.push({ photo, employee, why: 'not her profile photo now (HR set another, or it was taken off)' });
    else plan.toMove.push({ photo, employee });
  }
  plan.inCloudinary = await ArtistPhoto.countDocuments({ current: true, cloudinaryId: { $nin: BLANK }, path: { $in: BLANK } });
  return plan;
};

/** The Dropbox file of a moved photo is removed → true when it is gone (the record then forgets it). */
const dropDropboxFile = async (photo) => {
  if (!(await deleteDropboxFile(photo.path))) return false;
  await ArtistPhoto.updateOne({ _id: photo._id, path: photo.path }, { $set: { path: '' } });
  return true;
};

/**
 * Moves them (see the top of the file) → { plan, moved: [{ name, url }], failed: [{ name, why }], changed: [name],
 * dropboxLeft: n (moved, but the Dropbox file is still there — removed on the next run), leftoversRemoved: n }.
 * [log] is told about each photo as it goes.
 */
export const moveProfilePhotos = async ({ log = () => {} } = {}) => {
  const plan = await planProfilePhotoMove();
  const out = { plan, moved: [], failed: [], changed: [], dropboxLeft: 0, leftoversRemoved: 0 };

  for (const { photo, employee } of plan.toMove) {
    const name = employee.name || idOf(employee);
    let kept;
    try {
      kept = await saveProfilePhotoFile(await dropboxPhotoLink(photo.path), { name: profilePhotoName(photo.employeeId) });
    } catch (err) {
      out.failed.push({ name, why: String(err?.message ?? err) });
      log(`  ✗ ${name}: ${err?.message ?? err}`);
      continue;
    }
    // still her current photo, not moved by another run meanwhile?
    const marked = await ArtistPhoto.updateOne({ _id: photo._id, current: true, cloudinaryId: { $in: BLANK } }, { $set: { cloudinaryId: kept.publicId, url: kept.url } });
    if (!marked.modifiedCount) {
      await deleteKeptPhoto({ cloudinaryId: kept.publicId });
      out.changed.push(name);
      log(`  – ${name}: changed meanwhile — left as it is`);
      continue;
    }
    // and still on her profile? (only then is the Cloudinary address put there)
    const shown = await Employee.updateOne({ _id: employee._id, profileImage: employee.profileImage }, { $set: { profileImage: kept.url } });
    if (!shown.modifiedCount) {
      await ArtistPhoto.updateOne({ _id: photo._id, cloudinaryId: kept.publicId }, { $set: { cloudinaryId: '', url: '' } });
      await deleteKeptPhoto({ cloudinaryId: kept.publicId });
      out.changed.push(name);
      log(`  – ${name}: her profile changed meanwhile — left as it is`);
      continue;
    }
    if (!(await dropDropboxFile(photo))) out.dropboxLeft += 1;
    out.moved.push({ name, url: kept.url });
    log(`  ✓ ${name}`);
  }

  for (const photo of plan.leftovers) {
    if (await dropDropboxFile(photo)) out.leftoversRemoved += 1;
    else out.dropboxLeft += 1;
  }
  return out;
};
