// End-to-end check of a bride's raw footage SPLIT INTO EDIT JOBS (user, 2026-12-23) — against a THROWAWAY local MongoDB (needs a mongod on
// 127.0.0.1:27099; refuses to run against anything else and drops its database first) and a stand-in Dropbox on localhost:
//
//   mkdir -p /tmp/lead-e2e && mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/lead-e2e --fork --logpath /tmp/lead-e2e/log
//   node tests/e2e/work-edits.e2e.mjs
//
// The artists' raw files are in (Dropbox: Artist → Month → Bride). The MARKETING HEAD (Marketing Admin / Manager) splits the work by
// output — Reel 1, Reel 2 → one editor, Photo 1 → another — each a task on the editor's Team Dashboard. The editor downloads the raw
// files, sends the edited file (a Dropbox link, or uploaded from the app into the artist's folder → Edited/), the head sends it back
// or approves it: into the gallery under the bride's work and the artists ticked (their portfolios) — or, "Show in artist portfolio"
// off, Marketing's library only. Reopened: it leaves the gallery.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import http from 'node:http';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
// NOTHING leaves this machine: every outbound key is blanked (the code loads the real .env, which never overrides a set variable)
for (const k of [
  'NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN',
  'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET',
  'META_ACCESS_TOKEN', 'META_PAGE_TOKEN', 'IG_ACCESS_TOKEN', 'DROPBOX_ACCESS_TOKEN', 'DROPBOX_REFRESH_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET',
  'FIREBASE_SERVICE_ACCOUNT', 'GOOGLE_APPLICATION_CREDENTIALS',
]) {
  process.env[k] = '';
}
process.env.VIDEO_THUMBS = 'off';
process.env.REEL_REVIEW = 'off';
await mongoose.connect('mongodb://127.0.0.1:27099/work_edits_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const M = (n) => mongoose.model(n);
const [User, Employee, Booking, Item, Footage, Notification, Upload, Task, Asset, Edit] = [
  'User', 'Employee', 'Booking', 'PortfolioItem', 'WorkFootage', 'Notification', 'PortfolioUpload', 'MarketingTask', 'MarketingAsset', 'WorkEdit',
].map(M);
const E = await import(new URL('models/MarketingEod.js', root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
await import(new URL('utils/asyncErrors.js', root));
const { addDays, todayIst } = await import(new URL('utils/istDate.js', root));
const { CHUNK_BYTES } = await import(new URL('utils/portfolioUpload.js', root));
const { READY_BASE } = await import(new URL('services/readyToPost.js', root));
const { workFolderNow } = await import(new URL('services/shootDropbox.js', root));
// never Cloudinary: an approved PHOTO's picture is copied (controllers/artistGalleryController.js keepDropboxPictures) — here to a
// stand-in. The real copier loads config/cloudinary.js, which reads the live .env OVER these settings (override) — never let it load.
const { _setThumbCopier } = await import(new URL('services/portfolioThumbs.js', root));
const copies = [];
_setThumbCopier(async (src, name) => {
  copies.push({ src, name });
  return `https://res.cloudinary.com/test/${name}.jpg`;
});
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
const noOutside = () => {
  for (const k of ['CLOUDINARY_API_SECRET', 'NODEMAILER_PASS', 'DROPBOX_REFRESH_TOKEN']) assert.equal(process.env[k], '', `SAFETY: ${k} must stay blank`);
  assert.equal(process.env.JWT_SECRET, 'e2e-secret', 'SAFETY: the live .env was loaded over the test settings');
};
noOutside();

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
        dbx.sessions.set(`sess${dbx.n}`, []);
        return send(200, { session_id: `sess${dbx.n}` });
      }
      const parts = dbx.sessions.get(arg.cursor.session_id);
      if (!parts) return send(409, { error_summary: 'not_found/..', error: { '.tag': 'not_found' } });
      const have = parts.reduce((a, b) => a + b.length, 0);
      if (arg.cursor.offset !== have) return send(409, { error_summary: 'incorrect_offset/..', error: { '.tag': 'incorrect_offset', correct_offset: have } });
      if (path === 'files/upload_session/append_v2') {
        parts.push(bytes);
        return send(200, null);
      }
      let target = arg.commit.path;
      if (dbx.files.has(target)) target = target.replace(/(\.[^.]+)$/, ' (1)$1');
      dbx.folders.add(dirOf(target));
      dbx.files.set(target, { size: have, at: new Date().toISOString() });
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
      return send(200, { link: `https://dl.dropboxusercontent.com/tmp/${encodeURIComponent(body.path.split('/').pop())}` });
    }
    if (path === 'sharing/create_shared_link_with_settings') {
      const name = body.path.split('/').pop();
      return send(200, { url: `https://www.dropbox.com/scl/fi/f${encodeURIComponent(body.path).length}/${encodeURIComponent(name)}?rlkey=k1&dl=0` });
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
app.use('/api/work-footage', await imp('routes/workFootageRoutes.js'));
app.use('/api/artist-portfolio', await imp('routes/artistPortfolioRoutes.js'));
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api`;
const call = async (method, path, who, body) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(who ? { authorization: `Bearer ${who.token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text };
};
const piece = async (who, id, offset, bytes) => {
  const res = await fetch(`${base}/artist-portfolio/uploads/${id}?offset=${offset}`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream', authorization: `Bearer ${who.token}` }, body: bytes });
  return { status: res.status };
};
const video = (size) => {
  const b = Buffer.alloc(size, 7);
  Buffer.from([0, 0, 0, 0x20]).copy(b, 0);
  Buffer.from('ftypisom').copy(b, 4);
  return b;
};

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try { await fn(); pass += 1; console.log(`  ✔ ${name}`); } catch (e) { failures.push(name); console.log(`  ✖ ${name}\n      ${String(e.stack ?? e.message).split('\n').slice(0, 8).join('\n      ')}`); }
};

let n = 0;
const login = async (name, role, dept = 'Artists') => {
  n += 1;
  const emp = await Employee.create({ name, department: dept, status: 'active', artistRole: 'artist', phone: `90000000${String(n).padStart(2, '0')}` });
  const user = await User.create({ name, email: `u${n}@e2e.test`, password: 'secret123', role, employeeId: emp._id });
  return { emp, user, id: String(emp._id), token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const { default: Role } = await import(new URL('models/Role.js', root));
await Role.updateOne({ key: 'marketing_staff' }, { $setOnInsert: { key: 'marketing_staff', label: 'Marketing staff', permissions: ['marketing'] } }, { upsert: true });
const irfana = await login('Irfana', 'artist');
const anu = await login('Anu', 'artist');
const salmaan = await login('Salmaan', 'marketing_admin', 'Marketing'); // the head (and on the team)
const mubeena = await login('Mubeena', 'marketing_manager', 'Marketing'); // the other head
const shahala = await login('Shahala', 'marketing_staff', 'Marketing'); // an editor
const fathima = await login('Fathima', 'marketing_staff', 'Marketing'); // an editor
const member = async (who) => E.MarketingTeamMember.create({ name: who.user.name, shortName: who.user.name.slice(0, 3).toUpperCase(), userId: who.user._id, isActive: true });
const [mSalmaan, mShahala, mFathima] = [await member(salmaan), await member(shahala), await member(fathima)];
const mAshique = await E.MarketingTeamMember.create({ name: 'Ashique', shortName: 'ASH', isActive: true });

const today = todayIst();
const yesterday = addDays(today, -1);
const tomorrow = addDays(today, 1);
const at = (day, hh = 10) => new Date(`${day}T${String(hh).padStart(2, '0')}:00:00+05:30`);
const b1 = await Booking.create({
  bookingNumber: 'BK-2001', customerName: 'Amina K', service: 'Bridal Makeup', bookingDate: at(yesterday), serviceStart: at(yesterday), serviceEnd: at(yesterday, 18),
  status: 'confirmed', totalPrice: 30000, selectedDates: [yesterday], contentCreationRequired: true,
  assignedStaff: [{ employeeId: irfana.emp._id, artistName: 'Irfana', roleType: 'lead', role: 'Lead Artist' }, { employeeId: anu.emp._id, artistName: 'Anu', roleType: 'assistant', role: 'Assistant' }],
});
const b2 = await Booking.create({
  bookingNumber: 'BK-2002', customerName: 'Nothing Yet', service: 'Bridal Makeup', bookingDate: at(yesterday), serviceStart: at(yesterday), serviceEnd: at(yesterday, 18), status: 'confirmed', totalPrice: 20000, selectedDates: [yesterday],
  assignedStaff: [{ employeeId: anu.emp._id, artistName: 'Anu', roleType: 'lead' }],
});
// Irfana's raw clips are in her folder (Artist → Month → Bride); Anu opened her upload page but sent nothing
const her = workFolderNow(b1.toObject(), yesterday, { id: irfana.id, name: 'Irfana' });
const anuFolder = workFolderNow(b1.toObject(), yesterday, { id: anu.id, name: 'Anu' });
dbx.folders.add(her.path);
dbx.folders.add(anuFolder.path);
for (const f of ['IMG_1001.MOV', 'IMG_1002.MOV']) dbx.files.set(`${her.path}/${f}`, { size: 5000, at: new Date().toISOString() });
const rec = await Footage.create({
  bookingId: b1._id, day: yesterday, folderName: her.title, status: 'new', firstAt: new Date(), totalBytes: 10000,
  folders: [{ employeeId: irfana.emp._id, artist: 'Irfana', path: her.path }, { employeeId: anu.emp._id, artist: 'Anu', path: anuFolder.path }],
  files: ['IMG_1001.MOV', 'IMG_1002.MOV'].map((f) => ({ name: f, path: `${her.path}/${f}`, size: 5000, modifiedAt: new Date(), artist: 'Irfana' })),
  links: [{ url: 'https://www.dropbox.com/scl/fo/abc/folder?rlkey=x&dl=0', label: 'Dropbox folder · Irfana', source: 'dropbox', addedByName: 'Dropbox', folderPath: her.path }],
});
const empty = await Footage.create({ bookingId: b2._id, day: yesterday, folderName: 'Nothing yet', status: 'new', folders: [{ employeeId: anu.emp._id, artist: 'Anu', path: '/x' }] });

const notes = (who, type) => Notification.find({ recipient: who.user._id, type }).sort({ createdAt: 1 }).lean();
const R = `/work-footage/${rec._id}/edits`;
let jobs = {};
const reload = async () => {
  const r = await call('GET', R, salmaan);
  assert.equal(r.status, 200, r.text);
  jobs = Object.fromEntries(r.body.jobs.map((j) => [j.title, j]));
  return r.body;
};

console.log('Who may');
await check('Marketing only; editors see, only the head splits; nothing to split before the raw files are in', async () => {
  assert.equal((await call('GET', '/work-footage/edits/setup', irfana)).status, 403, 'an artist');
  const s = await call('GET', '/work-footage/edits/setup', shahala);
  assert.equal(s.status, 200, s.text);
  assert.equal(s.body.isHead, false);
  assert.equal(s.body.me, String(mShahala._id));
  assert.deepEqual(s.body.outputs.map((o) => o.key), ['reel', 'teaser', 'film', 'story', 'photo']);
  assert.ok(s.body.reasons.some((r) => r.key === 'quality'));
  assert.equal((await call('GET', '/work-footage/edits/setup', mubeena)).body.isHead, true, 'the Marketing Manager is a head');
  const byEditor = await call('POST', R, shahala, { rows: [{ output: 'reel', editorMemberId: String(mShahala._id) }] });
  assert.equal(byEditor.status, 403);
  assert.match(byEditor.body.message, /Marketing Admin or Manager/);
  const none = await call('POST', `/work-footage/${empty._id}/edits`, salmaan, { rows: [{ output: 'reel', editorMemberId: String(mShahala._id) }] });
  assert.equal(none.status, 409);
  assert.match(none.body.message, /No raw files are in yet/);
});

console.log('The head splits the work');
await check('the day: its team — Irfana\'s raw files are in, Anu\'s not — ticked by default: Irfana', async () => {
  const d = await reload();
  assert.equal(d.footage.client, 'Amina K');
  assert.equal(d.footage.fileCount, 2);
  assert.deepEqual(d.team.map((m) => [m.name, m.hasRaw]), [['Irfana', true], ['Anu', false]]);
  assert.deepEqual(d.defaultCredits, [irfana.id]);
  assert.deepEqual(d.jobs, []);
  assert.equal(d.isHead, true);
});

await check('refusals: an editor not on the team, an artist not on the day, nobody ticked', async () => {
  const notTeam = await call('POST', R, salmaan, { rows: [{ output: 'reel', editorMemberId: String(new mongoose.Types.ObjectId()) }] });
  assert.equal(notTeam.status, 400);
  assert.match(notTeam.body.message, /not on the team/);
  const stranger = await call('POST', R, salmaan, { rows: [{ output: 'reel', editorMemberId: String(mShahala._id) }], credits: [salmaan.id] });
  assert.match(stranger.body.message, /worked that day/);
  const nobody = await call('POST', R, salmaan, { rows: [{ output: 'reel', editorMemberId: String(mShahala._id) }], credits: [] });
  assert.match(nobody.body.message, /Tick at least one/);
  assert.equal(await Edit.countDocuments(), 0);
});

await check('split: Reel 1, Reel 2 → Shahala (due tomorrow), Photo 1 → Fathima — tasks, notices, the footage Being edited; the old hand-off steps aside', async () => {
  // the day was handed to one editor before (the old way): that task goes when the work is split
  const old = await call('PATCH', `/work-footage/${rec._id}`, salmaan, { status: 'in_edit', editorMemberId: String(mAshique._id) });
  assert.equal(old.status, 200, old.text);
  const oldTask = (await Footage.findById(rec._id).lean()).taskId;
  assert.ok(oldTask);
  const r = await call('POST', R, salmaan, {
    rows: [
      { output: 'reel', count: 2, editorMemberId: String(mShahala._id), dueDate: tomorrow, note: 'Soft music, no text' },
      { output: 'photo', editorMemberId: String(mFathima._id) },
    ],
  });
  assert.equal(r.status, 201, r.text);
  assert.deepEqual(r.body.jobs.map((j) => [j.title, j.editorName, j.status]), [['Reel 1', 'Shahala', 'to_edit'], ['Reel 2', 'Shahala', 'to_edit'], ['Photo 1', 'Fathima', 'to_edit']]);
  assert.deepEqual(r.body.jobs[0].credits.map((c) => c.name), ['Irfana'], 'the default: whose raw files are in');
  assert.equal(r.body.jobs[0].toPortfolio, true);
  assert.equal(r.body.jobs[0].dueDate, tomorrow);
  assert.equal(r.body.summary.total, 3);
  // tasks on the editors' Team Dashboards
  assert.equal(await Task.countDocuments({ assigneeId: mShahala._id }), 2);
  const photoTask = await Task.findOne({ assigneeId: mFathima._id }).lean();
  assert.match(photoTask.title, /Edit Photo 1 — Amina K #BK-2001/);
  assert.equal(await Task.exists({ _id: oldTask }), null, 'the one-editor task is gone');
  // each editor told once
  const sh = await notes(shahala, 'work_edit_assigned');
  assert.equal(sh.length, 1);
  assert.match(sh[0].title, /Reel 1, Reel 2/);
  assert.equal((await notes(fathima, 'work_edit_assigned')).length, 1);
  assert.equal((await notes(irfana, 'work_edit_assigned')).length, 0, 'artists are not told');
  // a notice opens My Edits: one job → that job; several → the page
  assert.equal(sh[0].link, '/marketing/edits');
  const photoJob = await Edit.findOne({ editorMemberId: mFathima._id }).lean();
  assert.equal((await notes(fathima, 'work_edit_assigned'))[0].link, `/marketing/edits?edit=${photoJob._id}`);
  // the editor's task is a job task: not changed or deleted on the Team Dashboard, and it opens the job
  const { jobsOfTasks } = await imp('services/taskJobs.js');
  const job = (await jobsOfTasks([photoTask._id])).get(String(photoTask._id));
  assert.deepEqual([job?.kind, job?.link, job?.lockDue], ['work_edit', `/marketing/edits?edit=${photoJob._id}`, true]);
  const f = await Footage.findById(rec._id).lean();
  assert.deepEqual([f.status, f.editorName, f.editorMemberId], ['in_edit', 'Shahala, Fathima', null]);
  // the Footage tab: the jobs counted on the item; the one-editor buttons refuse now
  const inbox = await call('GET', '/work-footage/inbox', salmaan);
  const it = inbox.body.items.find((x) => x.id === String(rec._id));
  assert.deepEqual([it.jobs.total, it.jobs.toEdit, it.jobs.editors], [3, 3, ['Shahala', 'Fathima']]);
  const manual = await call('PATCH', `/work-footage/${rec._id}`, salmaan, { status: 'edited' });
  assert.equal(manual.status, 409);
  assert.match(manual.body.message, /split into edit jobs/);
  await reload();
});

console.log('The editor');
await check('My edits; only its editor starts it; the task follows', async () => {
  const mine = await call('GET', '/work-footage/edits?editor=me', shahala);
  assert.equal(mine.status, 200, mine.text);
  assert.deepEqual(mine.body.items.map((j) => [j.title, j.mine, j.client]), [['Reel 1', true, 'Amina K'], ['Reel 2', true, 'Amina K']]);
  assert.equal(mine.body.counts.mine, 2);
  const notHers = await call('POST', `/work-footage/edits/${jobs['Reel 1'].id}/start`, fathima);
  assert.equal(notHers.status, 403);
  const s = await call('POST', `/work-footage/edits/${jobs['Reel 1'].id}/start`, shahala);
  assert.equal(s.status, 200, s.text);
  assert.equal(s.body.status, 'editing');
  assert.equal((await Task.findById((await Edit.findById(jobs['Reel 1'].id).lean()).taskId).lean()).status, 'in_progress');
  assert.equal((await call('POST', `/work-footage/edits/${jobs['Reel 1'].id}/start`, shahala)).status, 409, 'already started');
  // one job, as a notice or a task opens it: anyone in Marketing; not the artists; a wrong id → 404
  const one = await call('GET', `/work-footage/edits/${jobs['Reel 1'].id}`, shahala);
  assert.equal(one.status, 200, one.text);
  assert.deepEqual([one.body.edit.title, one.body.edit.status, one.body.edit.mine, one.body.edit.client, one.body.isHead], ['Reel 1', 'editing', true, 'Amina K', false]);
  const asHead = await call('GET', `/work-footage/edits/${jobs['Reel 1'].id}`, salmaan);
  assert.deepEqual([asHead.body.edit.mine, asHead.body.isHead], [false, true]);
  assert.equal((await call('GET', `/work-footage/edits/${jobs['Reel 1'].id}`, irfana)).status, 403);
  assert.equal((await call('GET', '/work-footage/edits/nope', shahala)).status, 404);
  assert.equal((await call('GET', `/work-footage/edits/${new mongoose.Types.ObjectId()}`, shahala)).status, 404);
});

await check('the raw files to download: every artist\'s folder of the day, a short link each — for its editor and the head only', async () => {
  dropboxOn();
  const r = await call('GET', `/work-footage/edits/${jobs['Reel 1'].id}/raw`, shahala);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.files.map((f) => f.name).sort(), ['IMG_1001.MOV', 'IMG_1002.MOV']);
  assert.ok(r.body.files.every((f) => f.url.startsWith('https://dl.dropboxusercontent.com/tmp/')));
  assert.equal((await call('GET', `/work-footage/edits/${jobs['Reel 1'].id}/raw`, fathima)).status, 403);
  assert.equal((await call('GET', `/work-footage/edits/${jobs['Reel 1'].id}/raw`, mubeena)).status, 200);
});

await check('a version by link: a Dropbox video for a reel (not a photo, not another site) → In review, the heads told', async () => {
  const id = jobs['Reel 1'].id;
  const photo = await call('POST', `/work-footage/edits/${id}/version`, shahala, { url: 'https://www.dropbox.com/scl/fi/p1/cover.jpg?rlkey=a&dl=0' });
  assert.equal(photo.status, 400);
  assert.match(photo.body.message, /A video goes here/);
  assert.equal((await call('POST', `/work-footage/edits/${id}/version`, shahala, { url: 'https://drive.google.com/file/d/x' })).status, 400);
  const v = await call('POST', `/work-footage/edits/${id}/version`, shahala, { url: 'https://www.dropbox.com/scl/fi/r1/Reel%201%20v1.mp4?rlkey=a&dl=0', note: 'First cut' });
  assert.equal(v.status, 201, v.text);
  assert.equal(v.body.status, 'in_review');
  assert.deepEqual(v.body.versions.map((x) => [x.n, x.fileName, x.note, x.byName]), [[1, 'Reel 1 v1.mp4', 'First cut', 'Shahala']]);
  assert.equal((await notes(salmaan, 'work_edit_review')).length, 1);
  assert.equal((await notes(mubeena, 'work_edit_review')).length, 1);
  assert.equal((await notes(salmaan, 'work_edit_review'))[0].link, `/marketing/edits?edit=${id}`, 'the head\'s notice opens that job');
  assert.equal((await Task.findById((await Edit.findById(id).lean()).taskId).lean()).status, 'pending');
});

console.log('The head reviews');
await check('send back: the version watched must be the newest, a reason and a note; the editor told', async () => {
  const id = jobs['Reel 1'].id;
  assert.equal((await call('PUT', `/work-footage/edits/${id}/review`, shahala, { action: 'send_back', version: 1, reasons: ['audio'], note: 'Music too loud' })).status, 403, 'not a head');
  const stale = await call('PUT', `/work-footage/edits/${id}/review`, mubeena, { action: 'send_back', version: 2, reasons: ['audio'], note: 'Music too loud' });
  assert.equal(stale.status, 409);
  assert.match(stale.body.message, /watch it first/);
  assert.match((await call('PUT', `/work-footage/edits/${id}/review`, mubeena, { action: 'send_back', version: 1, note: 'Music too loud' })).body.message, /reason/);
  const r = await call('PUT', `/work-footage/edits/${id}/review`, mubeena, { action: 'send_back', version: 1, reasons: ['audio'], note: 'Music too loud' });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.body.status, r.body.lastReview.action, r.body.lastReview.note, r.body.lastReview.byName], ['changes', 'send_back', 'Music too loud', 'Mubeena']);
  const told = await notes(shahala, 'work_edit_changes');
  assert.equal(told.length, 1);
  assert.match(told[0].body, /Music too loud/);
});

let REEL_PATH;
await check('a version uploaded from the app: into Irfana\'s folder → Edited/"Reel 1 v2 · Shahala.mp4", shared, In review', async () => {
  const id = jobs['Reel 1'].id;
  dropboxOff();
  const off = await call('POST', `/work-footage/edits/${id}/upload`, shahala, { fileName: 'final.mp4', size: 100 });
  assert.equal(off.status, 409);
  assert.match(off.body.message, /paste its link/);
  dropboxOn();
  assert.equal((await call('POST', `/work-footage/edits/${id}/upload`, fathima, { fileName: 'final.mp4', size: 100 })).status, 403, 'not her job');
  assert.equal((await call('POST', `/work-footage/edits/${id}/upload`, shahala, { fileName: 'still.jpg', size: 100 })).status, 415, 'a photo for a reel');
  const size = CHUNK_BYTES + 500;
  const s = await call('POST', `/work-footage/edits/${id}/upload`, shahala, { fileName: 'final cut.mp4', size, note: 'Quieter music' });
  assert.equal(s.status, 201, s.text);
  assert.equal(s.body.kind, 'work_edit');
  const bytes = video(size);
  for (let off2 = 0; off2 < size; off2 += CHUNK_BYTES) assert.equal((await piece(shahala, s.body.id, off2, bytes.subarray(off2, Math.min(off2 + CHUNK_BYTES, size)))).status, 200);
  const f = await call('POST', `/artist-portfolio/uploads/${s.body.id}/finish`, shahala);
  assert.equal(f.status, 201, f.text);
  assert.equal(f.body.kind, 'work_edit');
  assert.equal(f.body.edit.status, 'in_review');
  assert.deepEqual(f.body.edit.versions.map((v) => [v.n, v.uploaded, v.note]), [[1, false, 'First cut'], [2, true, 'Quieter music']]);
  REEL_PATH = `${her.path.replace(/\/Raw$/, '')}/Edited/${her.path.split('/').slice(-2)[0]} · Reel 1 v2 · Shahala.mp4`;
  assert.ok(dbx.files.has(REEL_PATH), [...dbx.files.keys()].join('\n'));
  assert.equal((await Upload.findById(s.body.id).lean()).state, 'done');
});

await check('approve → the gallery: the bride\'s work, "Amina K · Reel 1", only the artists ticked (Irfana), live — and Ready to post', async () => {
  const id = jobs['Reel 1'].id;
  const r = await call('PUT', `/work-footage/edits/${id}/review`, salmaan, { action: 'approve', version: 2 });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.status, 'approved');
  assert.ok(r.body.itemId);
  const it = await Item.findById(r.body.itemId).lean();
  assert.deepEqual([it.title, it.status, it.mediaType, it.workDay, it.origin, it.dropboxPath], ['Amina K · Reel 1', 'published', 'video', yesterday, 'upload', REEL_PATH]);
  assert.deepEqual(it.artistIds.map(String), [irfana.id], 'Irfana only — Anu was not ticked');
  assert.deepEqual(it.credits.map((c) => String(c.employeeId)), [irfana.id]);
  assert.ok(it.liveAt);
  assert.ok(await Item.exists({ _id: it._id, ...READY_BASE }), 'waiting in Ready to post');
  assert.equal((await notes(shahala, 'work_edit_approved')).length, 1);
  assert.equal((await Task.findById((await Edit.findById(id).lean()).taskId).lean()).status, 'completed');
  assert.equal((await Footage.findById(rec._id).lean()).status, 'in_edit', 'Reel 2 and Photo 1 still open');
  await reload();
});

