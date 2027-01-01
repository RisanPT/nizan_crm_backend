// End-to-end check of UPLOADING into the artists' portfolio from the app, and of a photo / video REJECTED FOR TRAINING — against a
// THROWAWAY local MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run against anything else and drops its database first) and a
// stand-in Dropbox on localhost:
//
//   mkdir -p /tmp/lead-e2e && mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/lead-e2e --fork --logpath /tmp/lead-e2e/log
//   node tests/e2e/portfolio-uploads.e2e.mjs
//
// An artist sends a raw video of her work day in pieces → it lands in that day's footage folder (Marketing's record sees it). The
// Creative Director sends an edited photo / film → the work's "Edited" folder → the gallery, or — marked Rejected with the reasons —
// kept out of it: she sees it in her own portfolio, marked, the heads in the Training list, nobody else. A gallery item can be marked
// Rejected later (or put back); the artists are told — and HR (the `hr` role and the HR department; admins get their copy): someone needs a
// training (services/trainingNeedNotify.js).
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import http from 'node:http';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'META_APP_SECRET', 'META_ACCESS_TOKEN', 'META_SYSTEM_TOKEN', 'DROPBOX_ACCESS_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN', 'DROPBOX_API_URL', 'DROPBOX_CONTENT_URL', 'DROPBOX_TOKEN_URL', 'DROPBOX_ROOT', 'PORTFOLIO_REMINDERS', 'VIDEO_THUMBS']) {
  process.env[k] = '';
}
process.env.VIDEO_THUMBS = 'off';
await mongoose.connect('mongodb://127.0.0.1:27099/portfolio_uploads_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const M = (n) => mongoose.model(n);
const [User, Employee, Booking, Item, Footage, Notification, Upload] = ['User', 'Employee', 'Booking', 'PortfolioItem', 'WorkFootage', 'Notification', 'PortfolioUpload'].map(M);
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
await import(new URL('utils/asyncErrors.js', root));
const { addDays, todayIst } = await import(new URL('utils/istDate.js', root));
const { CHUNK_BYTES } = await import(new URL('utils/portfolioUpload.js', root));
const { _setThumbCopier } = await import(new URL('services/portfolioThumbs.js', root));
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
// never Cloudinary: a photo's picture copy goes to a stand-in (config/cloudinary.js reads .env and must not be loaded)
const copies = [];
_setThumbCopier(async (src, name) => {
  copies.push({ src, name });
  return `https://res.cloudinary.com/test/${name}.jpg`;
});
const noCloudinary = () => assert.equal(process.env.CLOUDINARY_API_SECRET, '', 'SAFETY: config/cloudinary.js must not have been loaded');
noCloudinary();

// ── a stand-in Dropbox ──────────────────────────────────────────────────────
const dbx = { folders: new Set(), files: new Map(), sessions: new Map(), n: 0 };
const dirOf = (p) => p.slice(0, p.lastIndexOf('/'));
const CONTENT = ['files/upload_session/start', 'files/upload_session/append_v2', 'files/upload_session/finish'];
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
    if (CONTENT.includes(path)) {
      const arg = JSON.parse(req.headers['dropbox-api-arg']);
      const bytes = Buffer.concat(chunks);
      if (path === 'files/upload_session/start') {
        dbx.n += 1;
        const id = `sess${dbx.n}`;
        dbx.sessions.set(id, []);
        return send(200, { session_id: id });
      }
      const parts = dbx.sessions.get(arg.cursor.session_id);
      if (!parts) return send(409, { error_summary: 'not_found/..', error: { '.tag': 'not_found' } });
      const have = parts.reduce((a, b) => a + b.length, 0);
      if (arg.cursor.offset !== have) return send(409, { error_summary: 'incorrect_offset/..', error: { '.tag': 'incorrect_offset', correct_offset: have } });
      if (path === 'files/upload_session/append_v2') {
        parts.push(bytes);
        return send(200, null);
      }
      // finish: a name taken gets " (1)"
      let target = arg.commit.path;
      if (dbx.files.has(target)) target = target.replace(/(\.[^.]+)$/, ' (1)$1');
      dbx.folders.add(dirOf(target));
      dbx.files.set(target, { size: have, at: new Date().toISOString(), head: Buffer.concat(parts).subarray(0, 12) });
      dbx.sessions.delete(arg.cursor.session_id);
      return send(200, { name: target.split('/').pop(), path_display: target, size: have });
    }
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    if (path === 'files/create_folder_v2') {
      if (dbx.folders.has(body.path)) return send(409, { error_summary: 'path/conflict/folder/..' });
      dbx.folders.add(body.path);
      return send(200, { metadata: { path_display: body.path } });
    }
    if (path === 'files/list_folder') {
      if (!dbx.folders.has(body.path)) return send(409, { error_summary: 'path/not_found/..' });
      const entries = [...dbx.files.entries()].filter(([p]) => dirOf(p) === body.path).map(([p, f]) => ({ '.tag': 'file', name: p.split('/').pop(), path_display: p, size: f.size, client_modified: f.at }));
      return send(200, { entries, has_more: false });
    }
    if (path === 'sharing/create_shared_link_with_settings') {
      const name = body.path.split('/').pop();
      // a file's link, as Dropbox makes them now: /scl/fi/<id>/<name>?rlkey=…
      if (/\.[a-z0-9]+$/i.test(name)) return send(200, { url: `https://www.dropbox.com/scl/fi/f${encodeURIComponent(body.path).length}/${encodeURIComponent(name)}?rlkey=k1&dl=0` });
      return send(200, { url: `https://www.dropbox.com/scl/fo/d${encodeURIComponent(body.path).length}/x?rlkey=k2&dl=0` });
    }
    return send(409, { error_summary: `unknown/${path}` });
  });
});
dropbox.listen(0, '127.0.0.1');
await new Promise((r) => dropbox.once('listening', r));
const DROPBOX_URL = `http://127.0.0.1:${dropbox.address().port}`;
const dropboxOn = () => Object.assign(process.env, { DROPBOX_ACCESS_TOKEN: 'test-token', DROPBOX_API_URL: DROPBOX_URL, DROPBOX_CONTENT_URL: DROPBOX_URL });
const dropboxOff = () => Object.assign(process.env, { DROPBOX_ACCESS_TOKEN: '', DROPBOX_API_URL: '', DROPBOX_CONTENT_URL: '' });

