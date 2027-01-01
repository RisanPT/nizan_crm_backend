// End-to-end check of THE BRIDE'S OWN PHOTOS AND VIDEOS (the user, 2026-12-15): a Dropbox upload link (file request) per booking, sent
// with the completion message and from Manage Booking; her files go to "Client uploads" in the bride's folder; the CRM lists them,
// opens them with a 4-hour link, and tells Marketing once per new batch with her "OK to post". Dropbox is a stand-in here.
// Local throwaway DB (127.0.0.1:27099) only. Run: node tests/e2e/client-media.e2e.mjs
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
await mongoose.connect('mongodb://127.0.0.1:27099/client_media_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const M = (n) => mongoose.model(n);
const [User, Employee, Booking, ClientMedia, Notification, Review] = ['User', 'Employee', 'Booking', 'ClientMedia', 'Notification', 'Review'].map(M);
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
await import(new URL('utils/asyncErrors.js', root));
const { sweepClientMedia, _resetClientMediaSweep } = await import(new URL('controllers/clientMediaController.js', root));
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
const noCloudinary = () => assert.equal(process.env.CLOUDINARY_API_SECRET, '', 'SAFETY: config/cloudinary.js must not have been loaded');
noCloudinary();

// ── a stand-in Dropbox ──────────────────────────────────────────────────────
const dbx = { folders: new Set(), files: new Map(), requests: [], fail: new Set(), calls: [], slow: 0 };
const dirOf = (p) => p.slice(0, p.lastIndexOf('/'));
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
    dbx.calls.push(path);
    if (dbx.fail.has(path)) return send(409, { error_summary: `${path}/broken/..` });
    if (dbx.slow && path === 'files/create_folder_v2') return setTimeout(() => send(200, { metadata: { path_display: body.path } }), dbx.slow);
    if (path === 'files/create_folder_v2') {
      if (dbx.folders.has(body.path)) return send(409, { error_summary: 'path/conflict/folder/..' });
      dbx.folders.add(body.path);
      return send(200, { metadata: { path_display: body.path } });
    }
    if (path === 'file_requests/create') {
      const id = `fr${dbx.requests.length + 1}`;
      dbx.requests.push({ id, ...body });
      return send(200, { id, url: `https://www.dropbox.com/request/${id}`, title: body.title, destination: body.destination });
    }
    if (path === 'files/list_folder') {
      if (!dbx.folders.has(body.path)) return send(409, { error_summary: 'path/not_found/..' });
      const entries = [...dbx.files.entries()].filter(([p]) => dirOf(p) === body.path).map(([p, f]) => ({ '.tag': 'file', name: p.split('/').pop(), path_display: p, size: f.size, server_modified: f.at }));
      return send(200, { entries, has_more: false });
    }
    if (path === 'files/move_v2') {
      if (!dbx.files.has(body.from_path)) return send(409, { error_summary: 'from_lookup/not_found/..' });
      assert.ok(dbx.folders.has(dirOf(body.to_path)), 'its folder is made first');
      let to = body.to_path;
      for (let i = 1; dbx.files.has(to); i += 1) to = body.to_path.replace(/(\.[^.]*)?$/, (x) => ` (${i})${x}`);
      dbx.files.set(to, dbx.files.get(body.from_path));
      dbx.files.delete(body.from_path);
      return send(200, { metadata: { path_display: to } });
    }
    if (path === 'files/get_temporary_link') {
      if (!dbx.files.has(body.path)) return send(409, { error_summary: 'path/not_found/..' });
      return send(200, { link: `https://dl.dropboxusercontent.com/tmp/${encodeURIComponent(body.path.split('/').pop())}` });
    }
    return send(409, { error_summary: `unknown/${path}` });
  });
});
dropbox.listen(0, '127.0.0.1');
await new Promise((r) => dropbox.once('listening', r));
const DROPBOX_URL = `http://127.0.0.1:${dropbox.address().port}`;
const dropboxOn = () => Object.assign(process.env, { DROPBOX_ACCESS_TOKEN: 'test-token', DROPBOX_API_URL: DROPBOX_URL, DROPBOX_CONTENT_URL: DROPBOX_URL });
const dropboxOff = () => Object.assign(process.env, { DROPBOX_ACCESS_TOKEN: '', DROPBOX_API_URL: '', DROPBOX_CONTENT_URL: '' });
let minute = 0;
const putFile = (folder, name, size = 1_000_000) => {
  minute += 1;
  dbx.files.set(`${folder}/${name}`, { size, at: new Date(Date.UTC(2026, 11, 10, 10, minute)).toISOString() });
};

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/bookings', await imp('routes/bookingRoutes.js'));
app.use('/api/reviews', await imp('routes/reviewRoutes.js'));
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api`;
const call = async (method, path, who, body) => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...(who ? { authorization: `Bearer ${who.token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  if (process.env.E2E_DEBUG && res.status >= 400) console.log('   ', method, path, res.status, text.slice(0, 200));
  return { status: res.status, body: json };
};

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try { await fn(); pass += 1; console.log(`  ✔ ${name}`); } catch (e) { failures.push(name); console.log(`  ✖ ${name}\n      ${String(e.stack ?? e.message).split('\n').slice(0, 8).join('\n      ')}`); }
};