await check('the head ticks per edit: Photo 1 → Irfana and Anu; Reel 2 → company only ("Show in artist portfolio" off)', async () => {
  const bad = await call('PUT', `/work-footage/edits/${jobs['Photo 1'].id}`, salmaan, { credits: [irfana.id, salmaan.id] });
  assert.equal(bad.status, 400);
  assert.equal((await call('PUT', `/work-footage/edits/${jobs['Photo 1'].id}`, shahala, { credits: [irfana.id] })).status, 403, 'an editor');
  const p = await call('PUT', `/work-footage/edits/${jobs['Photo 1'].id}`, salmaan, { credits: [irfana.id, anu.id] });
  assert.equal(p.status, 200, p.text);
  assert.deepEqual(p.body.credits.map((c) => c.name), ['Irfana', 'Anu']);
  const off = await call('PUT', `/work-footage/edits/${jobs['Reel 2'].id}`, salmaan, { toPortfolio: false, credits: [] });
  assert.equal(off.status, 200, off.text);
  assert.deepEqual([off.body.toPortfolio, off.body.credits], [false, []]);
  assert.match((await call('PUT', `/work-footage/edits/${jobs['Reel 2'].id}`, salmaan, { toPortfolio: true })).body.message, /Tick at least one/);
  assert.equal((await call('PUT', `/work-footage/edits/${jobs['Reel 1'].id}`, salmaan, { note: 'x' })).status, 409, 'approved: reopen first');
});