// ── the app ─────────────────────────────────────────────────────────────────
const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/artist-portfolio', await imp('routes/artistPortfolioRoutes.js'));
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api/artist-portfolio`;
const call = async (method, path, who, body) => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...(who ? { authorization: `Bearer ${who.token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text };
};
const piece = async (who, id, offset, bytes) => {
  const res = await fetch(`${base}/uploads/${id}?offset=${offset}`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream', authorization: `Bearer ${who.token}` }, body: bytes });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json };
};

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try { await fn(); pass += 1; console.log(`  ✔ ${name}`); } catch (e) { failures.push(name); console.log(`  ✖ ${name}\n      ${String(e.stack ?? e.message).split('\n').slice(0, 8).join('\n      ')}`); }
};

let n = 0;
const login = async (name, role, { artistRole = 'artist', extra = {} } = {}) => {
  n += 1;
  const emp = await Employee.create({ name, department: 'Artists', artistRole });
  const user = await User.create({ name, email: `u${n}@e2e.test`, password: 'secret123', role, employeeId: emp._id, ...extra });
  return { emp, user, id: String(emp._id), token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const nihala = await login('Nihala P T', 'artist');
const fida = await login('Fida', 'artist');
const head = await login('Hasna Head', 'artist_head');
const cd = await login('Cyra CD', 'artist', { extra: { creativeDirector: true } });
const mkt = await login('Meera', 'marketing_admin');
const hr = await login('Hiba HR', 'hr');
// someone of the HR department with another role — HR too; an admin gets her copy of HR's notice (2026-12-17)
const hrDept = await (async () => {
  const p = await login('Hamna Staff', 'staff');
  await Employee.updateOne({ _id: p.emp._id }, { $set: { department: 'HR' } });
  return p;
})();
const admin = await login('Adil Admin', 'admin');

const today = todayIst();
const yesterday = addDays(today, -1);
const staff = (who, roleType, role = 'Team member') => ({ employeeId: who.emp._id, artistName: who.emp.name, roleType, role });
const raw = async (doc) => (await Booking.collection.insertOne({ status: 'confirmed', bookingItems: [], ...doc })).insertedId;
const B1 = await raw({ bookingNumber: 'BK-1', customerName: 'Amina K', service: 'Bridal Makeup', district: 'Kozhikode', selectedDates: [yesterday], assignedStaff: [staff(nihala, 'artist', 'Lead Artist')] });
const B2 = await raw({ bookingNumber: 'BK-2', customerName: 'Fathima Z', service: 'Party Makeup', selectedDates: [addDays(today, -3)], assignedStaff: [staff(fida, 'artist', 'Lead Artist'), staff(cd, 'artist')] });
const FUTURE = await raw({ bookingNumber: 'BK-4', customerName: 'Future Bride', service: 'Bridal Makeup', selectedDates: [addDays(today, 4)], assignedStaff: [staff(nihala, 'artist')] });

const video = (size) => {
  const b = Buffer.alloc(size, 7);
  Buffer.from([0, 0, 0, 0x20]).copy(b, 0);
  Buffer.from('ftypisom').copy(b, 4);
  return b;
};
const photo = (size) => {
  const b = Buffer.alloc(size, 3);
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]).copy(b, 0);
  return b;
};
/** Send [bytes] in pieces → the finish's answer. */
const sendAll = async (who, id, bytes) => {
  for (let off = 0; off < bytes.length; off += CHUNK_BYTES) {
    const r = await piece(who, id, off, bytes.subarray(off, Math.min(off + CHUNK_BYTES, bytes.length)));
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  return call('POST', `/uploads/${id}/finish`, who);
};
const notes = (who, type) => Notification.find({ recipient: who.user._id, ...(type ? { type } : {}) }).sort({ createdAt: 1 }).lean();
const idsOf = (r) => (r.body.posts ?? []).map((p) => p.id);
const textOf = (x) => x.message ?? x.body ?? '';
const hrNotes = (who = hr) => notes(who, 'training_needed');

console.log('Her raw videos, from the app');
await check('only her own work, a day that has come, a video, not too big — and Dropbox on', async () => {
  dropboxOff();
  const off = await call('POST', `/works/${B1}/videos`, nihala, { day: yesterday, fileName: 'IMG_1.MOV', size: 100 });
  assert.equal(off.status, 409);
  assert.match(off.body.message, /Dropbox is not connected/);
  dropboxOn();
  assert.equal((await call('POST', `/works/${B1}/videos`, fida, { day: yesterday, fileName: 'a.mp4', size: 100 })).status, 403, 'not her work');
  assert.equal((await call('POST', `/works/${B1}/videos`, mkt, { day: yesterday, fileName: 'a.mp4', size: 100 })).status, 403, 'not an artist');
  assert.match((await call('POST', `/works/${FUTURE}/videos`, nihala, { fileName: 'a.mp4', size: 100 })).body.message, /once the day has come/);
  const pic = await call('POST', `/works/${B1}/videos`, nihala, { day: yesterday, fileName: 'IMG_1.jpg', size: 100 });
  assert.equal(pic.status, 415);
  assert.match(pic.body.message, /Add photos/);
  assert.equal((await call('POST', `/works/${B1}/videos`, nihala, { day: yesterday, fileName: 'a.mp4', size: 3 * 1024 ** 3 })).status, 413);
});

let RAW;
await check('in pieces: each where the last ended (else 409 with where), only by her, the first piece really a video', async () => {
  const notVideo = await call('POST', `/works/${B1}/videos`, nihala, { day: yesterday, fileName: 'fake.mp4', size: 30 });
  assert.equal(notVideo.status, 201);
  const bad = await piece(nihala, notVideo.body.id, 0, photo(30));
  assert.deepEqual([bad.status, bad.body.message], [415, 'That file is not a video.']);
  assert.equal((await Upload.findById(notVideo.body.id).lean()).state, 'failed');
  assert.equal((await piece(nihala, notVideo.body.id, 0, video(30))).status, 410, 'closed');

  const size = CHUNK_BYTES + 1000;
  const start = await call('POST', `/works/${B1}/videos`, nihala, { day: yesterday, fileName: 'IMG_4410.MOV', size });
  assert.equal(start.status, 201);
  assert.deepEqual([start.body.offset, start.body.chunkBytes, start.body.mediaType], [0, CHUNK_BYTES, 'video']);
  RAW = start.body.id;
  const bytes = video(size);
  assert.equal((await piece(fida, RAW, 0, bytes.subarray(0, CHUNK_BYTES))).status, 404, 'not hers to send');
  const skip = await piece(nihala, RAW, CHUNK_BYTES, bytes.subarray(CHUNK_BYTES));
  assert.deepEqual([skip.status, skip.body.offset], [409, 0], 'carry on from 0');
  assert.equal((await call('POST', `/uploads/${RAW}/finish`, nihala)).status, 409, 'not all in');
  const one = await piece(nihala, RAW, 0, bytes.subarray(0, CHUNK_BYTES));
  assert.deepEqual([one.status, one.body.offset], [200, CHUNK_BYTES]);
  const again = await piece(nihala, RAW, 0, bytes.subarray(0, CHUNK_BYTES));
  assert.deepEqual([again.status, again.body.offset], [409, CHUNK_BYTES], 'the same piece twice (a retry after a lost answer): told where to go on');
  const last = await piece(nihala, RAW, CHUNK_BYTES, bytes.subarray(CHUNK_BYTES));
  assert.deepEqual([last.status, last.body.offset], [200, size]);
});

const { monthFolderName: mon, dayFolderName: dmy } = await import(new URL('../../utils/workFootage.js', import.meta.url));
await check('finished: saved in the work day\'s footage folder with her name and the day; the day\'s record sees it; once only', async () => {
  const done = await call('POST', `/uploads/${RAW}/finish`, nihala);
  assert.equal(done.status, 201, JSON.stringify(done.body));
  assert.equal(done.body.kind, 'raw');
  assert.match(done.body.name, new RegExp(`^Amina K ${dmy(yesterday)} · Nihala 1\\.mov$`));
  const [path, f] = [...dbx.files.entries()].find(([p]) => p.endsWith(done.body.name));
  // Artist → Month → Bride (2026-12-28): HER folder of the bride
  assert.match(path, new RegExp(`^/Team N Works/Nihala P T/${mon(yesterday)}/Amina K ${dmy(yesterday)}/`));
  assert.equal(f.size, CHUNK_BYTES + 1000);
  const rec = await Footage.findOne({ bookingId: B1, day: yesterday }).lean();
  assert.equal(rec.files.length, 1, 'Marketing\'s record of the day has the file');
  assert.ok(rec.links.some((l) => l.source === 'dropbox'), 'the folder shared for Marketing');
  assert.equal((await call('POST', `/uploads/${RAW}/finish`, nihala)).status, 409, 'not twice');
  assert.equal((await Upload.findById(RAW).lean()).state, 'done');
});

console.log('The Creative Director\'s edited photos and films');
let REJ;
let OK;
await check('only the Creative Director / admin; a rejection needs its reasons; the file must be one the gallery shows', async () => {
  assert.equal((await call('POST', '/manage/uploads', nihala, { bookingId: String(B1), fileName: 'a.mp4', size: 50 })).status, 403);
  assert.equal((await call('POST', '/manage/uploads', head, { bookingId: String(B1), fileName: 'a.mp4', size: 50 })).status, 403, 'the Artist Head judges, does not add');
  const noReason = await call('POST', '/manage/uploads', cd, { bookingId: String(B1), day: yesterday, fileName: 'a.mp4', size: 50, outcome: 'rejected' });
  assert.equal(noReason.status, 400);
  assert.match(noReason.body.message, /at least one reason/);
  assert.equal((await call('POST', '/manage/uploads', cd, { bookingId: String(B1), day: yesterday, fileName: 'raw.mkv', size: 50 })).status, 415);
});

await check('a film marked Rejected: in the work\'s "Edited" folder, kept OUT of the gallery with why; she is NOT told (HR is)', async () => {
  const before = (await notes(nihala)).length;
  const start = await call('POST', '/manage/uploads', cd, { bookingId: String(B1), day: yesterday, fileName: 'Amina reel v1.mp4', size: 4000, title: 'Reel v1', outcome: 'rejected', reasons: ['editing', 'look_finish'], note: 'Base patchy in the close-up' });
  assert.equal(start.status, 201, JSON.stringify(start.body));
  const done = await sendAll(cd, start.body.id, video(4000));
  assert.equal(done.status, 201, JSON.stringify(done.body));
  const it = done.body.added[0];
  assert.deepEqual([it.rejected, it.status, it.origin, it.mediaType, it.title], [true, 'rejected', 'upload', 'video', 'Reel v1']);
  assert.deepEqual(it.rejection.reasons.map((r) => r.key), ['look_finish', 'editing']);
  REJ = it.id;
  const doc = await Item.findById(REJ).lean();
  assert.match(doc.dropboxPath, /\/Edited\/Amina K \d{1,2} [A-Z][a-z]{2} \d{2} · Amina reel v1\.mp4$/);
  assert.ok(doc.dropboxPath.startsWith(`/Team N Works/Nihala P T/${mon(yesterday)}/Amina K ${dmy(yesterday)}/Edited/`), `the lead artist's folder: ${doc.dropboxPath}`);
  assert.match(doc.fileUrl, /raw=1/);
  assert.equal(doc.rejection.byName, 'Cyra CD');
  // the artist hears of it only when HR assigns her a training (user, 2026-12-08)
  assert.equal((await notes(nihala)).length, before, 'no notice of any kind to the artist');
  assert.equal((await notes(nihala, 'artist_work_rejected')).length, 0);
});

await check('HR is told the rejected film needs a training: who, the work, why, by whom — opens Artist Training; nobody else', async () => {
  const [h] = await hrNotes();
  assert.ok(h, 'the hr role is told');
  assert.equal(h.title, 'Training needed: Nihala P T');
  const d = new Date(`${yesterday}T00:00:00Z`);
  const day = `${d.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  assert.equal(textOf(h), `A video of Amina K · #BK-1 · ${day} was rejected by Cyra CD: The look is not finished to our standard; Editing (colour, cuts, music) — "Base patchy in the close-up". Assign a training from Artist Training.`);
  assert.equal(h.link, '/hr/artist-training');
  assert.equal((await hrNotes(hrDept)).length, 1, 'the HR department is told too');
  assert.equal((await hrNotes(admin)).length, 1, 'the admins get their copy (2026-12-17)');
  for (const who of [nihala, cd, head, mkt, fida]) assert.equal((await hrNotes(who)).length, 0, `${who.emp.name}: not HR's notice`);
});

await check('an approved photo goes straight into the gallery', async () => {
  const start = await call('POST', '/manage/uploads', cd, { bookingId: String(B1), day: yesterday, fileName: 'Amina final.jpg', size: 2000 });
  const done = await sendAll(cd, start.body.id, photo(2000));
  assert.equal(done.status, 201, JSON.stringify(done.body));
  assert.deepEqual([done.body.added[0].status, done.body.added[0].rejected], ['published', false]);
  assert.equal((await hrNotes()).length, 1, 'an approved one: HR is not told');
  OK = done.body.added[0].id;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(copies.length, 1, 'its picture copied (the stand-in)');
  noCloudinary();
});

await check('who did which part, said when the upload starts, is what the finished photo / video carries (a part refused at the start)', async () => {
  const bad = await call('POST', '/manage/uploads', cd, { bookingId: String(B2), fileName: 'Fathima hair.jpg', size: 1500, credits: [{ employeeId: fida.id, part: 'nails' }] });
  assert.equal(bad.status, 400, bad.text);
  assert.equal((await call('POST', '/manage/uploads', cd, { bookingId: String(B2), fileName: 'x.jpg', size: 1500, credits: [{ employeeId: hr.id, part: 'hair' }] })).status, 400, 'not on the work, not an artist');
  const start = await call('POST', '/manage/uploads', cd, { bookingId: String(B2), fileName: 'Fathima hair.jpg', size: 1500, credits: [{ employeeId: fida.id, part: 'hair' }] });
  assert.equal(start.status, 201, start.text);
  const done = await sendAll(cd, start.body.id, photo(1500));
  assert.equal(done.status, 201, JSON.stringify(done.body));
  assert.deepEqual(done.body.added[0].credits, [{ employeeId: fida.id, part: 'hair' }]);
  assert.deepEqual(done.body.added[0].artistIds, [fida.id], 'only Fida: the Creative Director was on the work but did not do it');
  noCloudinary();
});

console.log('Who sees a rejected one');
await check('her own portfolio shows it, marked, with why — her gallery count does not; colleagues and Marketing never see it', async () => {
  const me = await call('GET', '/me?month=all', nihala);
  const w = me.body.works.find((x) => x.bookingId === String(B1));
  const r = w.posts.find((p) => p.id === REJ);
  assert.ok(r, 'in her work');
  assert.equal(r.rejected, true);
  assert.deepEqual(r.rejection.reasons.map((x) => x.label), ['The look is not finished to our standard', 'Editing (colour, cuts, music)']);
  assert.equal(r.rejection.note, 'Base patchy in the close-up');
  assert.ok(w.posts.some((p) => p.id === OK && !p.rejected));
  assert.ok(!idsOf(await call('GET', '/posts', nihala)).includes(REJ), 'her gallery of finished work: not in it');
  assert.ok(!idsOf(await call('GET', '/others', fida)).includes(REJ), 'Other Artists');
  assert.ok(idsOf(await call('GET', '/others', fida)).includes(OK));
  assert.ok(!idsOf(await call('GET', '/others?scope=gallery', mkt)).includes(REJ), 'the Artist Gallery for Marketing');
});

await check('opening it: she and the heads may; a colleague and Marketing are told it is not in the gallery', async () => {
  assert.equal((await call('GET', `/items/${REJ}/media`, nihala)).status, 200);
  assert.equal((await call('GET', `/items/${REJ}/media`, head)).status, 200);
  assert.equal((await call('GET', `/items/${REJ}/media`, cd)).status, 200);
  assert.equal((await call('GET', `/items/${REJ}/media`, fida)).status, 404);
  assert.equal((await call('GET', `/items/${REJ}/media`, mkt)).status, 404);
  assert.equal((await call('PUT', `/others/${REJ}/reviews/${nihala.id}`, fida, { ratings: { finish: 4 } })).status, 404, 'no peer review of it');
});

console.log('The Training list, and judging a gallery item later');
await check('the heads see every rejected one — whose, the client, why, by whom; counts per reason; filters; nobody else', async () => {
  const t = await call('GET', '/training', head);
  assert.equal(t.status, 200);
  assert.equal(t.body.total, 1);
  const x = t.body.items[0];
  assert.deepEqual([x.id, x.client, x.bookingNumber, x.artists.map((a) => a.name).join(), x.rejection.byName], [REJ, 'Amina K', 'BK-1', 'Nihala P T', 'Cyra CD']);
  assert.equal(t.body.reasons.find((r) => r.key === 'editing').count, 1);
  assert.equal(t.body.reasons.find((r) => r.key === 'quality').count, 0);
  assert.equal((await call('GET', '/training?reason=quality', head)).body.total, 0);
  assert.equal((await call('GET', '/training?type=image', cd)).body.total, 0);
  assert.equal((await call('GET', `/training?artist=${nihala.id}`, cd)).body.total, 1);
  assert.equal((await call('GET', '/training?reason=nope', head)).status, 400);
  assert.equal((await call('GET', '/training', nihala)).status, 403, 'she sees hers in her own portfolio');
  assert.equal((await call('GET', '/training', mkt)).status, 403);
});

await check('the Artist Head marks a gallery photo Rejected (HR is told, she is not), then puts it back (nobody is told); never on their own work', async () => {
  assert.equal((await call('PUT', `/manage/items/${OK}/outcome`, fida, { outcome: 'rejected', reasons: ['quality'] })).status, 403);
  assert.equal((await call('PUT', `/manage/items/${OK}/outcome`, head, { outcome: 'rejected' })).status, 400, 'why');
  assert.equal((await call('PUT', `/manage/items/${OK}/outcome`, head, { outcome: 'approved' })).status, 409, 'in the gallery already');
  const r = await call('PUT', `/manage/items/${OK}/outcome`, head, { outcome: 'rejected', reasons: ['quality'], note: 'Too dark' });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.status, r.body.rejection.byName], ['rejected', 'Hasna Head']);
  assert.ok(!idsOf(await call('GET', '/others', fida)).includes(OK), 'out of the gallery');
  assert.equal((await call('GET', '/training', head)).body.total, 2);
  assert.equal((await notes(nihala, 'artist_work_rejected')).length, 0, 'the artist is not told of a gallery reject');
  const hrTold = await hrNotes();
  assert.equal(hrTold.length, 2, 'HR is told of a gallery photo marked Rejected later');
  assert.equal(hrTold[1].title, 'Training needed: Nihala P T');
  assert.match(textOf(hrTold[1]), /^A photo of Amina K · #BK-1 · .+ was rejected by Hasna Head: .+ — "Too dark"\. Assign a training from Artist Training\.$/);
  assert.equal((await hrNotes(head)).length, 0, 'never the one who rejected it');
  const changed = await call('PUT', `/manage/items/${OK}/outcome`, head, { outcome: 'rejected', reasons: ['quality', 'angles'] });
  assert.equal(changed.status, 200, 'why changed');
  assert.equal((await notes(nihala, 'artist_work_rejected')).length, 0, 'nor of a change of why');
  assert.equal((await hrNotes()).length, 2, 'HR neither');
  const back = await call('PUT', `/manage/items/${OK}/outcome`, cd, { outcome: 'approved' });
  assert.deepEqual([back.status, back.body.status, back.body.rejection], [200, 'published', null]);
  assert.ok(idsOf(await call('GET', '/others', fida)).includes(OK), 'back in the gallery');
  assert.equal((await notes(nihala, 'artist_work_accepted')).length, 0, 'put back: the artist is not told either');
  assert.equal((await hrNotes()).length, 2, 'put back: HR is not told');
  // the Creative Director is on B2 as an artist
  const own = await Item.create({ title: 'fz', link: 'https://www.dropbox.com/scl/fi/fz.jpg?rlkey=x', fileUrl: 'https://www.dropbox.com/scl/fi/fz.jpg?rlkey=x&raw=1', mediaType: 'image', contentType: 'image', bookingId: B2, artistIds: [fida.emp._id, cd.emp._id], publishedDate: new Date() });
  const mine = await call('PUT', `/manage/items/${own._id}/outcome`, cd, { outcome: 'rejected', reasons: ['quality'] });
  assert.equal(mine.status, 403);
  assert.match(mine.body.message, /your own work/);
});

