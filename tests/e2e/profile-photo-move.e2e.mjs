// End-to-end check of the ONE-TIME move of the artists' profile photos from Dropbox into Cloudinary (services/profilePhotoMove.js,
// scripts/moveProfilePhotosToCloudinary.mjs; the user, 2026-12-21). A stand-in Dropbox on this machine and a stand-in Cloudinary
// (nothing leaves). Local throwaway DB (127.0.0.1:27099) only. The script itself is run from a folder with no .env.
// Run: node tests/e2e/profile-photo-move.e2e.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';

for (const k of ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN']) {
  process.env[k] = '';
}
const DB = 'mongodb://127.0.0.1:27099/profile_photo_move_e2e';
await mongoose.connect(DB);
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
const Employee = (await import(new URL('models/Employee.js', root))).default;
const ArtistPhoto = (await import(new URL('models/ArtistPhoto.js', root))).default;
const noCloudinary = () => assert.equal(process.env.CLOUDINARY_API_SECRET, '', 'SAFETY: config/cloudinary.js must not have been loaded');

// ── a stand-in Dropbox: files, short-lived links, removals (one path can be made to refuse its removal once) ──
const dbx = { files: new Map(), links: new Map(), n: 0, deleted: [], refuseDelete: new Set() };
const dropbox = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== 'Bearer test-token') return send(401, { error_summary: 'invalid_access_token' });
    const path = req.url.replace(/^\/2\//, '');
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    if (path === 'files/get_temporary_link') {
      if (!dbx.files.has(body.path)) return send(409, { error_summary: 'path/not_found/..' });
      dbx.n += 1;
      const link = `https://e2e${dbx.n}.dl.dropboxusercontent.com/cd/0/get/${dbx.n}/file`;
      dbx.links.set(link, body.path);
      return send(200, { link, metadata: { path_display: body.path } });
    }
    if (path === 'files/delete_v2') {
      if (dbx.refuseDelete.delete(body.path)) return send(500, { error_summary: 'internal_error/..' });
      if (!dbx.files.has(body.path)) return send(409, { error_summary: 'path_lookup/not_found/..' });
      dbx.files.delete(body.path);
      dbx.deleted.push(body.path);
      return send(200, { metadata: { path_display: body.path } });
    }
    return send(409, { error_summary: `unknown/${path}` });
  });
});
dropbox.listen(0, '127.0.0.1');
await new Promise((r) => dropbox.once('listening', r));
const DROPBOX_URL = `http://127.0.0.1:${dropbox.address().port}`;
Object.assign(process.env, { DROPBOX_ACCESS_TOKEN: 'test-token', DROPBOX_API_URL: DROPBOX_URL, DROPBOX_CONTENT_URL: DROPBOX_URL, DROPBOX_ROOT: '/Team N Works' });

// ── a stand-in Cloudinary ──
const cld = { kept: new Map(), removed: [], failFor: new Set(), during: null };
const { _setProfilePhotoStore } = await import(new URL('services/profilePhotos.js', root));
_setProfilePhotoStore({
  save: async (source, { name }) => {
    const path = dbx.links.get(source);
    if (!path) throw new Error('Cloudinary could not fetch that link');
    if (cld.failFor.has(path)) throw new Error('Cloudinary is busy');
    await cld.during?.(path);
    const publicId = `team_n_profile_photos/${name}`;
    cld.kept.set(publicId, dbx.files.get(path));
    return { url: `https://res.cloudinary.com/test/image/upload/v1/${publicId}.jpg`, publicId };
  },
  remove: async (publicId) => {
    cld.removed.push(publicId);
    cld.kept.delete(publicId);
    return true;
  },
});
const { moveProfilePhotos, planProfilePhotoMove } = await import(new URL('services/profilePhotoMove.js', root));
noCloudinary();