await check('Photo 1 approved → in both artists\' portfolios; Reel 2 approved → Marketing\'s library only; the footage Edited', async () => {
  const p = await call('POST', `/work-footage/edits/${jobs['Photo 1'].id}/version`, fathima, { url: 'https://www.dropbox.com/scl/fi/p2/Photo%201.jpg?rlkey=a&dl=0' });
  assert.equal(p.status, 201, p.text);
  const ap = await call('PUT', `/work-footage/edits/${jobs['Photo 1'].id}/review`, mubeena, { action: 'approve', version: 1 });
  assert.equal(ap.status, 200, ap.text);
  const photo = await Item.findById(ap.body.itemId).lean();
  assert.deepEqual([photo.title, photo.mediaType], ['Amina K · Photo 1', 'image']);
  // its picture copied — by the stand-in, never Cloudinary
  await new Promise((r) => setTimeout(r, 50));
  noOutside();
  assert.deepEqual(copies.map((c) => c.src), ['https://www.dropbox.com/scl/fi/p2/Photo%201.jpg?rlkey=a&raw=1']);
  assert.deepEqual(photo.artistIds.map(String).sort(), [irfana.id, anu.id].sort());

  const v = await call('POST', `/work-footage/edits/${jobs['Reel 2'].id}/version`, shahala, { url: 'https://www.dropbox.com/scl/fi/r2/Teaser%20cut.mp4?rlkey=a&dl=0' });
  assert.equal(v.status, 201, v.text);
  const items = await Item.countDocuments({ bookingId: b1._id, status: 'published' });
  const ar = await call('PUT', `/work-footage/edits/${jobs['Reel 2'].id}/review`, salmaan, { action: 'approve', version: 1 });
  assert.equal(ar.status, 200, ar.text);
  assert.equal(ar.body.itemId, null);
  assert.ok(ar.body.assetId);
  assert.equal(await Item.countDocuments({ bookingId: b1._id, status: 'published' }), items, 'not in the gallery');
  const asset = await Asset.findById(ar.body.assetId).lean();
  assert.deepEqual([asset.title, asset.stage, asset.isFinal, asset.kind, asset.media, String(asset.bookingId), asset.workDay], ['Amina K · Reel 2', 'approved', true, 'reel', 'video', String(b1._id), yesterday]);
  const f = await Footage.findById(rec._id).lean();
  assert.equal(f.status, 'edited', 'every job approved');
  await reload();
});