let n = 0;
const login = async (name, role, { extra = {}, department = 'Artists' } = {}) => {
  n += 1;
  const emp = await Employee.create({ name, department, artistRole: 'artist' });
  const user = await User.create({ name, email: `u${n}@e2e.test`, password: 'secret123', role, employeeId: emp._id, ...extra });
  return { emp, user, id: String(emp._id), token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const nihala = await login('Nihala P T', 'artist');
const cd = await login('Cyra CD', 'artist', { extra: { creativeDirector: true } });
const mkt = await login('Meera', 'marketing_admin', { department: 'Marketing' });
const sales = await login('Riya Sales', 'sales', { department: 'Sales' });
const crm = await login('Cara CRM', 'crm', { department: 'CRM' });
const ceo = await login('Chief', 'ceo', { department: 'Management' });
const hr = await login('Hiba HR', 'hr', { department: 'HR' });
const admin = await login('Adil Admin', 'admin', { department: 'Management' });

const staff = (p, role = 'Lead Artist') => ({ employeeId: p.emp._id, artistName: p.user.name, role }); // as bookings keep it (artistName)
const raw = async (doc) => (await Booking.collection.insertOne({ status: 'confirmed', bookingItems: [], service: 'Bridal', createdAt: new Date(), ...doc })).insertedId;
const B1 = await raw({ bookingNumber: 'BK-1', customerName: 'Amina K', selectedDates: ['2026-12-05'], assignedStaff: [staff(nihala)] });
const B2 = await raw({ bookingNumber: 'BK-2', customerName: 'Fathima Z', selectedDates: ['2026-12-06', '2026-12-07'], assignedStaff: [staff(nihala)] });
const B3 = await raw({ bookingNumber: 'BK-3', customerName: 'Sana', email: 'sana@e2e.test', selectedDates: ['2026-12-08'], assignedStaff: [] });
const B4 = await raw({ bookingNumber: 'BK-4', customerName: 'Rida', selectedDates: ['2026-12-09'], assignedStaff: [] });
// Artist → Month → Bride (2026-12-28): in the lead artist's folder of the bride — the bride's own folder even for 2 days (no day subfolder)
const FOLDER1 = '/Team N Works/Nihala P T/December 2026/Amina K 5 Dec 26/Client uploads';
const FOLDER2 = '/Team N Works/Nihala P T/December 2026/Fathima Z 6 Dec 26/Client uploads';
// her upload page drops her files in a folder of its own; the bride's folder is made by her first file (2027-01-01)
const PAGES = '/Team N Works - upload pages (do not delete)';
const PAGE1 = `${PAGES}/Amina K 5 Dec 26 · Client uploads · ${String(B1).slice(-8)}`;
const PAGE2 = `${PAGES}/Fathima Z 6 Dec 26 · Client uploads · ${String(B2).slice(-8)}`;
const toMarketing = () => Notification.find({ recipient: mkt.user._id, type: 'client_media_received' }).sort({ createdAt: 1 }).lean();

console.log('Dropbox off');
await check('no link without Dropbox: POST → 409 in plain words; GET says so and shows nothing; nothing saved', async () => {
  dropboxOff();
  const r = await call('POST', `/bookings/${B1}/client-media`, sales, {});
  assert.equal(r.status, 409);
  assert.match(r.body.message, /Dropbox is not connected/);
  const g = await call('GET', `/bookings/${B1}/client-media`, sales);
  assert.equal(g.status, 200, JSON.stringify(g.body));
  assert.deepEqual([g.body.dropbox, g.body.url, g.body.files.length, g.body.maySend], [false, '', 0, true]);
  assert.equal(await ClientMedia.countDocuments(), 0);
});

console.log('Who');
await check('the booking team sends the link; the CD, Marketing and leadership only look; artists and HR see nothing', async () => {
  dropboxOn();
  for (const who of [nihala, hr]) {
    assert.equal((await call('GET', `/bookings/${B1}/client-media`, who)).status, 403, who.user.name);
    assert.equal((await call('POST', `/bookings/${B1}/client-media`, who, {})).status, 403, who.user.name);
    assert.equal((await call('GET', '/bookings/client-media', who)).status, 403, who.user.name);
  }
  for (const who of [cd, mkt, ceo]) {
    const g = await call('GET', `/bookings/${B1}/client-media`, who);
    assert.equal(g.status, 200, who.user.name);
    assert.equal(g.body.maySend, false, who.user.name);
    assert.equal((await call('POST', `/bookings/${B1}/client-media`, who, {})).status, 403, who.user.name);
  }
  assert.equal(dbx.requests.length, 0, 'nobody who may not send it made a link');
  assert.equal((await call('GET', '/bookings/nope/client-media', sales)).status, 404);
  assert.equal((await call('POST', `/bookings/${new mongoose.Types.ObjectId()}/client-media`, sales, {})).status, 404);
});

console.log('The link');
await check('first ask: her folder inside the work folder + a Dropbox upload page titled with her name; asked again → the same link', async () => {
  const r = await call('POST', `/bookings/${B1}/client-media`, sales, {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.url, 'https://www.dropbox.com/request/fr1');
  assert.deepEqual([...dbx.folders], [PAGE1], 'nothing uploaded yet: no folder among the artists\'');
  assert.deepEqual([dbx.requests[0].destination, dbx.requests[0].title], [PAGE1, "Team N Makeovers · Amina K's photos & videos"]);
  assert.equal(r.body.sentCount, 0, 'only asking for the link is not sending it');
  const again = await call('POST', `/bookings/${B1}/client-media`, admin, {});
  assert.equal(again.body.url, r.body.url);
  assert.equal(dbx.requests.length, 1, 'one upload page per booking');
  assert.equal(JSON.stringify(r.body).includes('/Team N Works'), false, 'the Dropbox path never leaves the server');
});

await check('"Ask for photos" (sent:true): counted, with who sent it last', async () => {
  await call('POST', `/bookings/${B1}/client-media`, sales, { sent: true });
  const r = await call('POST', `/bookings/${B1}/client-media`, crm, { sent: true });
  assert.deepEqual([r.body.sentCount, r.body.lastSentByName], [2, 'Cara CRM']);
  assert.ok(r.body.lastSentAt);
});

await check('six at once on a new booking: every answer the same link, one record', async () => {
  const rs = await Promise.all(Array.from({ length: 6 }, () => call('POST', `/bookings/${B2}/client-media`, sales, {})));
  assert.deepEqual(rs.map((r) => r.status), [200, 200, 200, 200, 200, 200]);
  assert.equal(new Set(rs.map((r) => r.body.url)).size, 1, rs.map((r) => r.body.url).join(','));
  assert.equal(await ClientMedia.countDocuments({ bookingId: B2 }), 1);
  assert.ok(dbx.folders.has(PAGE2) && !dbx.folders.has(FOLDER2), 'its page, and no folder yet');
  assert.equal((await ClientMedia.findOne({ bookingId: B2 }).lean()).folderPath, FOLDER2, 'a work of several days: filed under its first day');
});

console.log('Her files');
await check('nothing yet → an empty list; then 2 photos + 1 video → listed newest first, no paths; Marketing told ONCE with her "OK to post"', async () => {
  const empty = await call('GET', `/bookings/${B1}/client-media?fresh=1`, mkt);
  assert.deepEqual([empty.body.files.length, empty.body.counts], [0, { photos: 0, videos: 0, other: 0 }]);
  assert.equal((await toMarketing()).length, 0);
  await call('PUT', `/bookings/${B1}/post-consent`, sales, { answer: 'yes', note: 'ok' });
  putFile(PAGE1, 'IMG_001.jpg');
  putFile(PAGE1, 'IMG_002.jpg');
  putFile(PAGE1, 'first-look.mp4', 80_000_000);
  const r = await call('GET', `/bookings/${B1}/client-media?fresh=1`, cd);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.files.map((f) => [f.name, f.kind, f.showable]), [['Amina K 5 Dec 26 · first-look.mp4', 'video', true], ['Amina K 5 Dec 26 · IMG_002.jpg', 'picture', true], ['Amina K 5 Dec 26 · IMG_001.jpg', 'picture', true]]);
  assert.deepEqual(r.body.counts, { photos: 2, videos: 1, other: 0 });
  assert.equal(r.body.consent, 'yes');
  assert.equal(JSON.stringify(r.body).includes('/Team N Works'), false);
  assert.ok(r.body.checkedAt);
  await call('GET', `/bookings/${B1}/client-media?fresh=1`, cd);
  const told = await toMarketing();
  assert.equal(told.length, 1, 'read twice, told once');
  assert.equal(told[0].body, 'Amina K (#BK-1) sent 2 photos and 1 video. She said yes to posting.');
  assert.deepEqual([String(told[0].bookingId), told[0].link], [String(B1), '/client-media']);
  assert.ok(await Notification.exists({ recipient: admin.user._id, type: 'client_media_received' }), 'admins get their copy');
});

await check('one more photo → told about that one only; one taken out → nobody told, the next new one is told', async () => {
  putFile(PAGE1, 'IMG_003.jpg');
  await call('GET', `/bookings/${B1}/client-media?fresh=1`, sales);
  let told = await toMarketing();
  assert.equal(told.length, 2);
  assert.match(told[1].body, /sent 1 photo\./);
  dbx.files.delete(`${FOLDER1}/Amina K 5 Dec 26 · IMG_001.jpg`);
  const less = await call('GET', `/bookings/${B1}/client-media?fresh=1`, sales);
  assert.equal(less.body.files.length, 3);
  assert.equal((await toMarketing()).length, 2);
  putFile(PAGE1, 'IMG_004.jpg');
  await call('GET', `/bookings/${B1}/client-media?fresh=1`, sales);
  told = await toMarketing();
  assert.equal(told.length, 3);
  assert.match(told[2].body, /sent 1 photo\./);
});

await check('opening a file: a 4-hour Dropbox link, only for a file in her list, only for those who may look', async () => {
  const r = await call('GET', `/bookings/${B1}/client-media/file?name=${encodeURIComponent('Amina K 5 Dec 26 · first-look.mp4')}`, mkt);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.url, `https://dl.dropboxusercontent.com/tmp/${encodeURIComponent('Amina K 5 Dec 26 · first-look.mp4')}`);
  assert.deepEqual([r.body.name, r.body.kind, r.body.path], ['Amina K 5 Dec 26 · first-look.mp4', 'video', undefined]);
  assert.equal((await call('GET', `/bookings/${B1}/client-media/file?name=nope.jpg`, mkt)).status, 404);
  assert.equal((await call('GET', `/bookings/${B1}/client-media/file?name=${encodeURIComponent('../../secret.jpg')}`, mkt)).status, 404, 'never a made-up path');
  assert.equal((await call('GET', `/bookings/${B1}/client-media/file`, mkt)).status, 404);
  assert.equal((await call('GET', `/bookings/${B2}/client-media/file?name=Amina K 5 Dec 26 · IMG_002.jpg`, mkt)).status, 404, 'another booking\'s file');
  assert.equal((await call('GET', `/bookings/${B1}/client-media/file?name=Amina K 5 Dec 26 · IMG_002.jpg`, nihala)).status, 403);
  dbx.files.delete(`${FOLDER1}/Amina K 5 Dec 26 · IMG_002.jpg`);
  const gone = await call('GET', `/bookings/${B1}/client-media/file?name=Amina K 5 Dec 26 · IMG_002.jpg`, mkt);
  assert.equal(gone.status, 502);
  assert.match(gone.body.message, /moved/);
});

console.log('Without anybody looking');
await check('the notifications sweep reads the folders of links sent lately and tells Marketing', async () => {
  putFile(PAGE2, 'DSC_9.JPG');
  putFile(PAGE2, 'DSC_10.heic');
  _resetClientMediaSweep();
  await ClientMedia.updateMany({}, { $set: { checkedAt: new Date(Date.now() - 3600_000) } });
  const read = await sweepClientMedia();
  assert.ok(read >= 2, `read ${read}`);
  const told = (await toMarketing()).filter((x) => String(x.bookingId) === String(B2));
  assert.equal(told.length, 1);
  assert.equal(told[0].body, 'Fathima Z (#BK-2) sent 2 photos. Nobody has asked her about posting yet.');
  assert.equal(await sweepClientMedia(), 0, 'not again within 10 minutes');
  const g = await call('GET', `/bookings/${B2}/client-media`, mkt);
  assert.deepEqual(g.body.files.map((f) => [f.name, f.showable]), [['Fathima Z 6 Dec 26 · DSC_10.heic', false], ['Fathima Z 6 Dec 26 · DSC_9.JPG', true]], 'HEIC is downloaded, not shown');
});

await check('Client photos list: the brides who sent files, newest first, with counts and "OK to post"', async () => {
  const r = await call('GET', '/bookings/client-media', mkt);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.total, 2);
  assert.deepEqual(r.body.items.map((i) => [i.bookingNumber, i.client, i.day, i.consent]).sort(), [['BK-1', 'Amina K', '2026-12-05', 'yes'], ['BK-2', 'Fathima Z', '2026-12-06', 'unknown']]);
  const bk1 = r.body.items.find((i) => i.bookingNumber === 'BK-1');
  assert.deepEqual(bk1.counts, { photos: 2, videos: 1, other: 0 });
  assert.deepEqual(r.body.items.map((i) => i.bookingNumber), ['BK-2', 'BK-1'], 'BK-2 had the newest file');
  assert.equal(JSON.stringify(r.body).includes('/Team N Works'), false);
});