// ── the people ──
const ORIGIN = 'https://api.example.com';
const HR_PHOTO = 'https://res.cloudinary.com/x/image/upload/v1/team_n_crm/hr.jpg';
const JPEG = (tag) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(tag)]);
/** An artist whose photo is in Dropbox (her current one, on her profile unless [profile] says otherwise). */
const withDropboxPhoto = async (name, { profile = null, current = true } = {}) => {
  const token = crypto.randomBytes(16).toString('hex');
  const path = `/Team N Works/Profile photos/${name} 2026-12-15 101500.jpg`;
  dbx.files.set(path, JPEG(name));
  const emp = await Employee.create({ name, department: 'Artists', artistRole: 'artist', profileImage: profile ?? `${ORIGIN}/api/artist-portfolio/photos/${token}` });
  const photo = await ArtistPhoto.create({ employeeId: emp._id, token, path, bytes: 100, current });
  return { emp, photo, path, token };
};
const fresh = async (x) => ({
  emp: await Employee.findById(x.emp._id).lean(),
  photo: await ArtistPhoto.findById(x.photo._id).lean(),
});
const CLD = /^https:\/\/res\.cloudinary\.com\/test\/image\/upload\/v1\/team_n_profile_photos\/artist_[a-f0-9]{24}_\d{14}_[a-f0-9]{6}\.jpg$/;

const asha = await withDropboxPhoto('Asha');
const bina = await withDropboxPhoto('Bina');
const hrChanged = await withDropboxPhoto('Chitra', { profile: HR_PHOTO }); // HR set another photo after hers
const replaced = await withDropboxPhoto('Devi', { current: false }); // one she replaced (the stories clean-up's job)
const missing = await withDropboxPhoto('Esha'); // its Dropbox file is gone (put back later)
dbx.files.delete(missing.path);
const busy = await withDropboxPhoto('Farah'); // Cloudinary fails the first time
cld.failFor.add(busy.path);
const racer = await withDropboxPhoto('Gita'); // HR changes her photo while it is being moved
const sticky = await withDropboxPhoto('Hema'); // Dropbox refuses to remove the file once
dbx.refuseDelete.add(sticky.path);
const inCloud = await Employee.create({ name: 'Indu', department: 'Artists', artistRole: 'artist', profileImage: 'https://res.cloudinary.com/test/image/upload/v1/team_n_profile_photos/artist_x.jpg' });
await ArtistPhoto.create({ employeeId: inCloud._id, token: crypto.randomBytes(16).toString('hex'), cloudinaryId: 'team_n_profile_photos/artist_x', url: inCloud.profileImage });
const hrOnly = await Employee.create({ name: 'Jaya', department: 'Artists', artistRole: 'artist', profileImage: HR_PHOTO });

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try {
    await fn();
    pass += 1;
    console.log(`  ✔ ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  ✘ ${name}\n    ${err.message}`);
  }
};

// the script itself, from a folder with no .env (so nothing but this throwaway DB is ever reached)
const SCRIPT = fileURLToPath(new URL('scripts/moveProfilePhotosToCloudinary.mjs', root));
const bare = mkdtempSync(join(os.tmpdir(), 'photo-move-'));
const runScript = (args, env = {}) =>
  new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT, ...args], { cwd: bare, env: { PATH: process.env.PATH, MONGO_URI: DB, ...env }, timeout: 60000 }, (err, stdout, stderr) =>
      resolve({ code: err ? err.code ?? 1 : 0, out: `${stdout}${stderr}` }),
    );
  });
const snapshot = async () => JSON.stringify([await Employee.find().sort({ _id: 1 }).lean(), await ArtistPhoto.find().sort({ _id: 1 }).lean()]);