await check('reopen: Reel 1 leaves the gallery (the editor told); Reel 2 back to In review in the library — approved again: the same asset', async () => {
  const r1 = jobs['Reel 1'];
  assert.match((await call('PUT', `/work-footage/edits/${r1.id}/review`, salmaan, { action: 'reopen' })).body.message, /reason/);
  const re = await call('PUT', `/work-footage/edits/${r1.id}/review`, salmaan, { action: 'reopen', reasons: ['colour'], note: 'Skin tone too warm' });
  assert.equal(re.status, 200, re.text);
  assert.deepEqual([re.body.status, re.body.itemId], ['changes', null]);
  assert.equal((await Item.findById(r1.itemId).lean()).status, 'removed');
  assert.equal((await Footage.findById(rec._id).lean()).status, 'in_edit');
  assert.equal((await notes(shahala, 'work_edit_changes')).length, 2);
  // a new version, approved: in the gallery again
  await call('POST', `/work-footage/edits/${r1.id}/version`, shahala, { url: 'https://www.dropbox.com/scl/fi/r3/Reel%201%20v3.mp4?rlkey=a&dl=0' });
  const ok = await call('PUT', `/work-footage/edits/${r1.id}/review`, mubeena, { action: 'approve', version: 3 });
  assert.equal(ok.status, 200, ok.text);
  assert.equal((await Item.findById(ok.body.itemId).lean()).status, 'published');

  const r2 = jobs['Reel 2'];
  await call('PUT', `/work-footage/edits/${r2.id}/review`, salmaan, { action: 'reopen', reasons: ['length'], note: 'Shorter please' });
  assert.equal((await Asset.findById(r2.assetId).lean()).stage, 'in_review');
  await call('POST', `/work-footage/edits/${r2.id}/version`, shahala, { url: 'https://www.dropbox.com/scl/fi/r4/Reel%202%20short.mp4?rlkey=a&dl=0' });
  const again = await call('PUT', `/work-footage/edits/${r2.id}/review`, salmaan, { action: 'approve', version: 2 });
  assert.equal(again.body.assetId, r2.assetId, 'the same asset');
  const a = await Asset.findById(r2.assetId).lean();
  assert.deepEqual([a.stage, a.isFinal, a.url], ['approved', true, 'https://www.dropbox.com/scl/fi/r4/Reel%202%20short.mp4?rlkey=a']);
  assert.equal(await Asset.countDocuments({ bookingId: b1._id }), 1);
  await reload();
});