console.log('When Dropbox fails');
await check('the upload page cannot be made → 502 in plain words, nothing half-made; works again later', async () => {
  dbx.fail.add('file_requests/create');
  const r = await call('POST', `/bookings/${B3}/client-media`, sales, {});
  assert.equal(r.status, 502);
  assert.match(r.body.message, /Dropbox could not make the upload page/);
  dbx.fail.delete('file_requests/create');
  const ok = await call('POST', `/bookings/${B3}/client-media`, sales, {});
  assert.equal(ok.status, 200);
  assert.match(ok.body.url, /dropbox\.com\/request\//);
});

await check('the folder cannot be read → what was read before, with why', async () => {
  dbx.fail.add('files/list_folder');
  const r = await call('GET', `/bookings/${B1}/client-media?fresh=1`, mkt);
  dbx.fail.delete('files/list_folder');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.files.length, 3);
  assert.match(r.body.problem, /Dropbox could not list the folder/);
});

console.log('With the completion message');
await check('a booking saved as completed carries the upload link (with the review link); the same link as the button\'s', async () => {
  const r = await call('PUT', `/bookings/${B4}`, admin, { status: 'completed' });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  assert.match(r.body.clientMediaUrl, /^https:\/\/www\.dropbox\.com\/request\/fr\d+$/);
  const b = await call('POST', `/bookings/${B4}/client-media`, sales, {});
  assert.equal(b.body.url, r.body.clientMediaUrl);
  const notDone = await call('PUT', `/bookings/${B3}`, admin, { status: 'confirmed' });
  assert.equal(notDone.status, 200);
  assert.equal(notDone.body.clientMediaUrl, '', 'only on completion');
});

