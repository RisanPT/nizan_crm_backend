// End-to-end check of an ARTIST SENDING her finished video to the Creative Director (the edited film + its raw clips) and the CD
// APPROVING it into Reels or SENDING IT BACK — locked for her till a new version is approved (utils/portfolioSubmission.js) — against a
// THROWAWAY local MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run against anything else and drops its database first) and a
// stand-in Dropbox on localhost:
//
//   mkdir -p /tmp/lead-e2e && mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/lead-e2e --fork --logpath /tmp/lead-e2e/log
//   node tests/e2e/portfolio-submission.e2e.mjs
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
await mongoose.connect('mongodb://127.0.0.1:27099/portfolio_submission_e2e');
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
const dbx = { folders: new Set(), files: new Map(), sessions: new Map(), links: new Map(), n: 0 };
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
      // finish: a name taken gets " (1)", " (2)"…
      let target = arg.commit.path;
      for (let k = 1; dbx.files.has(target); k += 1) target = arg.commit.path.replace(/(\.[^.]+)$/, ` (${k})$1`); // as Dropbox: (1), (2)…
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
    if (path === 'files/get_temporary_link') {
      if (!dbx.files.has(body.path)) return send(409, { error_summary: 'path/not_found/..' });
      return send(200, { link: `https://dl.dropboxusercontent.com/apitl/1/${encodeURIComponent(body.path.split('/').pop())}` });
    }
    if (path === 'sharing/create_shared_link_with_settings') {
      const name = body.path.split('/').pop();
      // a file's link, as Dropbox makes them now: /scl/fi/<id>/<name>?rlkey=…
      // one link per file (two edits of the same name length are two files)
      if (!dbx.links.has(body.path)) dbx.links.set(body.path, `f${dbx.links.size + 1}`);
      if (/\.[a-z0-9]+$/i.test(name)) return send(200, { url: `https://www.dropbox.com/scl/fi/${dbx.links.get(body.path)}/${encodeURIComponent(name)}?rlkey=k1&dl=0` });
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
const login = async (name, role, { artistRole = 'artist', department = 'Artists', extra = {} } = {}) => {
  n += 1;
  const emp = await Employee.create({ name, department, artistRole });
  const user = await User.create({ name, email: `u${n}@e2e.test`, password: 'secret123', role, employeeId: emp._id, ...extra });
  return { emp, user, id: String(emp._id), token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const nihala = await login('Nihala P T', 'artist');
const sana = await login('Sana Hair', 'artist', { artistRole: 'assistant' });
const fida = await login('Fida', 'artist');
const cd = await login('Cyra CD', 'artist', { extra: { creativeDirector: true } });
const mkt = await login('Meera', 'marketing_admin');
const hr = await login('Hiba HR', 'hr');
const admin = await login('Adil Admin', 'admin');
const rev1 = await login('Riya Sales', 'sales', { department: 'Sales' });
const rev2 = await login('Ravi Accounts', 'accounts', { department: 'Accounts' });

const today = todayIst();
const yesterday = addDays(today, -1);
const staff = (who, roleType, role = 'Team member') => ({ employeeId: who.emp._id, artistName: who.emp.name, roleType, role });
const raw = async (doc) => (await Booking.collection.insertOne({ status: 'confirmed', bookingItems: [], ...doc })).insertedId;
const B1 = await raw({ bookingNumber: 'BK-1', customerName: 'Amina K', service: 'Bridal Makeup', district: 'Kozhikode', selectedDates: [yesterday], assignedStaff: [staff(nihala, 'artist', 'Lead Artist'), staff(sana, 'assistant', 'Hair')] });
const B2 = await raw({ bookingNumber: 'BK-2', customerName: 'Fathima Z', service: 'Party Makeup', selectedDates: [addDays(today, -3)], assignedStaff: [staff(fida, 'artist', 'Lead Artist'), staff(cd, 'artist')] });
const B2_DAY = addDays(today, -3);

const video = (size) => {
  const b = Buffer.alloc(size, 7);
  Buffer.from([0, 0, 0, 0x20]).copy(b, 0);
  Buffer.from('ftypisom').copy(b, 4);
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
/** [who] sends a whole file through [path] → its upload id. */
const upload = async (who, path, body, size = 200) => {
  const start = await call('POST', path, who, { size, ...body });
  assert.equal(start.status, 201, JSON.stringify(start.body));
  const done = await sendAll(who, start.body.id, video(size));
  assert.equal(done.status, 201, JSON.stringify(done.body));
  return done.body.uploadId;
};
let editN = 0;
const edited = (who = nihala, b = B1, day = yesterday) => upload(who, `/works/${b}/submission-video`, { day, fileName: `Reel ${++editN}.mp4` });
const rawClip = (who = nihala, b = B1, day = yesterday) => upload(who, `/works/${b}/videos`, { day, fileName: `IMG_${++editN}.MOV` });
const notes = (who, type) => Notification.find({ recipient: who.user._id, ...(type ? { type } : {}) }).sort({ createdAt: 1 }).lean();
const reelIds = async (who, page = 1) => ((await call('GET', `/reels?page=${page}`, who)).body.posts ?? []).map((p) => p.id);
const galleryIds = async () => ((await call('GET', '/others?scope=gallery', cd)).body.posts ?? []).map((p) => p.id);
const myPost = async (who, id) => ((await call('GET', '/me?month=all', who)).body.works ?? []).flatMap((w) => w.posts ?? []).find((p) => p.id === id);
const waitFor = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
};
const ReelSettings = M('ReelReviewSettings');
const ReelTask = M('ReelReviewTask');
// the review panel: two people chosen, one per reel, sent by itself — so a new version goes to the one who has not seen it
await ReelSettings.create({ key: 'main', mode: 'chosen', people: [rev1.user._id, rev2.user._id], perReel: 1, autoSend: true });

// a video in Reels from before (no liveAt — added before this change): an approved one must come above it
const OLD = (await Item.create({
  link: 'https://www.dropbox.com/scl/fi/old/Old.mp4?rlkey=o', fileUrl: 'https://www.dropbox.com/scl/fi/old/Old.mp4?rlkey=o&raw=1', fileName: 'Old.mp4', mediaType: 'video', contentType: 'video',
  bookingId: B2, artistIds: [fida.emp._id], publishedDate: new Date(`${B2_DAY}T12:00:00+05:30`), workDay: B2_DAY,
}))._id;
await Item.collection.updateOne({ _id: OLD }, { $unset: { liveAt: 1, version: 1 }, $set: { createdAt: new Date(Date.now() - 86400e3) } });

console.log('Her edited video, from the app');
await check('an artist\'s own work day, a film the app plays, Dropbox on — saved in the day\'s Edited folder and shared, not on the work yet', async () => {
  dropboxOff();
  assert.match((await call('POST', `/works/${B1}/submission-video`, nihala, { day: yesterday, fileName: 'Reel.mp4', size: 100 })).body.message, /Dropbox is not connected/);
  dropboxOn();
  assert.equal((await call('POST', `/works/${B1}/submission-video`, fida, { day: yesterday, fileName: 'Reel.mp4', size: 100 })).status, 403, 'not her work');
  assert.equal((await call('POST', `/works/${B1}/submission-video`, mkt, { day: yesterday, fileName: 'Reel.mp4', size: 100 })).status, 403, 'not an artist');
  assert.equal((await call('POST', `/works/${B1}/submission-video`, nihala, { day: yesterday, fileName: 'Reel.mkv', size: 100 })).status, 415, 'not a film the app plays');
  const id = await edited();
  const up = await Upload.findById(id).lean();
  assert.equal(up.kind, 'submission');
  assert.equal(up.state, 'done');
  assert.match(up.savedPath, /\/Edited\/.+ \d{1,2} [A-Z][a-z]{2} \d{2} · Nihala edited 1\.mp4$/);
  assert.match(up.media.fileUrl, /^https:\/\/www\.dropbox\.com\/scl\/fi\//);
  assert.equal(await Item.countDocuments({ bookingId: B1 }), 0, 'nothing on the work till she submits');
});

let SUB;
await check('submit: the edited film + a raw clip, her own finished unused files — then it waits for the CD and nobody else sees it', async () => {
  const e = await edited();
  assert.match((await call('POST', `/works/${B1}/submit`, nihala, { day: yesterday, editedUploadId: e, rawUploadIds: [] })).body.message, /at least one raw clip/);
  const r1 = await rawClip();
  const r2 = await rawClip();
  const hers = await rawClip(fida, B2, B2_DAY);
  assert.equal((await call('POST', `/works/${B1}/submit`, nihala, { day: yesterday, editedUploadId: e, rawUploadIds: [r1, hers] })).status, 404, 'someone else\'s clip');
  assert.equal((await call('POST', `/works/${B1}/submit`, nihala, { day: yesterday, editedUploadId: r1, rawUploadIds: [r2] })).status, 400, 'a raw clip as the edit');
  assert.equal((await call('POST', `/works/${B1}/submit`, fida, { day: yesterday, editedUploadId: e, rawUploadIds: [r1] })).status, 403, 'not her work');
  const ok = await call('POST', `/works/${B1}/submit`, nihala, { day: yesterday, editedUploadId: e, rawUploadIds: [r1, r2], title: 'Reel', note: 'Final cut' });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  SUB = ok.body.id;
  assert.deepEqual([ok.body.status, ok.body.version, ok.body.title], ['submitted', 1, 'Reel']);
  assert.equal((await call('POST', `/works/${B1}/submit`, nihala, { day: yesterday, editedUploadId: e, rawUploadIds: [r1, r2] })).status, 409, 'the same files twice');
  const it = await Item.findById(SUB).lean();
  assert.equal(it.raw.length, 2);
  assert.equal(it.submittedBy.name, 'Nihala P T');
  assert.equal(it.submitNote, 'Final cut');
  assert.equal(it.liveAt, null);
  assert.deepEqual(it.artistIds.map(String).sort(), [nihala.id, sana.id].sort(), 'the day\'s team, the assistant too');
  // out of everything else
  assert.ok(!(await reelIds(fida)).includes(SUB));
  assert.ok(!(await reelIds(nihala)).includes(SUB), 'not in Reels for her either: it is not approved');
  assert.ok(!(await galleryIds()).includes(SUB));
  assert.equal((await myPost(nihala, SUB))?.review?.state, 'submitted', 'her My Works shows it, waiting');
  assert.equal((await myPost(sana, SUB))?.review?.state, 'submitted');
  // an older app sends no look: the full look, the day's team (the user, 2026-12-16)
  assert.equal(it.look, 'full');
  const leadView = (await myPost(nihala, SUB)).review;
  assert.deepEqual([leadView.look, leadView.label, leadView.byMe], ['full', 'Full look', true]);
  assert.equal((await myPost(sana, SUB)).review.byMe, false, 'her team-mate sees it, but did not send it (no "Take it back")');
});

await check('the CD\'s list: the work, who, her note, the raw clips; the CDs are told (admin copied); nobody else gets the list', async () => {
  const list = await call('GET', '/manage/submissions', cd);
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.counts, { submitted: 1, returned: 0 });
  const x = list.body.items.find((i) => i.id === SUB);
  assert.equal(x.note, 'Final cut');
  assert.equal(x.submittedBy, 'Nihala P T');
  assert.deepEqual([x.work.bookingNumber, x.work.client, x.work.day], ['BK-1', 'Amina K', yesterday]);
  assert.equal(x.raw.length, 2);
  // the names they had on her phone (two clips are told apart); their Dropbox names kept too
  assert.ok(x.raw.every((r) => /^IMG_\d+\.mov$/i.test(r.name)), `the camera's names: ${x.raw.map((r) => r.name).join(', ')}`);
  assert.notEqual(x.raw[0].name, x.raw[1].name);
  assert.ok(x.raw.every((r) => r.saved && r.saved !== r.name), 'its Dropbox name too');
  assert.deepEqual(x.people.map((p) => p.name).sort(), ['Nihala P T', 'Sana Hair']);
  assert.deepEqual([x.look, x.label], ['full', 'Full look']);
  assert.equal(x.mine, false);
  assert.ok(list.body.reasons.length >= 5);
  for (const who of [nihala, mkt, fida]) assert.equal((await call('GET', '/manage/submissions', who)).status, 403);
  assert.equal((await call('GET', '/manage/submissions?state=nope', cd)).status, 400);
  const told = await notes(cd, 'portfolio_submitted');
  assert.equal(told.length, 1);
  assert.equal(told[0].title, 'New video from Nihala P T');
  assert.equal(told[0].link, '/portfolio-submissions');
  assert.equal((await notes(admin, 'portfolio_submitted')).length, 1, 'admins get their copy');
  assert.equal((await notes(nihala, 'portfolio_submitted')).length, 0, 'not the one who sent it');
});

await check('who plays it while it waits: the CD (and admin) only — its own artists see it "90%" till approved; nobody else', async () => {
  for (const who of [cd, admin]) assert.equal((await call('GET', `/items/${SUB}/media`, who)).status, 200, who.user.name);
  // the user, 2026-12-16: "only play when the creative director approved"
  for (const who of [nihala, sana]) {
    const r = await call('GET', `/items/${SUB}/media`, who);
    assert.equal(r.status, 403, who.user.name);
    assert.equal(r.body.message, 'It plays once the Creative Director approves it.');
  }
  for (const who of [fida, mkt]) assert.equal((await call('GET', `/items/${SUB}/media`, who)).status, 404, who.user.name);
  const clip = await call('GET', `/items/${SUB}/raw/1`, cd);
  assert.equal(clip.status, 200, JSON.stringify(clip.body));
  assert.match(clip.body.url, /^https:\/\/dl\.dropboxusercontent\.com\/apitl\//);
  assert.match(clip.body.name, /^IMG_\d+\.mov$/i, 'the camera\'s name');
  assert.equal((await call('GET', `/items/${SUB}/raw/0`, nihala)).status, 200);
  assert.equal((await call('GET', `/items/${SUB}/raw/0`, fida)).status, 404);
  assert.equal((await call('GET', `/items/${SUB}/raw/0`, mkt)).status, 404);
  assert.equal((await call('GET', `/items/${SUB}/raw/9`, cd)).status, 404);
});

console.log('The Creative Director decides');
await check('approve: into Reels at the top (above an older one), the one who sent it is told, it goes to the panel', async () => {
  for (const who of [nihala, mkt, fida]) assert.equal((await call('PUT', `/manage/items/${SUB}/review`, who, { action: 'approve' })).status, 403, who.user.name);
  assert.equal((await call('PUT', `/manage/items/${SUB}/review`, cd, { action: 'maybe' })).status, 400);
  const ok = await call('PUT', `/manage/items/${SUB}/review`, cd, { action: 'approve', version: 1 });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.status, 'published');
  const ids = await reelIds(fida);
  assert.deepEqual(ids.slice(0, 2), [SUB, String(OLD)], 'newest live first; the older one (no liveAt) after');
  assert.ok((await galleryIds()).includes(SUB));
  assert.equal((await call('GET', `/items/${SUB}/media`, nihala)).status, 200, 'approved: it plays for her now');
  assert.equal((await call('GET', `/items/${SUB}/media`, fida)).status, 200, 'and for everyone in the gallery');
  const told = await notes(nihala, 'portfolio_approved');
  assert.equal(told.length, 1);
  assert.equal(told[0].title, 'Your video is in Reels');
  assert.equal((await notes(sana, 'portfolio_approved')).length, 1, 'a full look: the assistant is told too — it is in her portfolio as well');
  assert.equal((await call('PUT', `/manage/items/${SUB}/review`, cd, { action: 'approve' })).status, 409, 'in Reels already');
  assert.ok(await waitFor(async () => (await Item.findById(SUB).lean()).reviewRound === 1), 'sent to the panel (Auto-send on)');
  assert.equal(await ReelTask.countDocuments({ itemId: SUB, status: 'open' }), 1);
});

await check('never on one\'s own work; an Instagram post / unknown id is not found', async () => {
  const mine = await Item.create({
    link: 'https://www.dropbox.com/scl/fi/cd/Mine.mp4?rlkey=m', fileUrl: 'https://www.dropbox.com/scl/fi/cd/Mine.mp4?rlkey=m&raw=1', fileName: 'Mine.mp4', mediaType: 'video', contentType: 'video',
    bookingId: B2, artistIds: [fida.emp._id, cd.emp._id], publishedDate: new Date(), status: 'submitted',
  });
  const r = await call('PUT', `/manage/items/${mine._id}/review`, cd, { action: 'approve' });
  assert.equal(r.status, 403);
  assert.match(r.body.message, /your own work/);
  assert.equal((await call('GET', '/manage/submissions', cd)).body.items.find((i) => i.id === String(mine._id)).mine, true);
  assert.equal((await call('PUT', `/manage/items/${mine._id}/review`, admin, { action: 'approve' })).status, 200, 'admin decides on it');
  assert.equal((await call('PUT', `/manage/items/${new mongoose.Types.ObjectId()}/review`, cd, { action: 'approve' })).status, 404);
});

await check('send back a reel in Reels: a note is required; gone for everyone else; first and LOCKED in her Reels (and her assistant\'s); reviews stop; they are told', async () => {
  assert.match((await call('PUT', `/manage/items/${SUB}/review`, cd, { action: 'send_back', reasons: ['audio'] })).body.message, /Write what to change/);
  assert.match((await call('PUT', `/manage/items/${SUB}/review`, cd, { action: 'send_back', note: 'Music too loud at the start' })).body.message, /at least one reason/);
  const r = await call('PUT', `/manage/items/${SUB}/review`, cd, { action: 'send_back', kind: 'reedit', reasons: ['audio'], note: 'Music too loud at the start', version: 1 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, 'returned');
  assert.equal(r.body.sentBack.note, 'Music too loud at the start');
  assert.ok(!(await reelIds(fida)).includes(SUB), 'a colleague no longer sees it');
  assert.ok(!(await galleryIds()).includes(SUB));
  for (const who of [nihala, sana]) {
    const reels = await call('GET', '/reels', who);
    const first = reels.body.posts[0];
    assert.equal(first.id, SUB, who.user.name);
    assert.equal(first.locked, true);
    assert.equal(first.sentBack.note, 'Music too loud at the start');
    assert.deepEqual(first.sentBack.reasons, [{ key: 'audio', label: 'Music / sound' }]);
    assert.equal('fileName' in first, false, 'never the file\'s own name');
    // hers: the work and its day, for "Upload new version" straight from Reels
    assert.equal(first.bookingId, String(B1));
    assert.equal(first.workDay, (await Item.findById(SUB).lean()).workDay);
    assert.ok(first.workDay, 'the day it is of');
    assert.equal(reels.body.posts.filter((p) => p.id === SUB).length, 1, 'once');
  }
  assert.ok(!(await reelIds(nihala, 2)).includes(SUB), 'page 1 only');
  assert.ok(((await call('GET', '/reels', fida)).body.posts ?? []).every((p) => !p.locked), 'nobody else gets a locked one');
  assert.equal((await myPost(nihala, SUB)).review.state, 'returned');
  assert.equal((await myPost(nihala, SUB)).review.sentBack.byName, 'Cyra CD');
  assert.equal(await ReelTask.countDocuments({ itemId: SUB, status: 'open' }), 0, 'its open reviews stopped');
  for (const who of [nihala, sana]) {
    const told = await notes(who, 'portfolio_sent_back');
    assert.equal(told.length, 1, who.user.name);
    assert.match(told[0].title, /re-edit it/);
    assert.match(told[0].body, /Music too loud at the start/);
    assert.equal(told[0].link, '/reels');
  }
  assert.equal((await notes(fida, 'portfolio_sent_back')).length, 0);
  assert.equal((await call('PUT', `/manage/items/${SUB}/review`, cd, { action: 'send_back', reasons: ['audio'], note: 'Again please' })).status, 409, 'with her already');
  assert.equal((await call('PUT', `/manage/items/${SUB}/review`, cd, { action: 'approve' })).status, 409, 'wait for the new version');
  assert.equal((await call('GET', `/items/${SUB}/media`, fida)).status, 404);
  assert.equal((await call('GET', `/items/${SUB}/media`, nihala)).status, 200, 'sent back: she watches it to re-edit');
  assert.equal((await call('GET', '/manage/submissions?state=returned', cd)).body.counts.returned, 1);
});

console.log('A new version');
await check('hers only; the old file goes into its history with why; a stale approval is refused; v2 approved goes to the panel again', async () => {
  const theirs = await edited(fida, B2, B2_DAY);
  assert.equal((await call('PUT', `/items/${SUB}/version`, fida, { editedUploadId: theirs })).status, 404, 'not credited on it');
  const before = await Item.findById(SUB).lean();
  const e2 = await edited();
  const wrongWork = await call('PUT', `/items/${String(OLD)}/version`, nihala, { editedUploadId: e2 });
  assert.equal(wrongWork.status, 404, 'not hers');
  const ok = await call('PUT', `/items/${SUB}/version`, nihala, { editedUploadId: e2, note: 'Music lowered' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual([ok.body.status, ok.body.version], ['submitted', 2]);
  const it = await Item.findById(SUB).lean();
  assert.notEqual(it.fileUrl, before.fileUrl);
  assert.equal(it.versions.length, 1);
  assert.equal(it.versions[0].version, 1);
  assert.equal(it.versions[0].fileUrl, before.fileUrl);
  assert.equal(it.versions[0].sentBack.note, 'Music too loud at the start');
  assert.equal(it.sentBack, undefined, 'the send-back moved into the history');
  assert.equal(it.raw.length, 2, 'its raw clips stay');
  assert.equal(it.submitNote, 'Music lowered');
  assert.equal(it.portfolioThumbUrl, '');
  assert.equal((await call('PUT', `/items/${SUB}/version`, nihala, { editedUploadId: e2 })).status, 409, 'that file was sent already');
  assert.ok(!(await reelIds(nihala)).includes(SUB), 'not locked any more, and not in Reels till approved');
  const told = await notes(cd, 'portfolio_submitted');
  assert.equal(told[told.length - 1].title, 'New version (v2) from Nihala P T');
  // the earlier file plays for the CD; for her not while the new one waits (2026-12-16), nobody else ever
  const v1 = await call('GET', `/items/${SUB}/versions/0/media`, cd);
  assert.equal(v1.status, 200);
  assert.equal(v1.body.version, 1);
  assert.match(v1.body.stream, /^\/marketing\/media\/stream\//);
  assert.equal((await call('GET', `/items/${SUB}/versions/0/media`, nihala)).status, 403);
  assert.equal((await call('GET', `/items/${SUB}/media`, nihala)).status, 403, 'v2 waits: hers to see at 90%');
  assert.equal((await call('GET', `/items/${SUB}/versions/0/media`, fida)).status, 404);
  assert.equal((await call('GET', `/items/${SUB}/versions/3/media`, cd)).status, 404);
  const stale = await call('PUT', `/manage/items/${SUB}/review`, cd, { action: 'approve', version: 1 });
  assert.equal(stale.status, 409);
  assert.match(stale.body.message, /new version/);
  assert.equal((await call('PUT', `/manage/items/${SUB}/review`, cd, { action: 'approve', version: 2 })).status, 200);
  assert.equal((await reelIds(fida))[0], SUB, 'back at the top');
  assert.ok(await waitFor(async () => (await Item.findById(SUB).lean()).reviewRound === 2), 'a new round for the new version');
  const tasks = await ReelTask.find({ itemId: SUB }).lean();
  assert.equal(new Set(tasks.map((t) => String(t.reviewer))).size, 2, 'the one who has not seen it');
});

await check('a reel the CD added (an older one with no version field) is sent back and the artist sends v2 of it', async () => {
  dropboxOn();
  const add = await call('POST', '/manage/dropbox', cd, { bookingId: String(B1), day: yesterday, links: ['https://www.dropbox.com/scl/fi/abc/Full%20film.mp4?rlkey=x&dl=0'] });
  assert.equal(add.status, 201, JSON.stringify(add.body));
  const FILM = add.body.added[0].id;
  assert.ok((await Item.findById(FILM).lean()).liveAt, 'a CD\'s add goes live now');
  await Item.collection.updateOne({ _id: new mongoose.Types.ObjectId(FILM) }, { $unset: { version: 1 } });
  assert.equal((await call('PUT', `/items/${FILM}/version`, nihala, { editedUploadId: await edited() })).status, 409, 'in Reels: send back first');
  // notes PINNED to moments of the video say what to change — enough without a note
  assert.match((await call('PUT', `/manage/items/${FILM}/review`, cd, { action: 'send_back', reasons: ['shots'], marks: [{ at: -3, note: 'x' }] })).body.message, /moment the video does not have/);
  assert.match((await call('PUT', `/manage/items/${FILM}/review`, cd, { action: 'send_back', reasons: ['shots'], marks: [] })).body.message, /or pin a note/);
  const back = await call('PUT', `/manage/items/${FILM}/review`, cd, {
    action: 'send_back',
    kind: 'resubmit',
    reasons: ['shots'],
    marks: [
      { at: 12.34, note: 'No close-up of the jewellery here' },
      { at: 3, note: 'Start on her face' },
    ],
  });
  assert.equal(back.status, 200, JSON.stringify(back.body));
  const pins = [
    { at: 3, note: 'Start on her face' },
    { at: 12.3, note: 'No close-up of the jewellery here' },
  ];
  assert.deepEqual((await Item.findById(FILM).lean()).sentBack.marks, pins, 'in time order, tenths of a second');
  const locked = (await call('GET', '/reels', nihala)).body.posts.find((p) => p.id === FILM);
  assert.equal(locked.locked, true);
  assert.deepEqual(locked.sentBack.marks, pins, 'her locked video shows them');
  assert.deepEqual((await myPost(nihala, FILM)).review.sentBack.marks, pins);
  const told = await notes(nihala, 'portfolio_sent_back');
  assert.match(told[told.length - 1].title, /send a new one/);
  assert.match(told[told.length - 1].body, /"0:03 — Start on her face \(\+1 more\)"/, 'the notice says the first pinned note');
  const v = await call('PUT', `/items/${FILM}/version`, nihala, { editedUploadId: await edited() });
  assert.equal(v.status, 200, JSON.stringify(v.body));
  assert.equal(v.body.version, 2);
  // the CD sees, on v2, what she pinned on v1
  const inList = (await call('GET', '/manage/submissions', cd)).body.items.find((i) => i.id === FILM);
  assert.deepEqual(inList.versions[0].sentBack.marks, pins);
});

await check('take back: hers, before the CD decides, a first version only', async () => {
  const s = await call('POST', `/works/${B1}/submit`, nihala, { day: yesterday, editedUploadId: await edited(), rawUploadIds: [await rawClip()] });
  assert.equal(s.status, 201);
  for (const who of [sana, fida]) assert.equal((await call('DELETE', `/items/${s.body.id}/submission`, who)).status, 409, who.user.name);
  assert.equal((await call('DELETE', `/items/${s.body.id}/submission`, mkt)).status, 403);
  const ok = await call('DELETE', `/items/${s.body.id}/submission`, nihala);
  assert.deepEqual([ok.status, ok.body.status], [200, 'removed']);
  assert.equal((await call('DELETE', `/items/${SUB}/submission`, nihala)).status, 409, 'one in Reels');
});

await check('reject for training straight from the list still tells HR; it leaves the list', async () => {
  const s = await call('POST', `/works/${B1}/submit`, nihala, { day: yesterday, editedUploadId: await edited(), rawUploadIds: [await rawClip()] });
  const r = await call('PUT', `/manage/items/${s.body.id}/outcome`, cd, { outcome: 'rejected', reasons: ['editing'] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, 'rejected');
  assert.equal((await notes(hr, 'training_needed')).length, 1);
  assert.ok(!(await call('GET', '/manage/submissions', cd)).body.items.some((i) => i.id === s.body.id));
});

await check('put back after a reject for training: an artist\'s video the CD never approved goes back to her list — not into Reels', async () => {
  const s = await call('POST', `/works/${B1}/submit`, nihala, { day: yesterday, editedUploadId: await edited(), rawUploadIds: [await rawClip()] });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  assert.equal((await call('PUT', `/manage/items/${s.body.id}/outcome`, admin, { outcome: 'rejected', reasons: ['editing'] })).status, 200);
  const back = await call('PUT', `/manage/items/${s.body.id}/outcome`, admin, { outcome: 'approved' });
  assert.equal(back.status, 200, JSON.stringify(back.body));
  assert.equal(back.body.status, 'submitted', 'where it was');
  const it = await Item.findById(s.body.id).lean();
  assert.equal(it.liveAt ?? null, null, 'never went live');
  assert.ok((await call('GET', '/manage/submissions', cd)).body.items.some((i) => i.id === s.body.id), 'waiting for the CD again');
  assert.ok(!(await call('GET', '/reels', fida)).body.posts?.some((p) => p.id === s.body.id), 'not in anyone\'s Reels');
  await call('DELETE', `/items/${s.body.id}/submission`, nihala); // tidy: she takes it back
});

await check('stuck videos: one waiting 2+ days → the CDs (one notice, not admin); one sent back 3+ days → its artists — once each', async () => {
  dropboxOn();
  const { runStuckVideoReminders } = await import(new URL('services/portfolioReminders.js', root));
  const DAY = 86400e3;
  // one waiting 3 days, one sent back 4 days ago, one just sent (not stuck)
  const sub = async () => (await call('POST', `/works/${B1}/submit`, nihala, { day: yesterday, editedUploadId: await edited(), rawUploadIds: [await rawClip()], title: 'Waits' })).body.id;
  const WAITS = await sub();
  const BACK = await sub();
  const FRESH = await sub();
  assert.ok(WAITS && BACK && FRESH);
  assert.equal((await call('PUT', `/manage/items/${BACK}/review`, cd, { action: 'send_back', reasons: ['colour'], note: 'Too cold, warm it up' })).status, 200);
  await Item.updateOne({ _id: WAITS }, { $set: { submittedAt: new Date(Date.now() - 3 * DAY) } });
  await Item.updateOne({ _id: BACK }, { $set: { 'sentBack.at': new Date(Date.now() - 4 * DAY) } });
  const cdBefore = (await notes(cd, 'portfolio_submitted')).length;
  const adminBefore = (await notes(admin, 'portfolio_submitted')).length;
  const herBefore = (await notes(nihala, 'portfolio_sent_back')).length;
  const sanaBefore = (await notes(sana, 'portfolio_sent_back')).length;
  const r = await runStuckVideoReminders(new Date());
  assert.equal(r.waiting, 1, JSON.stringify(r));
  assert.equal(r.sentBack, 1, JSON.stringify(r));
  const cdNotes = await notes(cd, 'portfolio_submitted');
  assert.equal(cdNotes.length, cdBefore + 1, 'one notice for the CD');
  const digest = cdNotes[cdNotes.length - 1];
  assert.equal(digest.title, '1 video from artists waiting 2+ days');
  assert.match(digest.body, /Amina K "Waits"/);
  assert.equal(digest.link, '/portfolio-submissions');
  assert.equal((await notes(admin, 'portfolio_submitted')).length, adminBefore, 'a reminder is not copied to admins');
  for (const [who, before] of [[nihala, herBefore], [sana, sanaBefore]]) {
    const mine = await notes(who, 'portfolio_sent_back');
    assert.equal(mine.length, before + 1, who.user.name);
    assert.equal(mine[mine.length - 1].title, 'Your video still waits for its new version');
    assert.match(mine[mine.length - 1].body, /sent it back 4 days ago: "Too cold, warm it up"/);
    assert.equal(mine[mine.length - 1].link, '/reels');
  }
  // the next day: nothing new is stuck — nobody is told again
  const again = await runStuckVideoReminders(new Date(Date.now() + DAY));
  assert.equal(again.cdTold + again.artistsTold, 0, JSON.stringify(again));
  assert.equal((await notes(cd, 'portfolio_submitted')).length, cdBefore + 1);
  assert.equal((await notes(nihala, 'portfolio_sent_back')).length, herBefore + 1);
  // two days on, the fresh one (and the v2 from before) have waited too long as well: the CD hears again, every one listed
  const later = await runStuckVideoReminders(new Date(Date.now() + 2.5 * DAY));
  assert.equal(later.waiting, 3, JSON.stringify(later));
  const last = (await notes(cd, 'portfolio_submitted')).at(-1);
  assert.equal(last.title, '3 videos from artists waiting 2+ days');
  assert.match(last.body, /^Amina K "Waits" \(since [^)]+\), /, 'the longest waiting first');
});

// audit 2026-12-15: two sends at the same moment — the loser gave back by time, and in the same millisecond that freed the WINNER's
// files too (they could then be sent again). Now each send gives back only what it took.
await check('a double tap on Submit: ONE goes in; its files stay taken by it (the other send gives back nothing of its)', async () => {
  const e = await edited();
  const r = await rawClip();
  const body = { day: yesterday, editedUploadId: e, rawUploadIds: [r], title: 'Double tap' };
  const sends = await Promise.all(Array.from({ length: 6 }, () => call('POST', `/works/${B1}/submit`, nihala, body)));
  const codes = sends.map((x) => x.status).sort();
  assert.deepEqual(codes, [201, 409, 409, 409, 409, 409], JSON.stringify(sends.map((x) => x.body.message ?? x.status)));
  const ups = await Upload.find({ _id: { $in: [e, r] } }).lean();
  assert.ok(ups.every((u) => u.usedAt), 'both still taken');
  assert.equal(new Set(ups.map((u) => u.usedBy)).size, 1, 'by the same send');
  assert.ok(ups[0].usedBy);
  assert.equal((await call('POST', `/works/${B1}/submit`, nihala, body)).status, 409, 'and cannot be sent again');
  assert.equal(await Item.countDocuments({ title: 'Double tap' }), 1);
});

console.log('Full look or one part (the user, 2026-12-16)');
await check('her guessed part on each work comes with it: put down as "Hair" → hair; nothing says (no skills, a plain role) → none, she picks', async () => {
  const w = async (who) => ((await call('GET', '/me?month=all', who)).body.works ?? []).find((x) => x.bookingId === String(B1));
  assert.deepEqual((await w(nihala)).myParts, []);
  assert.deepEqual((await w(sana)).myParts, ['hair']);
});

await check('one part: only she who sent it is credited, for that part — her team-mate never sees it; approved, only she is told', async () => {
  const body = async (extra) => ({ day: yesterday, editedUploadId: await edited(sana), rawUploadIds: [await rawClip(sana)], title: 'Hair only', ...extra });
  assert.match((await call('POST', `/works/${B1}/submit`, sana, await body({ look: 'part' }))).body.message, /makeup, hair or saree draping/);
  assert.match((await call('POST', `/works/${B1}/submit`, sana, await body({ look: 'part', part: 'nails' }))).body.message, /makeup, hair or saree draping/);
  assert.match((await call('POST', `/works/${B1}/submit`, sana, await body({ look: 'team' }))).body.message, /full look, or just your part/);
  const ok = await call('POST', `/works/${B1}/submit`, sana, await body({ look: 'part', part: 'hair' }));
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  const id = ok.body.id;
  const it = await Item.findById(id).lean();
  assert.equal(it.look, 'part');
  assert.deepEqual(it.artistIds.map(String), [sana.id], 'her alone, not the lead');
  assert.deepEqual(it.credits.map((c) => [String(c.employeeId), c.part]), [[sana.id, 'hair']]);
  const mine = (await myPost(sana, id)).review;
  assert.deepEqual([mine.state, mine.look, mine.label, mine.byMe], ['submitted', 'part', 'Hair', true]);
  assert.equal(await myPost(nihala, id), undefined, 'the lead does not see her team-mate\'s hair video');
  assert.equal((await call('GET', `/items/${id}/media`, nihala)).status, 404, 'nor play it');
  assert.equal((await call('DELETE', `/items/${id}/submission`, nihala)).status, 409, 'nor take it back');
  const x = (await call('GET', '/manage/submissions', cd)).body.items.find((i) => i.id === id);
  assert.deepEqual([x.look, x.label, x.people.map((p) => `${p.name}:${p.part}`)], ['part', 'Hair', ['Sana Hair:hair']]);
  const [herBefore, leadBefore] = [(await notes(sana, 'portfolio_approved')).length, (await notes(nihala, 'portfolio_approved')).length];
  assert.equal((await call('PUT', `/manage/items/${id}/review`, cd, { action: 'approve' })).status, 200);
  assert.equal((await notes(sana, 'portfolio_approved')).length, herBefore + 1);
  assert.equal((await notes(nihala, 'portfolio_approved')).length, leadBefore, 'the lead is not told: it is not in her portfolio');
  // in the gallery as Sana's hair video
  const g = ((await call('GET', '/others?scope=gallery', cd)).body.posts ?? []).find((p) => p.id === id);
  assert.ok(g, 'in the gallery');
});

await check('the full look, sent by the assistant: the day\'s team, each with her part; the lead can see it but not take it back', async () => {
  const ok = await call('POST', `/works/${B1}/submit`, sana, { day: yesterday, editedUploadId: await edited(sana), rawUploadIds: [await rawClip(sana)], title: 'Bride', look: 'full' });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  const it = await Item.findById(ok.body.id).lean();
  assert.deepEqual(it.credits.map((c) => `${String(c.employeeId) === nihala.id ? 'lead' : 'sana'}:${c.part}`).sort(), ['lead:', 'sana:hair'], 'the lead\'s part unknown here (the CD sets it) — as for any video added');
  const lead = (await myPost(nihala, ok.body.id)).review;
  assert.deepEqual([lead.look, lead.byMe, lead.submittedByName], ['full', false, 'Sana Hair']);
  assert.equal((await call('DELETE', `/items/${ok.body.id}/submission`, nihala)).status, 409, 'only Sana takes it back');
  assert.equal((await call('DELETE', `/items/${ok.body.id}/submission`, sana)).status, 200);
});

console.log('\nFixes of 2026-12-17 (the portfolio review audit)');
await check('while a full look waits, only the one who sent it sends a newer one — her team-mate cannot replace it unseen; once sent back, any of them can', async () => {
  dropboxOn();
  const ok = await call('POST', `/works/${B1}/submit`, sana, { day: yesterday, editedUploadId: await edited(sana), rawUploadIds: [await rawClip(sana)], title: 'Bride', look: 'full' });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  const ID = ok.body.id;
  const mine = await edited(nihala);
  const refused = await call('PUT', `/items/${ID}/version`, nihala, { editedUploadId: mine });
  assert.equal(refused.status, 409);
  assert.match(refused.body.message, /Sana Hair sent this video — only she/);
  const start = await call('POST', `/works/${B1}/submission-video`, nihala, { size: 200, day: yesterday, fileName: 'x.mp4', itemId: ID });
  assert.equal(start.status, 409, 'not even started for it');
  assert.equal((await Item.findById(ID).lean()).version ?? 1, 1);
  const back = await call('PUT', `/manage/items/${ID}/review`, cd, { action: 'send_back', reasons: ['colour'], note: 'Warmer colour please', version: 1 });
  assert.equal(back.status, 200, JSON.stringify(back.body));
  // Marketing's answer on the old file (as if it had been posted before it was sent back): the new file is decided afresh
  await Item.updateOne({ _id: ID }, { $set: { post: { state: 'posted', permalink: 'https://www.instagram.com/reel/OLD1/', byName: 'Meera' } } });
  const v2 = await call('PUT', `/items/${ID}/version`, nihala, { editedUploadId: mine });
  assert.equal(v2.status, 200, JSON.stringify(v2.body));
  assert.equal(v2.body.version, 2);
  const after = await Item.findById(ID).lean();
  assert.equal(after.post, undefined, 'v2 goes to Ready to post afresh');
  assert.equal(after.versions[0].post.state, 'posted', 'the old file keeps what was said of it');
  assert.equal(after.versions[0].byArtist, undefined, 'an artist\'s file: counted on the scorecard');
  // a sent back from WAITING video cannot be "put back" (it was never in Reels)
  const again = await call('PUT', `/manage/items/${ID}/review`, cd, { action: 'send_back', reasons: ['colour'], note: 'Still too cold', version: 2 });
  assert.equal(again.status, 200);
  const pb = await call('PUT', `/manage/items/${ID}/review`, cd, { action: 'put_back', version: 2 });
  assert.equal(pb.status, 409);
  assert.match(pb.body.message, /Only a video that was in Reels/);
  assert.equal((await call('GET', '/manage/submissions?state=returned', cd)).body.items.find((i) => i.id === ID).canPutBack, false);
});

await check('a published v2 is sent back from the gallery with the version the gallery shows; a send-back by mistake is put back as it was', async () => {
  dropboxOn();
  const ok = await call('POST', `/works/${B1}/submit`, nihala, { day: yesterday, editedUploadId: await edited(), rawUploadIds: [await rawClip()], title: 'Second look', look: 'full' });
  const ID = ok.body.id;
  assert.equal((await call('PUT', `/manage/items/${ID}/review`, cd, { action: 'send_back', reasons: ['colour'], note: 'Warmer colour please', version: 1 })).status, 200);
  assert.equal((await call('PUT', `/items/${ID}/version`, nihala, { editedUploadId: await edited() })).status, 200);
  assert.equal((await call('PUT', `/manage/items/${ID}/review`, cd, { action: 'approve', version: 2 })).status, 200);
  const shown = (await call('GET', '/others?scope=gallery', cd)).body.posts.find((p) => p.id === ID);
  assert.equal(shown.version, 2, 'the gallery says which file it shows');
  assert.equal((await call('GET', '/reels', fida)).body.posts.find((p) => p.id === ID).version, 2, 'and Reels');
  const liveAt = (await Item.findById(ID).lean()).liveAt;
  const back = await call('PUT', `/manage/items/${ID}/review`, cd, { action: 'send_back', reasons: ['colour'], note: 'Oops — wrong video', version: shown.version });
  assert.equal(back.status, 200, JSON.stringify(back.body));
  assert.equal((await Item.findById(ID).lean()).sentBack.fromStatus, 'published');
  const listed = (await call('GET', '/manage/submissions?state=returned', cd)).body.items.find((i) => i.id === ID);
  assert.equal(listed.canPutBack, true);
  assert.equal((await call('PUT', `/manage/items/${ID}/review`, nihala, { action: 'put_back', version: 2 })).status, 403, 'the CD only');
  const pb = await call('PUT', `/manage/items/${ID}/review`, cd, { action: 'put_back', version: 2 });
  assert.equal(pb.status, 200, JSON.stringify(pb.body));
  const it = await Item.findById(ID).lean();
  assert.deepEqual([it.status, it.sentBack ?? null, String(it.liveAt)], ['published', null, String(liveAt)], 'as it was, in its old place');
  assert.ok((await reelIds(fida)).includes(ID));
  assert.equal((await call('PUT', `/manage/items/${ID}/review`, cd, { action: 'put_back', version: 2 })).status, 409, 'not sent back any more');
});

await check('a video nobody credited can upload to is not sent back (it would stay out of Reels for good)', async () => {
  const ghost = await Employee.create({ name: 'Outsource Artist', department: 'Artists', status: 'active', artistRole: 'artist' });
  const it = await Item.create({
    link: 'https://www.dropbox.com/scl/fi/gh/Ghost.mp4?rlkey=g', fileUrl: 'https://www.dropbox.com/scl/fi/gh/Ghost.mp4?rlkey=g&raw=1', fileName: 'Ghost.mp4', mediaType: 'video', contentType: 'video',
    bookingId: B1, artistIds: [ghost._id], publishedDate: new Date(), workDay: yesterday,
  });
  const r = await call('PUT', `/manage/items/${it._id}/review`, cd, { action: 'send_back', reasons: ['colour'], note: 'Warmer colour please' });
  assert.equal(r.status, 409);
  assert.match(r.body.message, /Nobody on this video has an artist login/);
  assert.equal((await Item.findById(it._id).lean()).status, 'published');
});

await check('a new version goes by her credit on the video, not the booking\'s team today (credited by the CD, or moved off the booking)', async () => {
  dropboxOn();
  const it = await Item.create({
    link: 'https://www.dropbox.com/scl/fi/cr/Credit.mp4?rlkey=c', fileUrl: 'https://www.dropbox.com/scl/fi/cr/Credit.mp4?rlkey=c&raw=1', fileName: 'Credit.mp4', mediaType: 'video', contentType: 'video',
    bookingId: B1, artistIds: [fida.emp._id], publishedDate: new Date(), workDay: yesterday, status: 'returned',
    sentBack: { kind: 'reedit', reasons: ['colour'], note: 'Warmer colour please', at: new Date() },
  });
  const plain = await call('POST', `/works/${B1}/submission-video`, fida, { size: 200, day: yesterday, fileName: 'x.mp4' });
  assert.equal(plain.status, 403, 'not on this booking — a new video of it is not hers to send');
  const up = await upload(fida, `/works/${B1}/submission-video`, { day: yesterday, fileName: 'Fixed.mp4', itemId: String(it._id) });
  const v = await call('PUT', `/items/${it._id}/version`, fida, { editedUploadId: up, note: 'Warmer now' });
  assert.equal(v.status, 200, JSON.stringify(v.body));
  assert.deepEqual([v.body.status, v.body.version], ['submitted', 2]);
  const other = await call('POST', `/works/${B1}/submission-video`, rev1, { size: 200, day: yesterday, fileName: 'x.mp4', itemId: String(it._id) });
  assert.equal(other.status, 403, 'not an artist');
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