console.log('More of the head\'s work');
await check('a head never approves their own edit or a file they sent — the other head does', async () => {
  const r = await call('POST', R, salmaan, { rows: [{ output: 'film', editorMemberId: String(mSalmaan._id) }] });
  assert.equal(r.status, 201, r.text);
  const film = r.body.jobs.find((j) => j.title === 'Highlight film 1');
  await call('POST', `/work-footage/edits/${film.id}/version`, salmaan, { url: 'https://www.dropbox.com/scl/fi/f1/Film.mp4?rlkey=a&dl=0' });
  const own = await call('PUT', `/work-footage/edits/${film.id}/review`, salmaan, { action: 'approve', version: 1 });
  assert.equal(own.status, 403);
  assert.match(own.body.message, /another Marketing head/);
  // the head sent a file for Shahala's job: someone else approves it
  const t = await call('POST', R, salmaan, { rows: [{ output: 'story', editorMemberId: String(mShahala._id) }] });
  const story = t.body.jobs.find((j) => j.title === 'Story 1');
  await call('POST', `/work-footage/edits/${story.id}/version`, mubeena, { url: 'https://www.dropbox.com/scl/fi/s1/Story.mp4?rlkey=a&dl=0' });
  assert.match((await call('PUT', `/work-footage/edits/${story.id}/review`, mubeena, { action: 'approve', version: 1 })).body.message, /You sent this file/);
  assert.equal((await call('PUT', `/work-footage/edits/${story.id}/review`, salmaan, { action: 'approve', version: 1 })).status, 200);
  assert.equal((await call('PUT', `/work-footage/edits/${film.id}/review`, mubeena, { action: 'approve', version: 1 })).status, 200);
  await reload();
});