await check('completion never fails for Dropbox: off → saved, no link; refusing → saved, no link', async () => {
  const B5 = await raw({ bookingNumber: 'BK-5', customerName: 'Noor', selectedDates: ['2026-12-11'], assignedStaff: [] });
  dropboxOff();
  const off = await call('PUT', `/bookings/${B5}`, admin, { status: 'completed' });
  assert.deepEqual([off.status, off.body.clientMediaUrl], [200, '']);
  dropboxOn();
  dbx.fail.add('files/create_folder_v2');
  const B6 = await raw({ bookingNumber: 'BK-6', customerName: 'Hiba', selectedDates: ['2026-12-12'], assignedStaff: [] });
  const broken = await call('PUT', `/bookings/${B6}`, admin, { status: 'completed' });
  dbx.fail.delete('files/create_folder_v2');
  assert.deepEqual([broken.status, broken.body.clientMediaUrl], [200, '']);
  assert.equal((await Booking.findById(B6).lean()).status, 'completed');
});

console.log('On her review page (the day-after WhatsApp opens it)');
const page = async (token) => {
  const res = await fetch(`${base}/reviews/form/${token}`);
  return { status: res.status, html: await res.text() };
};
await check('after she submits — and when she opens it again — "Share your photos & videos" goes to her upload link', async () => {
  await Review.create({ token: 'rev-b1', booking: B1, bookingNumber: 'BK-1', brideName: 'Amina K', status: 'pending' });
  const form = await page('rev-b1');
  assert.equal(form.status, 200);
  assert.ok(form.html.includes('https://www.dropbox.com/request/fr1'), 'carried for the thank-you screen after submitting');
  const sent = await fetch(`${base}/reviews/submit/rev-b1`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ overall: 5 }) });
  assert.equal(sent.status, 200);
  const again = await page('rev-b1');
  assert.match(again.html, /Share your photos &amp; videos/);
  assert.match(again.html, /href="https:\/\/www\.dropbox\.com\/request\/fr1"/);
});