await check('a pasted link marked Rejected is kept out too; the same file again is refused, saying why', async () => {
  const link = 'https://www.dropbox.com/scl/fi/abc/Amina%20teaser.mp4?rlkey=zz&dl=0';
  const r = await call('POST', '/manage/dropbox', cd, { bookingId: String(B1), day: yesterday, links: [link], outcome: 'rejected', reasons: ['wrong_file'] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual([r.body.added[0].status, r.body.added[0].origin], ['rejected', 'link']);
  const hrTold = await hrNotes();
  assert.equal(hrTold.length, 3, 'HR is told of a pasted link marked Rejected');
  assert.match(textOf(hrTold[2]), /^A video of Amina K · #BK-1 · .+ was rejected by Cyra CD: /);
  const again = await call('POST', '/manage/dropbox', cd, { bookingId: String(B1), day: yesterday, links: [link] });
  assert.equal(again.body.added.length, 0);
  assert.match(again.body.skipped[0].reason, /kept out as Rejected/);
  assert.equal((await call('POST', '/manage/dropbox', cd, { bookingId: String(B1), links: [link], outcome: 'rejected', reasons: ['bad'] })).status, 400);
  const removed = await call('DELETE', `/manage/items/${r.body.added[0].id}`, cd);
  assert.deepEqual([removed.status, removed.body.status], [200, 'removed'], 'a rejected one can be removed for good');
});

// audit 2026-12-15: a work cancelled while its film was still being sent left the upload "finishing" for good — never tried again
// nor cancelled
await check('the work cancelled while the film was sent: the finish says why and the upload ends Failed (not stuck "finishing")', async () => {
  const B5 = await raw({ bookingNumber: 'BK-5', customerName: 'Late Cancel', service: 'Bridal Makeup', selectedDates: [yesterday], assignedStaff: [staff(nihala, 'artist')] });
  const start = await call('POST', '/manage/uploads', cd, { bookingId: String(B5), day: yesterday, fileName: 'late.jpg', size: 1200 });
  assert.equal(start.status, 201, start.text);
  const bytes = photo(1200);
  assert.equal((await piece(cd, start.body.id, 0, bytes)).status, 200);
  await Booking.updateOne({ _id: B5 }, { $set: { status: 'cancelled' } });
  const done = await call('POST', `/uploads/${start.body.id}/finish`, cd);
  assert.equal(done.status, 409, done.text);
  assert.match(done.body.message, /cancelled/);
  const up = await Upload.findById(start.body.id).lean();
  assert.equal(up.state, 'failed');
  assert.ok(up.savedPath, 'where Dropbox kept it is noted');
  assert.equal((await Item.countDocuments({ bookingId: B5 })), 0, 'nothing in the gallery');
  // no longer a Creative Director when it finishes: refused, ended too
  const s2 = await call('POST', '/manage/uploads', cd, { bookingId: String(B1), day: yesterday, fileName: 'gone.jpg', size: 1200 });
  assert.equal((await piece(cd, s2.body.id, 0, photo(1200))).status, 200);
  await User.updateOne({ _id: cd.user._id }, { $set: { creativeDirector: false } });
  try {
    const f2 = await call('POST', `/uploads/${s2.body.id}/finish`, cd);
    assert.equal(f2.status, 403, f2.text);
    assert.equal((await Upload.findById(s2.body.id).lean()).state, 'failed');
  } finally {
    await User.updateOne({ _id: cd.user._id }, { $set: { creativeDirector: true } });
  }
});

await check('cancelling an upload; nobody else can', async () => {
  const s = await call('POST', `/works/${B1}/videos`, nihala, { day: yesterday, fileName: 'b.mp4', size: 100 });
  assert.equal((await call('DELETE', `/uploads/${s.body.id}`, fida)).status, 404);
  assert.equal((await call('DELETE', `/uploads/${s.body.id}`, nihala)).status, 200);
  assert.equal((await piece(nihala, s.body.id, 0, video(100))).status, 410);
});

noCloudinary();
console.log(`\n${pass} passed, ${failures.length} failed`);
server.close();
dropbox.close();
await mongoose.disconnect();
if (failures.length) {
  console.log('FAILED:', failures.join(' | '));
  process.exit(1);
}