await check('another editor; cancel (its task leaves the list); numbers go on; the list by due day', async () => {
  const t = await call('POST', R, mubeena, { rows: [{ output: 'teaser', editorMemberId: String(mFathima._id), dueDate: today }] });
  assert.equal(t.status, 201, t.text);
  const teaser = t.body.jobs.find((j) => j.title === 'Teaser 1');
  const moved = await call('PUT', `/work-footage/edits/${teaser.id}`, salmaan, { editorMemberId: String(mShahala._id) });
  assert.equal(moved.status, 200, moved.text);
  assert.equal(moved.body.editorName, 'Shahala');
  const task = await Task.findById((await Edit.findById(teaser.id).lean()).taskId).lean();
  assert.equal(String(task.assigneeId), String(mShahala._id));
  assert.ok((await notes(shahala, 'work_edit_assigned')).some((x) => /Teaser 1/.test(x.title)));
  const c = await call('PUT', `/work-footage/edits/${teaser.id}/review`, salmaan, { action: 'cancel' });
  assert.equal(c.status, 200, c.text);
  assert.equal(c.body.status, 'cancelled');
  assert.equal(await Task.exists({ _id: task._id }), null, 'its task is gone');
  assert.equal((await Footage.findById(rec._id).lean()).status, 'edited', 'a cancelled job does not hold the work open');
  const t2 = await call('POST', R, salmaan, { rows: [{ output: 'teaser', editorMemberId: String(mFathima._id), dueDate: tomorrow }, { output: 'photo', editorMemberId: String(mFathima._id), dueDate: today }] });
  assert.deepEqual(t2.body.jobs.filter((j) => j.status !== 'cancelled' && j.status !== 'approved').map((j) => j.title), ['Teaser 2', 'Photo 2']);
  const list = await call('GET', `/work-footage/edits?editor=${mFathima._id}&state=open`, salmaan);
  assert.deepEqual(list.body.items.map((j) => j.title), ['Photo 2', 'Teaser 2'], 'due soonest first');
  const all = await call('GET', '/work-footage/edits?state=all', salmaan);
  assert.ok(!all.body.items.some((j) => j.status === 'cancelled'), 'cancelled ones are not listed');
  assert.equal((await call('GET', '/work-footage/edits?state=nope', salmaan)).status, 400);
});

noOutside();
console.log(`\n${pass} passed, ${failures.length} failed`);
server.close();
dropbox.close();
await mongoose.disconnect();
if (failures.length) {
  console.log('FAILED:', failures.join(' | '));
  process.exit(1);
}