await check('no link on the page when Dropbox is off; a link made then if the booking had none; a slow Dropbox never holds her page', async () => {
  dropboxOff();
  await Review.create({ token: 'rev-off', booking: B1, bookingNumber: 'BK-1', status: 'submitted' });
  assert.doesNotMatch((await page('rev-off')).html, /Share your photos/);
  dropboxOn();
  const B7 = await raw({ bookingNumber: 'BK-7', customerName: 'Lina', selectedDates: ['2026-12-13'], assignedStaff: [] });
  await Review.create({ token: 'rev-b7', booking: B7, bookingNumber: 'BK-7', status: 'submitted' });
  const made = await page('rev-b7');
  assert.match(made.html, /Share your photos/);
  assert.equal((await ClientMedia.findOne({ bookingId: B7 }).lean()).url.startsWith('https://www.dropbox.com/request/'), true);
  const B8 = await raw({ bookingNumber: 'BK-8', customerName: 'Zara', selectedDates: ['2026-12-14'], assignedStaff: [] });
  await Review.create({ token: 'rev-b8', booking: B8, bookingNumber: 'BK-8', status: 'submitted' });
  dbx.slow = 6000;
  const t0 = Date.now();
  const slow = await page('rev-b8');
  dbx.slow = 0;
  assert.ok(Date.now() - t0 < 5500, `waited ${Date.now() - t0} ms`);
  assert.equal(slow.status, 200);
  assert.doesNotMatch(slow.html, /Share your photos/);
  assert.equal((await page('nope')).status, 404);
});

await check('another bride of the same name, lead artist and day: her photos go in a folder of her own, with her booking number', async () => {
  const twin = await raw({ bookingNumber: 'BK-21', customerName: 'amina k', selectedDates: ['2026-12-05'], assignedStaff: [staff(nihala)] });
  const r = await call('POST', `/bookings/${twin}/client-media`, sales, {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await ClientMedia.findOne({ bookingId: twin }).lean()).folderPath, '/Team N Works/Nihala P T/December 2026/amina k 5 Dec 26 (2)/Client uploads');
  assert.equal((await ClientMedia.findOne({ bookingId: B1 }).lean()).folderPath, FOLDER1);
});

noCloudinary();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) console.log('FAILED:', failures.join(' | '));
server.close();
dropbox.close();
await mongoose.disconnect();
process.exit(failures.length ? 1 : 0);