console.log('The dry run');
await check('the plan: only her current Dropbox photo still on her profile is moved; the rest is listed and left', async () => {
  const plan = await planProfilePhotoMove();
  assert.deepEqual(plan.toMove.map((x) => x.employee.name).sort(), ['Asha', 'Bina', 'Esha', 'Farah', 'Gita', 'Hema']);
  assert.deepEqual(plan.notShown.map((x) => x.employee.name), ['Chitra']);
  assert.equal(plan.leftovers.length, 0);
  assert.equal(plan.inCloudinary, 1);
});
await check('the script\'s dry run lists them and writes nothing (Dropbox and Cloudinary never asked)', async () => {
  const before = await snapshot();
  const r = await runScript([]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Connected \(this machine\)\. Mode: DRY RUN/);
  assert.match(r.out, /To move into Cloudinary: 6/);
  assert.match(r.out, /· Asha/);
  assert.match(r.out, /Left as they are .*: 1\n {2}· Chitra — not her profile photo now/);
  assert.match(r.out, /Already only in Cloudinary: 1/);
  assert.match(r.out, /Dry run — nothing was changed/);
  assert.equal(await snapshot(), before);
  assert.equal(dbx.links.size, 0);
});
await check('--apply with no Dropbox in its .env changes nothing (said plainly)', async () => {
  const before = await snapshot();
  const r = await runScript(['--apply']);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Dropbox is not connected in this \.env .* Nothing was changed/);
  assert.equal(await snapshot(), before);
});
await check('--apply against a database that is not on this machine needs --live', async () => {
  const r = await runScript(['--apply'], { MONGO_URI: 'mongodb://db.example.com:27017/x' });
  assert.equal(r.code, 1);
  assert.match(r.out, /not on this machine.*add --live/);
});

console.log('The move');
let first;
await check('each one: copied into Cloudinary, made her photo, its Dropbox file removed', async () => {
  cld.during = async (path) => {
    if (path === racer.path) await Employee.updateOne({ _id: racer.emp._id }, { $set: { profileImage: HR_PHOTO } });
  };
  const lines = [];
  first = await moveProfilePhotos({ log: (l) => lines.push(l) });
  cld.during = null;
  assert.deepEqual(first.moved.map((m) => m.name).sort(), ['Asha', 'Bina', 'Hema']);
  for (const x of [asha, bina]) {
    const { emp, photo } = await fresh(x);
    assert.match(emp.profileImage, CLD);
    assert.ok(emp.profileImage.includes(String(x.emp._id)));
    assert.equal(photo.url, emp.profileImage);
    assert.equal(photo.current, true);
    assert.equal(photo.path, '', 'the Dropbox file is forgotten once removed');
    assert.ok(dbx.deleted.includes(x.path));
    assert.deepEqual(cld.kept.get(photo.cloudinaryId), JPEG(x.emp.name), 'the same photo');
  }
  assert.ok(lines.some((l) => l.includes('✓ Asha')));
});
await check('a failed one is listed and left exactly as it was', async () => {
  assert.deepEqual(first.failed.map((f) => f.name).sort(), ['Esha', 'Farah']);
  assert.match(first.failed.find((f) => f.name === 'Esha').why, /no such file/);
  for (const x of [missing, busy]) {
    const { emp, photo } = await fresh(x);
    assert.equal(emp.profileImage, x.emp.profileImage);
    assert.equal(photo.cloudinaryId, '');
    assert.equal(photo.path, x.path);
  }
  assert.ok(dbx.files.has(busy.path));
});
await check('HR changed her photo while it was moving: the copy is removed again; nothing of hers changes', async () => {
  assert.deepEqual(first.changed, ['Gita']);
  const { emp, photo } = await fresh(racer);
  assert.equal(emp.profileImage, HR_PHOTO);
  assert.equal(photo.cloudinaryId, '');
  assert.equal(photo.url, '');
  assert.equal(photo.path, racer.path);
  assert.ok(dbx.files.has(racer.path));
  assert.equal(cld.removed.length, 1);
});
await check('Dropbox refused a removal: she has her Cloudinary photo; the file is removed on the next run', async () => {
  assert.equal(first.dropboxLeft, 1);
  const { emp, photo } = await fresh(sticky);
  assert.match(emp.profileImage, CLD);
  assert.equal(photo.path, sticky.path);
  assert.ok(dbx.files.has(sticky.path));
  assert.equal((await planProfilePhotoMove()).leftovers.length, 1);
});
await check('never touched: HR\'s photo, her photo already in Cloudinary, a photo she replaced', async () => {
  assert.equal((await Employee.findById(hrOnly._id).lean()).profileImage, HR_PHOTO);
  assert.equal((await Employee.findById(inCloud._id).lean()).profileImage, inCloud.profileImage);
  const { emp, photo } = await fresh(hrChanged);
  assert.equal(emp.profileImage, HR_PHOTO);
  assert.equal(photo.path, hrChanged.path);
  assert.ok(dbx.files.has(hrChanged.path));
  const r = await fresh(replaced);
  assert.equal(r.photo.current, false);
  assert.ok(dbx.files.has(replaced.path));
});
await check('run again: the failed ones move, the leftover Dropbox file goes, nothing is done twice', async () => {
  dbx.files.set(missing.path, JPEG('Esha')); // its file is back
  cld.failFor.clear(); // Cloudinary is fine again
  const keptBefore = cld.kept.size;
  const again = await moveProfilePhotos();
  assert.deepEqual(again.moved.map((m) => m.name).sort(), ['Esha', 'Farah']);
  assert.equal(again.leftoversRemoved, 1);
  assert.equal(again.dropboxLeft, 0);
  assert.equal(cld.kept.size, keptBefore + 2);
  assert.equal((await fresh(sticky)).photo.path, '');
  assert.ok(!dbx.files.has(sticky.path));
  const third = await moveProfilePhotos();
  assert.equal(third.moved.length + third.failed.length + third.changed.length + third.leftoversRemoved, 0);
  const plan = await planProfilePhotoMove();
  assert.deepEqual(plan.notShown.map((x) => x.employee.name).sort(), ['Chitra', 'Gita']);
  assert.equal(plan.inCloudinary, 6); // Asha, Bina, Hema, Esha, Farah + Indu (already there)
});
await check('a moved photo she later replaces is removed from Cloudinary — and from Dropbox when its file was still there', async () => {
  const { deleteKeptPhoto } = await import(new URL('services/profilePhotos.js', root));
  const p = (await fresh(asha)).photo;
  assert.equal(await deleteKeptPhoto(p), true);
  assert.ok(cld.removed.includes(p.cloudinaryId));
  assert.equal(await deleteKeptPhoto({ cloudinaryId: 'team_n_profile_photos/both', path: replaced.path }), true);
  assert.ok(cld.removed.includes('team_n_profile_photos/both'));
  assert.ok(dbx.deleted.includes(replaced.path));
});

console.log('HR changes her photo');
await check('HR replacing or taking off a photo she set lets hers go (the clean-up removes it); HR\'s own photo, or no change: nothing', async () => {
  const { releaseOwnPhoto } = await import(new URL('services/profilePhotos.js', root));
  const own = 'https://res.cloudinary.com/test/image/upload/v1/team_n_profile_photos/artist_k.jpg';
  const kavya = await Employee.create({ name: 'Kavya', department: 'Artists', artistRole: 'artist', profileImage: own });
  await ArtistPhoto.create({ employeeId: kavya._id, token: crypto.randomBytes(16).toString('hex'), cloudinaryId: 'team_n_profile_photos/artist_k', url: own });
  assert.equal(await releaseOwnPhoto(kavya._id, own, own), 0, 'no change');
  assert.equal(await releaseOwnPhoto(kavya._id, HR_PHOTO, ''), 0, 'HR\'s photo taken off');
  assert.equal(await releaseOwnPhoto(kavya._id, '', HR_PHOTO), 0, 'no photo before');
  assert.equal(await ArtistPhoto.countDocuments({ employeeId: kavya._id, current: true }), 1);
  assert.equal(await releaseOwnPhoto(kavya._id, own, HR_PHOTO), 1);
  assert.equal(await ArtistPhoto.countDocuments({ employeeId: kavya._id, current: true }), 0);
  assert.equal(await ArtistPhoto.countDocuments({ employeeId: kavya._id, current: false }), 1, 'kept until the clean-up removes its file');
});

noCloudinary();
rmSync(bare, { recursive: true, force: true });
await mongoose.connection.dropDatabase();
await mongoose.disconnect();
dropbox.close();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
