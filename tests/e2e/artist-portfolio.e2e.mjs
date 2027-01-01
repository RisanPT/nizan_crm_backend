// End-to-end check of the ARTISTS' PORTFOLIO — against a THROWAWAY local MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run
// against anything else and drops its database first), a stand-in Dropbox on localhost and a stand-in picture copier (Cloudinary is
// never loaded):
//
//   mkdir -p /tmp/lead-e2e && mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/lead-e2e --fork --logpath /tmp/lead-e2e/log
//   node tests/e2e/artist-portfolio.e2e.mjs
//
// The client reviews locked; posts credited to the artists (the work, the caption, Marketing's pick — never the driver, never over
// Marketing's own credit); her works and posts; colleagues' work without the client; photos from the phone into the work's Dropbox;
// the raw files of her works only; peer / head reviews — never of her own work (a peer review never reaches the reviewed artist); the
// hand-in reminders.
import assert from 'node:assert/strict';
import http from 'node:http';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { verifyMediaToken } from '../../utils/mediaProxy.js';

process.env.JWT_SECRET = 'e2e-secret';
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'META_APP_SECRET', 'META_ACCESS_TOKEN', 'META_SYSTEM_TOKEN', 'META_IG_ACCOUNTS', 'META_PAGE_IDS', 'DROPBOX_ACCESS_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN', 'DROPBOX_API_URL', 'DROPBOX_CONTENT_URL', 'DROPBOX_TOKEN_URL', 'DROPBOX_ROOT', 'PORTFOLIO_REMINDERS']) {
  process.env[k] = '';
}
await mongoose.connect('mongodb://127.0.0.1:27099/artist_portfolio_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const M = (n) => mongoose.model(n);
const [User, Employee, Booking, Review, Asset, Content, Footage, Notification, WorkReview, IgSync] = ['User', 'Employee', 'Booking', 'Review', 'MarketingAsset', 'ContentItem', 'WorkFootage', 'Notification', 'ArtistWorkReview', 'MetaIgSync'].map(M);
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
await import(new URL('utils/asyncErrors.js', root));
const { _setThumbCopier } = await import(new URL('services/portfolioThumbs.js', root));
const { _setFrameGrabber, _setThumbUploader, _resetVideoThumbs } = await import(new URL('services/videoThumbs.js', root));
const { _resetDirectLinks } = await import(new URL('services/mediaDirect.js', root));
const { addIgMedia } = await import(new URL('services/metaIgSync.js', root));
const { runPortfolioReminders } = await import(new URL('services/portfolioReminders.js', root));
const { addDays, todayIst } = await import(new URL('utils/istDate.js', root));
const { viewerStillIn, _forgetViewerChecks } = await import(new URL('controllers/marketingMediaController.js', root));
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
assert.equal(process.env.CLOUDINARY_API_SECRET, '', 'SAFETY: config/cloudinary.js must not have been loaded');

// the picture copier: what Cloudinary would be asked
const copies = [];
_setThumbCopier(async (src, name) => {
  copies.push({ src, name });
  return `https://res.cloudinary.com/test/${name}.jpg`;
});
// a video's picture: what ffmpeg would be pointed at, and the frame it would give (never Dropbox itself, never Cloudinary)
const frames = [];
let frameFails = false;
_setFrameGrabber(async (sources) => {
  frames.push(sources);
  if (frameFails) throw new Error('Dropbox refused the file');
  return Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
});
_setThumbUploader(async (jpg, name) => `https://res.cloudinary.com/test/${name}.jpg`);

// ── a stand-in Dropbox ──────────────────────────────────────────────────────
const dbx = { folders: new Set(), files: new Map(), uploads: 0, ownLinks: false, folderFiles: new Map() };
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
    if (path === 'files/upload') {
      const arg = JSON.parse(req.headers['dropbox-api-arg']);
      const bytes = Buffer.concat(chunks);
      dbx.files.set(arg.path, { size: bytes.length, at: new Date().toISOString() });
      dbx.folders.add(dirOf(arg.path)); // as Dropbox does: a file makes its folder
      dbx.uploads += 1;
      return send(200, { name: arg.path.split('/').pop(), path_display: arg.path, size: bytes.length });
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
      // a file of the company's own Dropbox gets a file link; a folder a folder link
      const name = body.path.split('/').pop();
      if (dbx.folderFiles.size && /\.[a-z0-9]+$/i.test(name)) return send(200, { url: `https://www.dropbox.com/scl/fi/own${encodeURIComponent(body.path).length}/${encodeURIComponent(name)}?rlkey=own&dl=0` });
      return send(200, { url: `https://www.dropbox.com/sh/shared${encodeURIComponent(body.path).length}` });
    }
    // a file inside a shared folder: Dropbox says which file it is (its place, when it is in the company's Dropbox)
    if (path === 'sharing/get_shared_link_metadata' && dbx.folderFiles.size) {
      const key = body.path ? `${body.url}#${body.path}` : body.url;
      const f = dbx.folderFiles.get(key);
      return f ? send(200, { '.tag': 'file', name: f.name, ...(f.path ? { path_lower: f.path.toLowerCase() } : {}) }) : send(409, { error_summary: 'shared_link_not_found/..' });
    }
    if (path === 'files/get_temporary_link') return send(200, { link: `https://dl.dropboxusercontent.com/temp${encodeURI(body.path)}` });
    // whose file a share link is: the company's own (in its Dropbox) — only while a check switches it on
    if (path === 'sharing/get_shared_link_metadata' && dbx.ownLinks) {
      const file = decodeURIComponent(new URL(body.url).pathname.split('/').pop());
      return send(200, { '.tag': 'file', name: file, path_lower: `/team n works/${file.toLowerCase()}` });
    }
    return send(404, { error_summary: `unknown ${path}` });
  });
});
dropbox.listen(0, '127.0.0.1');
await new Promise((r) => dropbox.once('listening', r));
const DROPBOX_URL = `http://127.0.0.1:${dropbox.address().port}`;
const dropboxOn = () => Object.assign(process.env, { DROPBOX_ACCESS_TOKEN: 'test-token', DROPBOX_API_URL: DROPBOX_URL, DROPBOX_CONTENT_URL: DROPBOX_URL });

// ── the app ─────────────────────────────────────────────────────────────────
const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/reviews', await imp('routes/reviewRoutes.js'));
app.use('/api/content', await imp('routes/contentRoutes.js'));
app.use('/api/marketing/socials', await imp('routes/marketingSocialsRoutes.js'));
app.use('/api/artist-portfolio', await imp('routes/artistPortfolioRoutes.js'));
app.use('/api/marketing/media', await imp('routes/marketingMediaRoutes.js'));
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api`;
const call = async (method, path, who, body) => {
  const isForm = body instanceof FormData;
  const res = await fetch(`${base}${path}`, { method, headers: { ...(isForm ? {} : { 'content-type': 'application/json' }), ...(who ? { authorization: `Bearer ${who.token}` } : {}) }, body: body === undefined ? undefined : isForm ? body : JSON.stringify(body) });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text };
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
const anu = await login('Anu', 'artist', { artistRole: 'assistant' });
const ravi = await login('Ravi', 'driver', { artistRole: 'driver' });
const fida = await login('Fida', 'artist');
const head = await login('Hasna Head', 'artist_head');
const crm = await login('Cara CRM', 'crm');
const mkt = await login('Meera', 'marketing_admin');
const sales = await login('Sam', 'sales');

const today = todayIst();
const yesterday = addDays(today, -1);
const staff = (who, roleType, role = 'Team member') => ({ employeeId: who.emp._id, artistName: who.emp.name, roleType, role });
const raw = async (doc) => (await Booking.collection.insertOne({ status: 'confirmed', bookingItems: [], ...doc })).insertedId;
const B1 = await raw({ bookingNumber: 'BK-1', customerName: 'Amina K', service: 'Bridal Makeup', district: 'Kozhikode', selectedDates: [yesterday], assignedStaff: [staff(nihala, 'artist', 'Lead Artist'), staff(ravi, 'driver')], bookingItems: [{ service: 'Reception Look', selectedDates: [yesterday], assignedStaff: [staff(anu, 'assistant')] }] });
const B2 = await raw({ bookingNumber: 'BK-2', customerName: 'Fathima Z', service: 'Party Makeup', district: 'Malappuram', selectedDates: [addDays(today, -5)], assignedStaff: [staff(fida, 'artist', 'Lead Artist')] });
const B3 = await raw({ bookingNumber: 'BK-3', customerName: 'Future Bride', service: 'Bridal Makeup', selectedDates: [addDays(today, 3)], assignedStaff: [staff(nihala, 'artist')] });
const B4 = await raw({ bookingNumber: 'BK-4', customerName: 'Cancelled Bride', service: 'Bridal Makeup', status: 'cancelled', selectedDates: [yesterday], assignedStaff: [staff(nihala, 'artist')] });
const B5 = await raw({ bookingNumber: 'BK-5', customerName: 'Rasha', service: 'Engagement', selectedDates: [addDays(today, -2)], assignedStaff: [staff(anu, 'assistant')] });
await Review.collection.insertOne({ booking: B1, bookingNumber: 'BK-1', status: 'submitted', brideName: 'Amina K', overall: 5, brideScore: 5, teamMemberScore: 4, complaint: true, testimonial: 'Loved my look', token: 'tok-secret', customerPhone: '9999900000', flagHistory: [{ field: 'complaint' }], managerComments: 'called', teamMembers: [{ employeeId: nihala.emp._id, name: 'Nihala P T' }, { employeeId: anu.emp._id, name: 'Anu' }], artistIds: [nihala.emp._id, anu.emp._id], primaryArtistId: nihala.emp._id, submittedAt: new Date(), weddingDate: new Date(`${yesterday}T06:00:00Z`), createdAt: new Date() });
const R2 = (await Review.collection.insertOne({ booking: B2, status: 'pending', brideName: 'Fathima Z', token: 'tok-2', customerPhone: '8888', createdAt: new Date() })).insertedId;
const asset = async (o) => (await Asset.collection.insertOne({ title: 'x', url: 'https://www.dropbox.com/s/a/x.mp4', stage: 'approved', isFinal: false, brand: 'main', kind: 'film', media: 'video', tags: [], createdAt: new Date(), ...o })).insertedId;
const A1 = await asset({ title: 'Amina reel', bookingId: B1 });
const A2 = await asset({ title: 'Loose reel' });
const A3 = await asset({ title: 'Fathima reel', bookingId: B2 });
const publish = async (who, o) => {
  const r = await call('POST', '/content', who, { title: 'Post', platform: 'instagram', contentType: 'reel', status: 'published', scheduledDate: new Date(Date.now() - 864e5).toISOString(), ...o });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const post = (id) => Content.findById(id).lean();
const ids = (arr) => (arr ?? []).map(String).sort();

console.log('Phase 0 — the clients\' reviews are locked');
await check('an artist cannot read the client reviews (list, one, figures); the client-facing staff can, without the form\'s secret', async () => {
  assert.equal((await call('GET', '/reviews', nihala)).status, 403);
  assert.equal((await call('GET', `/reviews/${R2}`, nihala)).status, 403);
  assert.equal((await call('GET', '/reviews/analytics', nihala)).status, 403);
  assert.equal((await call('GET', '/reviews', sales)).status, 200);
  const list = await call('GET', '/reviews', crm);
  assert.equal(list.status, 200);
  assert.equal(list.body.length, 2);
  for (const r of list.body) assert.equal(r.token, undefined, 'never the token');
  assert.equal(list.body.find((r) => r.status === 'submitted').flagHistory, undefined);
  assert.equal(list.body.find((r) => r.status === 'submitted').customerPhone, '9999900000', 'CRM still calls the client');
  assert.match(list.body.find((r) => r.status === 'pending').reviewUrl, /tok-2/, 'the link to send stays');
  assert.equal((await call('GET', `/reviews/${R2}`, crm)).body.token, undefined);
  assert.equal((await call('GET', '/reviews/analytics', head)).status, 200, 'the Artist Head reads the figures');
});
await check('an artist reads her OWN figures only; nobody but the staff sends the review link', async () => {
  assert.equal((await call('GET', `/reviews/artist/${nihala.id}`, nihala)).status, 200);
  assert.equal((await call('GET', `/reviews/artist/${fida.id}`, nihala)).status, 403);
  assert.equal((await call('GET', `/reviews/artist/${fida.id}`, head)).status, 200);
  assert.equal((await call('POST', `/reviews/for-booking/${B1}`, nihala, {})).status, 403, 'the link lets anyone answer for the client');
  assert.equal((await call('POST', `/reviews/for-booking/${B1}`, ravi, {})).status, 403);
  assert.equal((await call('POST', `/reviews/for-booking/${B1}`, crm, {})).status, 200);
});

console.log('\nPhase 1 — whose work a post is');
let P1, P2, P3, P4;
await check('a post on a WORK: credited to its artists (booking and package), never the driver; tagged from the work', async () => {
  P1 = await publish(mkt, { title: 'Amina reel', assetId: String(A1), caption: 'Glow ✨' });
  const p = await post(P1._id);
  assert.equal(p.creditSource, 'work');
  assert.equal(String(p.bookingId), String(B1));
  assert.deepEqual(ids(p.artistIds), ids([nihala.id, anu.id]));
  assert.ok(!ids(p.artistIds).includes(ravi.id), 'not the driver');
  assert.deepEqual(p.workTags, ['bridal', 'reception', 'kozhikode', yesterday.slice(0, 7), 'main']);
  assert.deepEqual(ids(P1.artistIds), ids([nihala.id, anu.id]), 'the saved post comes back already credited');
});
await check('a post TAGGING an artist: credited when she adds her handle (any way she types it); one handle per person', async () => {
  P2 = await publish(mkt, { title: 'Studio glam', caption: 'Studio day 💄 Makeup: @Nihala.Makeover · venue @grand_hotel' });
  assert.equal((await post(P2._id)).creditSource, '', 'nobody has that handle yet');
  const r = await call('PUT', '/artist-portfolio/me/instagram', nihala, { instagram: 'https://www.instagram.com/Nihala.Makeover/' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.instagram, 'nihala.makeover');
  const p = await post(P2._id);
  assert.deepEqual([p.creditSource, ids(p.artistIds)], ['caption', [nihala.id]]);
  assert.equal((await call('PUT', '/artist-portfolio/me/instagram', fida, { instagram: '@nihala.makeover' })).status, 409);
  assert.equal((await call('PUT', '/artist-portfolio/me/instagram', fida, { instagram: 'not a handle!' })).status, 400);
  assert.equal((await call('PUT', '/artist-portfolio/me/instagram', fida, { instagram: '@fida.artistry' })).status, 200);
});
await check('Marketing\'s own credit wins and is NEVER changed by the automatic credit — until "Back to automatic"', async () => {
  const r = await call('PUT', `/content/${P2._id}`, mkt, { artistIds: [fida.id] });
  assert.equal(r.status, 200, r.text);
  let p = await post(P2._id);
  assert.deepEqual([p.creditSource, ids(p.artistIds)], ['manual', [fida.id]]);
  // the caption's artist changes her handle back and forth: the post is credited again — but not this one
  await call('PUT', '/artist-portfolio/me/instagram', nihala, { instagram: 'nihala.pt' });
  await call('PUT', '/artist-portfolio/me/instagram', nihala, { instagram: 'nihala.makeover' });
  await call('PUT', `/content/${P2._id}`, mkt, { caption: 'Studio day 💄 Makeup: @nihala.makeover!' });
  p = await post(P2._id);
  assert.deepEqual([p.creditSource, ids(p.artistIds)], ['manual', [fida.id]], 'Marketing\'s pick stays');
  const c = await call('GET', `/content/${P2._id}/credit`, mkt);
  assert.deepEqual([c.body.creditSource, c.body.artists.map((a) => a.name)], ['manual', ['Fida']]);
  await call('PUT', `/content/${P2._id}`, mkt, { credit: 'auto' });
  p = await post(P2._id);
  assert.deepEqual([p.creditSource, ids(p.artistIds)], ['caption', [nihala.id]]);
  assert.equal((await call('PUT', `/content/${P2._id}`, mkt, { artistIds: ['nope'] })).status, 400);
  assert.equal((await call('GET', `/content/${P2._id}/credit`, nihala)).status, 403, 'an artist does not read Marketing\'s editor');
});
await check('Marketing picks a WORK: its artists are credited', async () => {
  P3 = await publish(mkt, { title: 'Fathima party', assetId: String(A2) });
  assert.equal((await post(P3._id)).creditSource, '');
  await call('PUT', `/content/${P3._id}`, mkt, { bookingId: String(B2) });
  const p = await post(P3._id);
  assert.deepEqual([p.creditSource, String(p.bookingId), ids(p.artistIds)], ['manual', String(B2), [fida.id]]);
});
await check('a gallery asset moved to another work: the posts made from it follow, credited to that work\'s artists', async () => {
  P4 = await publish(mkt, { title: 'Moved reel', assetId: String(A3) });
  assert.deepEqual(ids((await post(P4._id)).artistIds), [fida.id]);
  const r = await call('PUT', `/marketing/socials/assets/${A3}`, mkt, { bookingId: String(B1) });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(ids((await post(P4._id)).artistIds), ids([nihala.id, anu.id]));
});
await check('an Instagram post Marketing adds from the sync\'s list is credited by its caption, and its picture kept ONCE', async () => {
  await IgSync.updateOne({ key: 'ig' }, { $set: { unmatched: [{ mediaId: '1790001', brand: 'main', contentType: 'reel', caption: 'Bride day by @fida.artistry', permalink: 'https://www.instagram.com/reel/XYZ/', thumbUrl: 'https://scontent.cdninstagram.com/v/pic.jpg', mediaType: 'video', at: new Date(Date.now() - 2 * 864e5), metrics: { likes: 40, reach: 900 } }] } }, { upsert: true });
  assert.equal(await addIgMedia({ mediaIds: ['1790001'], actor: mkt.user }), 1);
  const p = await Content.findOne({ igMediaId: '1790001' }).lean();
  assert.deepEqual([p.creditSource, ids(p.artistIds), p.mediaType, p.igPictureUrl], ['caption', [fida.id], 'video', 'https://scontent.cdninstagram.com/v/pic.jpg']);
  assert.equal(p.portfolioThumbUrl, 'https://res.cloudinary.com/test/ig_1790001.jpg');
  assert.deepEqual(copies.map((c) => c.src), ['https://scontent.cdninstagram.com/v/pic.jpg'], 'copied once — nothing else had a picture');
  await call('PUT', `/content/${p._id}`, mkt, { notes: 'x' });
  assert.equal(copies.length, 1, 'not copied again');
});

console.log('\nPhase 3 — her portfolio');
await check('her works: the ones she worked (not the future one, not the cancelled one, not a colleague\'s), with posts, raw state and the client\'s review without the team\'s notes', async () => {
  const r = await call('GET', `/artist-portfolio/me?month=${yesterday.slice(0, 7)}`, nihala);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.works.map((w) => w.bookingId), yesterday.slice(0, 7) === addDays(today, 3).slice(0, 7) ? [String(B1)] : [String(B1)]);
  const w = r.body.works[0];
  assert.deepEqual([w.client, w.place, w.days.map((d) => d.day), w.days[0].state], ['Amina K', 'Kozhikode', [yesterday], 'waiting']);
  assert.equal(w.days[0].photosDue, true);
  assert.deepEqual(w.posts.map((p) => p.id).sort(), [P1.id ?? String(P1._id), String(P4._id)].sort());
  assert.equal(w.clientReview.testimonial, 'Loved my look');
  assert.equal(w.clientReview.complaint, undefined, 'never the internal complaint flag');
  assert.deepEqual(w.team.map((m) => m.name), ['Nihala P T', 'Anu'], 'her team — the driver left out');
  assert.equal(r.body.instagram, 'nihala.makeover');
  assert.deepEqual([r.body.totals.posts, r.body.totals.clientReviews], [3, 1]);
});
await check('only artists have a portfolio: a driver, a salesperson are refused; the Artist Head reviews, she has no "me"', async () => {
  for (const who of [ravi, sales, head, crm]) assert.equal((await call('GET', '/artist-portfolio/me', who)).status, 403, who.user.role);
  assert.equal((await call('GET', '/artist-portfolio/me?month=nov', nihala)).status, 400);
});
await check('a colleague\'s work is not "hers": its card and raw files are refused', async () => {
  assert.equal((await call('GET', `/artist-portfolio/works/${B2}`, nihala)).status, 403);
  assert.equal((await call('GET', `/artist-portfolio/works/${B2}/raw`, nihala)).status, 403);
  assert.equal((await call('GET', `/artist-portfolio/works/${B4}`, nihala)).status, 403, 'a cancelled work is no portfolio work');
  assert.equal((await call('GET', `/artist-portfolio/works/${B1}`, ravi)).status, 403, 'nor the driver\'s');
});
await check('all her posts, also the ones on no booking', async () => {
  const r = await call('GET', '/artist-portfolio/posts', nihala);
  assert.deepEqual(r.body.posts.map((p) => p.id).sort(), [String(P1._id), String(P2._id), String(P4._id)].sort());
});
await check('Other Artists: colleagues\' published work — NEVER the client, the caption, the title or the booking', async () => {
  const r = await call('GET', '/artist-portfolio/others', nihala);
  assert.equal(r.status, 200, r.text);
  const ig = await Content.findOne({ igMediaId: '1790001' }).lean();
  assert.deepEqual(r.body.posts.map((p) => p.id).sort(), [String(P3._id), String(ig._id)].sort(), 'not her own (P1, P2, P4)');
  for (const leak of ['Fathima', 'Amina', 'Bride day', 'Fathima party', 'BK-2', String(B2), 'caption', 'bookingId', 'title']) assert.equal(r.text.includes(leak), false, `leaks ${leak}`);
  const p3 = r.body.posts.find((p) => p.id === String(P3._id));
  assert.deepEqual(p3.artists.map((a) => a.name), ['Fida']);
  // her profile photo goes with her posts (the Reels / video player's avatar showed initials only)
  assert.deepEqual(p3.photos, {}, 'no photo yet: none');
  const photo = 'https://api.test/api/artist-portfolio/photos/' + 'a'.repeat(32);
  await Employee.updateOne({ _id: fida.id }, { $set: { profileImage: photo } });
  const withPhoto = (await call('GET', '/artist-portfolio/others', nihala)).body.posts.find((p) => p.id === String(P3._id));
  assert.deepEqual(withPhoto.photos, { [fida.id]: photo });
  await Employee.updateOne({ _id: fida.id }, { $set: { profileImage: '' } });
  assert.deepEqual((await call('GET', '/artist-portfolio/others?artist=' + fida.id, nihala)).body.total, 2);
  assert.deepEqual((await call('GET', '/artist-portfolio/others?look=party', nihala)).body.posts.map((p) => p.id), [String(P3._id)]);
  assert.equal((await call('GET', '/artist-portfolio/others', head)).body.total, 5, 'the head sees everyone\'s');
  assert.equal((await call('GET', '/artist-portfolio/others', sales)).status, 403);
});
await check('the filters offer the looks, districts and months that have posts — and filter by district and month', async () => {
  const r = await call('GET', '/artist-portfolio/filters', nihala);
  assert.equal(r.status, 200, r.text);
  assert.ok(r.body.looks.some((l) => l.value === 'party'), JSON.stringify(r.body));
  assert.ok(r.body.districts.some((d) => d.value === 'malappuram'));
  assert.equal(r.body.districts.some((d) => /^\d{4}-\d{2}$/.test(d.value) || d.value === 'main'), false, 'no month or brand as a district');
  assert.ok(r.body.months.length >= 1);
  assert.deepEqual((await call('GET', '/artist-portfolio/others?district=Malappuram', nihala)).body.posts.map((p) => p.id), [String(P3._id)]);
  assert.equal((await call('GET', `/artist-portfolio/others?month=${r.body.months[0].value}`, nihala)).body.total >= 1, true);
  assert.equal((await call('GET', '/artist-portfolio/filters', sales)).status, 403);
});
await check('the artists list: name, photo, handle, skills and posts — nothing else', async () => {
  const r = await call('GET', '/artist-portfolio/artists', nihala);
  const f = r.body.artists.find((a) => a.id === fida.id);
  assert.deepEqual(Object.keys(f).sort(), ['artistRole', 'id', 'instagram', 'name', 'photo', 'posts', 'skills']);
  assert.equal(f.posts, 2);
  assert.equal(r.body.artists.some((a) => a.id === ravi.id), false, 'no drivers');
});

console.log('\nPhase 2 — raw files and photos from the phone');
const jpg = () => new Blob([Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)])], { type: 'image/jpeg' });
const form = (files, day = yesterday) => {
  const f = new FormData();
  f.append('day', day);
  for (const [name, blob] of files) f.append('photos', blob, name);
  return f;
};
await check('Dropbox not connected: the upload says so; the raw files are the links handed in', async () => {
  const r = await call('POST', `/artist-portfolio/works/${B1}/photos`, nihala, form([['a.jpg', jpg()]]));
  assert.equal(r.status, 409);
  assert.match(r.body.message, /not connected/);
  const raw = await call('GET', `/artist-portfolio/works/${B1}/raw?day=${yesterday}`, nihala);
  assert.deepEqual([raw.status, raw.body.dropbox, raw.body.files], [200, false, []]);
});
const { monthFolderName: mon, dayFolderName: dmy } = await import(new URL('../../utils/workFootage.js', import.meta.url));
await check('photos from her phone land in the work\'s own Dropbox folder; the footage is handed in and Marketing told once', async () => {
  dropboxOn();
  const r = await call('POST', `/artist-portfolio/works/${B1}/photos`, nihala, form([['IMG_1.jpg', jpg()], ['IMG_2.jpg', jpg()]]));
  assert.equal(r.status, 201, r.text);
  const paths = [...dbx.files.keys()];
  assert.equal(paths.length, 2);
  // Artist → Month → Bride (2026-12-28): HER folder of the bride
  for (const p of paths) assert.match(p, new RegExp(`^/Team N Works/Nihala P T/${mon(yesterday)}/Amina K ${dmy(yesterday)}/Raw/Amina K ${dmy(yesterday)} · Nihala [12]\\.jpg$`));
  const rec = await Footage.findOne({ bookingId: B1, day: yesterday }).lean();
  assert.deepEqual([rec.files.length, rec.links.map((l) => l.source), rec.status], [2, ['dropbox'], 'new']);
  assert.equal(await Notification.countDocuments({ type: 'footage_uploaded' }), 1);
  // the second artist's photo goes in HER OWN folder of the bride; the day sees both folders, each shared once
  assert.equal((await call('POST', `/artist-portfolio/works/${B1}/photos`, anu, form([['IMG_3.jpg', jpg()]]))).status, 201);
  assert.ok([...dbx.files.keys()].some((p) => p.startsWith(`/Team N Works/Anu/${mon(yesterday)}/Amina K ${dmy(yesterday)}/Raw/Amina K ${dmy(yesterday)} · Anu 1.`)), [...dbx.files.keys()].join('\n'));
  assert.equal(await Notification.countDocuments({ type: 'footage_uploaded' }), 1, 'told once');
  const both = await Footage.findOne({ bookingId: B1, day: yesterday }).lean();
  assert.equal(both.files.length, 3);
  assert.deepEqual(both.files.map((f) => f.artist).sort(), ['Anu', 'Nihala P T', 'Nihala P T']);
  assert.deepEqual(both.folders.map((f) => f.artist).sort(), ['Anu', 'Nihala P T']);
  assert.deepEqual(both.links.filter((l) => l.source === 'dropbox').map((l) => l.label).sort(), ['Dropbox folder · Anu', 'Dropbox folder · Nihala P T']);
});
await check('a file that is not a photo (whatever its name says) is refused — and nothing is uploaded', async () => {
  const before = dbx.uploads;
  const fake = new Blob([Buffer.from('<html><script>alert(1)</script> padding padding')], { type: 'image/jpeg' });
  const r = await call('POST', `/artist-portfolio/works/${B1}/photos`, nihala, form([['ok.jpg', jpg()], ['evil.jpg', fake]]));
  assert.equal(r.status, 415);
  assert.match(r.body.message, /evil\.jpg/);
  assert.equal(dbx.uploads, before);
  const video = new Blob([Buffer.from([0, 0, 0, 0x18, ...Buffer.from('ftypisom'), ...Buffer.alloc(40)])], { type: 'video/mp4' });
  assert.equal((await call('POST', `/artist-portfolio/works/${B1}/photos`, nihala, form([['clip.mp4', video]]))).status, 415, 'a video goes through "Upload videos"');
});
await check('the limits: 10 at a time, 40 a work day, 10 MB each', async () => {
  const eleven = Array.from({ length: 11 }, (_, i) => [`p${i}.jpg`, jpg()]);
  assert.equal((await call('POST', `/artist-portfolio/works/${B1}/photos`, nihala, form(eleven))).status, 400);
  const big = new Blob([Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(10 * 1024 * 1024 + 10)])], { type: 'image/jpeg' });
  assert.equal((await call('POST', `/artist-portfolio/works/${B1}/photos`, nihala, form([['big.jpg', big]]))).status, 413);
  // the day's limit counts the photos in every artist's folder of it (here 36 in Anu's + the 3 already in)
  const folder = `/Team N Works/Anu/${mon(yesterday)}/Amina K ${dmy(yesterday)}/Raw`;
  for (let i = 0; i < 36; i += 1) dbx.files.set(`${folder}/Amina K ${dmy(yesterday)} · Anu ${100 + i}.jpg`, { size: 1, at: new Date().toISOString() });
  const r = await call('POST', `/artist-portfolio/works/${B1}/photos`, nihala, form([['a.jpg', jpg()], ['b.jpg', jpg()]]));
  assert.equal(r.status, 400);
  assert.match(r.body.message, /up to 40 photos/);
  for (let i = 0; i < 36; i += 1) dbx.files.delete(`${folder}/Amina K ${dmy(yesterday)} · Anu ${100 + i}.jpg`);
});
await check('photos only from her own work, once its day has come — and never from a driver', async () => {
  assert.equal((await call('POST', `/artist-portfolio/works/${B1}/photos`, fida, form([['a.jpg', jpg()]]))).status, 403);
  assert.equal((await call('POST', `/artist-portfolio/works/${B1}/photos`, ravi, form([['a.jpg', jpg()]]))).status, 403);
  assert.equal((await call('POST', `/artist-portfolio/works/${B3}/photos`, nihala, form([['a.jpg', jpg()]], addDays(today, 3)))).status, 400, 'the future work');
});
await check('her raw files: each with a short-lived link, made only for the files of HER work\'s folder', async () => {
  const r = await call('GET', `/artist-portfolio/works/${B1}/raw?day=${yesterday}`, anu);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.files.length, 3);
  for (const f of r.body.files) {
    assert.equal(f.kind, 'photo');
    assert.match(f.url, /^https:\/\/dl\.dropboxusercontent\.com\/temp\/Team%20N%20Works\//);
    assert.ok(decodeURI(f.url).includes(`/Amina K ${dmy(yesterday)}/`), 'her work\'s folders only');
  }
  assert.equal((await call('GET', `/artist-portfolio/works/${B1}/raw?day=${addDays(today, -9)}`, anu)).status, 400, 'a day that is not hers');
  assert.equal((await call('GET', `/artist-portfolio/works/${B1}/raw`, fida)).status, 403);
});

console.log('\nPhase 4 — reviews');
await check('an artist does NOT review her own work: there is no self-review, and a peer review of her own post is refused', async () => {
  assert.equal((await call('PUT', `/artist-portfolio/works/${B1}/reviews/self`, nihala, { ratings: { overall: 5 } })).status, 404);
  assert.equal((await call('PUT', `/artist-portfolio/others/${P1._id}/reviews/${nihala.id}`, nihala, { ratings: { overall: 5 } })).status, 403);
  assert.equal(await WorkReview.countDocuments(), 0);
});
await check('peer: a colleague\'s post she is not on — and the colleague NEVER sees it (only the head does)', async () => {
  const r = await call('PUT', `/artist-portfolio/others/${P3._id}/reviews/${fida.id}`, nihala, { ratings: { overall: 3 }, improve: 'Blend the contour' });
  assert.equal(r.status, 200, r.text);
  assert.equal((await call('PUT', `/artist-portfolio/others/${P1._id}/reviews/${anu.id}`, nihala, { ratings: { overall: 5 } })).status, 403, 'she is on that post');
  assert.equal((await call('PUT', `/artist-portfolio/others/${P3._id}/reviews/${anu.id}`, nihala, { ratings: { overall: 5 } })).status, 404, 'Anu is not credited on it');
  const others = await call('GET', '/artist-portfolio/others', nihala);
  assert.deepEqual(others.body.posts.find((p) => p.id === String(P3._id)).myReviews, [{ artistId: fida.id, overall: 3 }], 'she sees what she wrote');
  const hers = await call('GET', '/artist-portfolio/reviews', fida);
  assert.equal(hers.status, 200);
  assert.equal(hers.text.includes('Blend the contour'), false, 'Fida never sees it');
  assert.equal(JSON.stringify(await call('GET', '/artist-portfolio/others', fida)).includes('Blend the contour'), false);
  const h = await call('GET', `/artist-portfolio/head/artist/${fida.id}`, head);
  assert.deepEqual(h.body.peer.map((p) => [p.byName, p.improve]), [['Nihala P T', 'Blend the contour']]);
  // Fida is made Creative Director too: a reviewer now, still an artist — her own page never shows what colleagues wrote of her
  await User.updateOne({ _id: fida.user._id }, { $set: { creativeDirector: true } });
  try {
    const own = await call('GET', `/artist-portfolio/head/artist/${fida.id}`, fida);
    assert.equal(own.status, 200, own.text);
    assert.deepEqual(own.body.peer, [], 'not her colleagues\' reviews of her');
    assert.equal(own.text.includes('Blend the contour'), false);
    assert.equal((await call('GET', `/artist-portfolio/head/artist/${anu.id}`, fida)).status, 200, 'other artists\' pages open as before');
    const q = await call('GET', '/artist-portfolio/head/queue', fida);
    assert.equal(q.status, 200, q.text);
    assert.equal(q.body.items.some((i) => i.artists.some((a) => a.id === fida.id)), false, 'her own works are not hers to review');
  } finally {
    await User.updateOne({ _id: fida.user._id }, { $set: { creativeDirector: false } });
  }
});
await check('head: the Artist Head reviews each artist on a work; the artist is told once and sees it', async () => {
  assert.equal((await call('PUT', `/artist-portfolio/head/works/${B1}/reviews/${nihala.id}`, nihala, { ratings: { overall: 5 } })).status, 403, 'not an artist');
  assert.equal((await call('PUT', `/artist-portfolio/head/works/${B1}/reviews/${ravi.id}`, head, { ratings: { overall: 5 } })).status, 404, 'not the driver');
  const r = await call('PUT', `/artist-portfolio/head/works/${B1}/reviews/${nihala.id}`, head, { ratings: { overall: 4, lips: 3 }, wentWell: 'Great skin prep' });
  assert.equal(r.status, 200, r.text);
  await call('PUT', `/artist-portfolio/head/works/${B1}/reviews/${nihala.id}`, head, { ratings: { overall: 5, lips: 4 }, wentWell: 'Great skin prep' });
  assert.equal(await Notification.countDocuments({ type: 'artist_work_reviewed', recipient: nihala.user._id }), 1, 'told once');
  const mine = await call('GET', '/artist-portfolio/reviews', nihala);
  assert.deepEqual([mine.body.client.length, mine.body.head.length, mine.body.self], [1, 1, undefined]);
  assert.equal(mine.body.client[0].review.complaint, undefined);
  assert.equal(mine.body.head[0].work.client, 'Amina K');
  assert.deepEqual([mine.body.averages.head.overall, mine.body.averages.head.lips, mine.body.averages.client], [5, 4, 5]);
  assert.equal(mine.text.includes('peer'), false, 'no peer reviews in her tab');
});
await check('the head\'s queue: works still waiting for the head\'s review, oldest first, with who owes the raw files', async () => {
  const q = await call('GET', '/artist-portfolio/head/queue', head);
  assert.equal(q.status, 200, q.text);
  const byId = new Map(q.body.items.map((i) => [i.bookingId, i]));
  assert.deepEqual(byId.get(String(B1)).artists.map((a) => [a.name, !!a.headReview]), [['Nihala P T', true], ['Anu', false]]);
  assert.equal(byId.get(String(B1)).artists[0].selfReview, undefined, 'no self-reviews');
  assert.deepEqual(byId.get(String(B5)).rawOwed, [addDays(today, -2)]);
  assert.equal(byId.has(String(B3)), false, 'not a future work');
  assert.equal(byId.has(String(B4)), false, 'not a cancelled one');
  assert.deepEqual(q.body.items.map((i) => i.days[0]), [...q.body.items.map((i) => i.days[0])].sort(), 'oldest first');
  await call('PUT', `/artist-portfolio/head/works/${B1}/reviews/${anu.id}`, head, { ratings: { overall: 4 } });
  assert.equal((await call('GET', '/artist-portfolio/head/queue', head)).body.items.some((i) => i.bookingId === String(B1)), false, 'all reviewed: off the queue');
  assert.equal((await call('GET', '/artist-portfolio/head/queue', nihala)).status, 403);
});

await check('Marketing\'s Artist Quality shows the team\'s own reviews next to the clients\' (head, peers)', async () => {
  const { qualityReport } = await import(new URL('services/workQuality.js', root));
  const q = await qualityReport(addDays(today, -30), today);
  const nih = q.artists.find((a) => String(a.id) === nihala.id);
  assert.deepEqual([nih.teamReviews.head.avg, nih.teamReviews.peer.count, nih.teamReviews.self], [5, 0, undefined]);
  const fid = q.artists.find((a) => String(a.id) === fida.id);
  assert.equal(fid, undefined, 'Fida has no client review in the period — not in the client-review view');
});

console.log('\nPhase 5 — hand-in reminders');
await check('a work day owing its photos and videos: its artists are told once, the Artist Head gets one digest — never twice', async () => {
  const r = await runPortfolioReminders(new Date());
  assert.deepEqual([r.workDays, r.told, r.digest], [1, 1, true], JSON.stringify(r));
  const toAnu = await Notification.find({ type: 'artist_content_due', recipient: anu.user._id }).lean();
  assert.equal(toAnu.length, 1);
  assert.match(toAnu[0].body, /Rasha/);
  assert.equal(toAnu[0].link, '/portfolio');
  assert.equal(await Notification.countDocuments({ type: 'artist_content_due', recipient: head.user._id }), 1);
  assert.equal(await Notification.countDocuments({ type: 'artist_content_due', recipient: nihala.user._id }), 0, 'her work is handed in');
  const again = await runPortfolioReminders(new Date());
  assert.deepEqual([again.told, again.digest], [0, false]);
  assert.equal(await Notification.countDocuments({ type: 'artist_content_due' }), 2);
});

console.log('\nPhase 6 — the Artist Gallery: Meta (credit an Instagram post) and Dropbox links (the Creative Director / admin)');
const cd = await login('Cee Director', 'artist', { extra: { creativeDirector: true } });
const boss = await login('Ada Admin', 'admin');
const BX = await raw({ bookingNumber: 'BK-X', customerName: 'Nobody Yet', service: 'Bridal Makeup', selectedDates: [yesterday], assignedStaff: [] });
const PHOTO = 'https://www.dropbox.com/scl/fi/p1/Amina%20bridal.jpg?rlkey=k1&dl=0';
const VIDEO = 'https://www.dropbox.com/scl/fi/v1/amina-reel.mp4?rlkey=k2&dl=0';
const Item = M('PortfolioItem');
let photoId, videoId;
await check('Dropbox: admin pastes photo and video links of a work → its artists\' gallery (never the driver); folders and other files refused in words', async () => {
  const r = await call('POST', '/artist-portfolio/manage/dropbox', boss, { bookingId: String(B1), links: `${PHOTO}\n${VIDEO}\nhttps://www.dropbox.com/scl/fo/f1/folder?rlkey=x\nhttps://www.dropbox.com/s/z/brief.pdf` });
  assert.equal(r.status, 201, r.text);
  assert.deepEqual(r.body.added.map((a) => [a.fileName, a.mediaType]), [['Amina bridal.jpg', 'image'], ['amina-reel.mp4', 'video']]);
  assert.deepEqual(ids(r.body.added[0].artistIds), ids([nihala.id, anu.id]), 'the work\'s artists — not Ravi the driver');
  assert.deepEqual(r.body.skipped.map((x) => /folder/.test(x.reason) || /not a photo or a video/.test(x.reason)), [true, true]);
  [photoId, videoId] = r.body.added.map((a) => a.id);
  const doc = await Item.findById(photoId).lean();
  assert.ok(doc.workTags.includes('bridal') && doc.workTags.includes('kozhikode'), doc.workTags.join(','));
  assert.equal(doc.link, 'https://www.dropbox.com/scl/fi/p1/Amina%20bridal.jpg?rlkey=k1', 'kept as pasted (rlkey), dl off');
  assert.ok(doc.fileUrl.endsWith('raw=1'));
  // the photo's picture kept in Cloudinary once (the video has none to copy)
  for (let i = 0; i < 20 && !(await Item.findById(photoId).lean()).portfolioThumbUrl; i += 1) await new Promise((ok) => setTimeout(ok, 50));
  assert.equal((await Item.findById(photoId).lean()).portfolioThumbUrl, `https://res.cloudinary.com/test/ig_dbx_${photoId}.jpg`);
  // the video's own picture: a frame grabbed in the background, read from Dropbox's https address only
  await _resetVideoThumbs();
  assert.equal((await Item.findById(videoId).lean()).portfolioThumbUrl, `https://res.cloudinary.com/test/dbx_${videoId}.jpg`);
  assert.equal(frames.length, 1, 'one frame, for the video only');
  assert.ok(frames[0].length && frames[0].every((u) => u.startsWith('https://') && /dropbox/.test(new URL(u).hostname)), frames[0].join(' '));
  assert.ok(frames[0].at(-1).endsWith('raw=1'), 'the shared link last');
  const again = await call('POST', '/artist-portfolio/manage/dropbox', cd, { bookingId: String(B1), links: [PHOTO] });
  assert.equal(again.status, 200, again.text);
  assert.deepEqual([again.body.added.length, again.body.skipped[0]?.reason], [0, 'Already in this work\'s gallery.'], 'the Creative Director may add; the same file once');
});
await check('one photo / video inside a shared folder is taken: Dropbox gives the company\'s own file its own link; someone else\'s keeps its link in the folder; a whole folder is refused', async () => {
  dropboxOn();
  const OWN = 'https://www.dropbox.com/scl/fo/fold1/ACjw1/Amina%20mehndi.jpg?rlkey=r1&st=x&dl=0';
  const FOREIGN = 'https://www.dropbox.com/scl/fo/fold2/AFxm2/haldi.mp4?rlkey=r2&dl=0';
  const PREVIEW = 'https://www.dropbox.com/scl/fo/fold1/h?rlkey=r1&preview=Amina+reception.jpg&dl=0';
  const LOST = 'https://www.dropbox.com/scl/fo/fold3/h?rlkey=r3&preview=gone.jpg';
  dbx.folderFiles.set('https://www.dropbox.com/scl/fo/fold1/ACjw1/Amina%20mehndi.jpg?rlkey=r1&st=x', { name: 'Amina mehndi.jpg', path: '/Team N Works/Works/Amina mehndi.jpg' });
  dbx.folderFiles.set('https://www.dropbox.com/scl/fo/fold2/AFxm2/haldi.mp4?rlkey=r2', { name: 'haldi.mp4' }); // not in the company's Dropbox
  dbx.folderFiles.set('https://www.dropbox.com/scl/fo/fold1/h?rlkey=r1#/Amina reception.jpg', { name: 'Amina reception.jpg', path: '/Team N Works/Works/Amina reception.jpg' });
  try {
    const r = await call('POST', '/artist-portfolio/manage/dropbox', boss, { bookingId: String(B1), links: [OWN, FOREIGN, PREVIEW, LOST, 'https://www.dropbox.com/scl/fo/fold1/h?rlkey=r1'] });
    assert.equal(r.status, 201, r.text);
    const by = new Map(r.body.added.map((a) => [a.fileName, a]));
    assert.deepEqual([...by.keys()].sort(), ['Amina mehndi.jpg', 'Amina reception.jpg', 'haldi.mp4']);
    const own = await Item.findById(by.get('Amina mehndi.jpg').id).lean();
    assert.match(own.link, /^https:\/\/www\.dropbox\.com\/scl\/fi\/own\d+\/amina%20mehndi\.jpg\?rlkey=own$/i, 'its own file link');
    assert.ok(own.fileUrl.endsWith('raw=1'));
    assert.match((await Item.findById(by.get('Amina reception.jpg').id).lean()).link, /\/scl\/fi\/own\d+\/amina%20reception\.jpg/i);
    const foreign = await Item.findById(by.get('haldi.mp4').id).lean();
    assert.equal(foreign.link, 'https://www.dropbox.com/scl/fo/fold2/AFxm2/haldi.mp4?rlkey=r2', 'kept in its folder');
    assert.equal(foreign.fileUrl, 'https://www.dropbox.com/scl/fo/fold2/AFxm2/haldi.mp4?rlkey=r2&dl=1');
    assert.deepEqual(r.body.skipped.map((x) => x.link), [LOST, 'https://www.dropbox.com/scl/fo/fold1/h?rlkey=r1']);
    assert.match(r.body.skipped[0].reason, /inside a shared folder/);
    assert.match(r.body.skipped[1].reason, /whole Dropbox folder/);
    assert.ok(!JSON.stringify(r.body).includes('folderFile'));
  } finally {
    dbx.folderFiles.clear();
    await Item.deleteMany({ fileName: { $in: ['Amina mehndi.jpg', 'Amina reception.jpg', 'haldi.mp4', 'amina mehndi.jpg', 'amina reception.jpg'] } });
  }
});
await check('a video whose picture could not be made gets it when next opened (not again within the hour); every tile then shows it', async () => {
  await Item.updateOne({ _id: videoId }, { $set: { portfolioThumbUrl: '' } });
  frameFails = true;
  const n = frames.length;
  assert.equal((await call('GET', `/artist-portfolio/items/${videoId}/media`, boss)).status, 200);
  await new Promise((ok) => setTimeout(ok, 30));
  assert.equal(frames.length, n + 1, 'opened without a picture → tried');
  assert.equal((await Item.findById(videoId).lean()).portfolioThumbUrl, '', 'it failed: nothing saved, nothing broken');
  assert.equal((await call('GET', `/artist-portfolio/items/${videoId}/media`, boss)).status, 200);
  await new Promise((ok) => setTimeout(ok, 30));
  assert.equal(frames.length, n + 1, 'not tried again within the hour');
  await _resetVideoThumbs(); // the hour is up
  frameFails = false;
  const m = await call('GET', `/artist-portfolio/items/${videoId}/media`, boss);
  assert.equal(m.status, 200);
  await _resetVideoThumbs();
  const pic = `https://res.cloudinary.com/test/dbx_${videoId}.jpg`;
  assert.equal((await Item.findById(videoId).lean()).portfolioThumbUrl, pic);
  const g = await call('GET', '/artist-portfolio/others?scope=gallery&source=dropbox', boss);
  assert.equal(g.body.posts.find((p) => p.id === String(videoId))?.picture, pic, 'the gallery tile shows the video\'s own picture');
});
await check('Dropbox: only the Creative Director and admin add — not Marketing, the Artist Head, an artist, sales; a cancelled work or one with nobody on it is refused', async () => {
  for (const who of [mkt, nihala, head, sales]) assert.equal((await call('POST', '/artist-portfolio/manage/dropbox', who, { bookingId: String(B1), links: [VIDEO] })).status, 403, who.user.name);
  assert.equal((await call('POST', '/artist-portfolio/manage/dropbox', boss, { bookingId: String(B4), links: [VIDEO] })).status, 409);
  assert.equal((await call('POST', '/artist-portfolio/manage/dropbox', cd, { bookingId: String(BX), links: [VIDEO] })).status, 409);
  assert.equal((await call('POST', '/artist-portfolio/manage/dropbox', boss, { bookingId: 'nope', links: [VIDEO] })).status, 400);
  assert.equal((await call('POST', '/artist-portfolio/manage/dropbox', boss, { bookingId: String(B1), links: '' })).status, 400);
});
await check('the Dropbox works show next to the Instagram posts: her posts, her work card, Other Artists (no client), the source filter, the counts', async () => {
  const mine = await call('GET', '/artist-portfolio/posts', nihala);
  assert.deepEqual(mine.body.posts.filter((p) => p.source === 'dropbox').map((p) => p.fileName).sort(), ['Amina bridal.jpg', 'amina-reel.mp4']);
  const work = await call('GET', `/artist-portfolio/works/${B1}`, nihala);
  assert.equal(work.body.posts.filter((p) => p.source === 'dropbox').length, 2);
  const others = await call('GET', '/artist-portfolio/others?source=dropbox', fida);
  assert.equal(others.status, 200, others.text);
  assert.deepEqual(others.body.posts.map((p) => p.source), ['dropbox', 'dropbox']);
  assert.ok(!others.text.includes('Amina K') && !others.text.includes('BK-1'), 'never the client');
  const ig = await call('GET', '/artist-portfolio/others?source=instagram', fida);
  assert.ok(ig.body.posts.every((p) => p.source === 'instagram'));
  const all = await call('GET', '/artist-portfolio/others', fida);
  assert.equal(all.body.total, ig.body.total + 2);
  assert.equal((await call('GET', '/artist-portfolio/others?source=tiktok', fida)).status, 400);
  const artists = await call('GET', '/artist-portfolio/artists', mkt);
  assert.equal(artists.status, 200, 'Marketing opens the gallery too');
  assert.ok(artists.body.artists.find((a) => a.id === anu.id).posts >= 2);
});
await check('a Dropbox work opens inside the app (a signed stream address) for anyone who may see the gallery — the Dropbox link only for Marketing, the CD, admin', async () => {
  const m = await call('GET', `/artist-portfolio/items/${videoId}/media`, fida);
  assert.equal(m.status, 200, m.text);
  assert.match(m.body.stream, /^\/marketing\/media\/stream\/.+/);
  assert.equal(m.body.link, '', 'an artist sees it only inside the app');
  assert.ok(!m.text.includes('scl/fi/v1'), 'the Dropbox link nowhere in the answer');
  for (const who of [mkt, cd, boss]) {
    const r = await call('GET', `/artist-portfolio/items/${videoId}/media`, who);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.link, 'https://www.dropbox.com/scl/fi/v1/amina-reel.mp4?rlkey=k2', who.user.role);
  }
  assert.equal((await call('GET', `/artist-portfolio/items/${videoId}/media`, sales)).status, 403);
});
await check('Reels on a phone: the app gets an iPhone .MOV straight from Dropbox (the relay stays as its fallback); a browser, even on a phone, gets the relay', async () => {
  const copy = { ...(await Item.findById(videoId).lean()) };
  delete copy._id;
  delete copy.__v;
  const MOV = 'https://www.dropbox.com/scl/fi/v2/IMG_0355.MOV?rlkey=k3';
  const mov = await Item.create({ ...copy, fileName: 'IMG_0355.MOV', link: MOV, fileUrl: `${MOV}&raw=1`, portfolioThumbUrl: 'https://res.cloudinary.com/test/mov.jpg' });
  const media = async (id, query = '', ua = '') => {
    const res = await fetch(`${base}/artist-portfolio/items/${id}/media${query}`, { headers: { authorization: `Bearer ${fida.token}`, ...(ua ? { 'user-agent': ua } : {}) } });
    assert.equal(res.status, 200);
    return res.json();
  };
  dbx.ownLinks = true;
  _resetDirectLinks();
  try {
    const browser = await media(mov.id, '', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1');
    assert.equal(browser.direct, null, 'a browser plays a .mov through the relay');
    assert.match(browser.stream, /^\/marketing\/media\/stream\/.+/);
    const phone = await media(mov.id, '?player=app');
    assert.equal(phone.direct?.url, 'https://dl.dropboxusercontent.com/temp/team%20n%20works/img_0355.mov');
    assert.match(phone.stream, /^\/marketing\/media\/stream\/.+/, 'the relay stays, as the fallback');
    assert.equal(phone.link, '', 'still no Dropbox share link for an artist');
    assert.equal((await media(mov.id, '', 'Dart/3.9 (dart:io)')).direct?.url, phone.direct.url, 'an app installed before it said ?player=app');
    assert.match((await media(videoId)).direct?.url ?? '', /amina-reel\.mp4$/, 'an .mp4 plays straight from Dropbox in a browser, as before');
  } finally {
    dbx.ownLinks = false;
    _resetDirectLinks();
    await Item.deleteOne({ _id: mov._id });
  }
});
await check('protected: the artists and the Artist Head get no Dropbox link anywhere (her posts, her work, Other Artists, Reels, the gallery); Instagram\'s stay', async () => {
  const dropboxLinks = (posts) => posts.filter((p) => p.source === 'dropbox').map((p) => p.permalink);
  const answers = [
    (await call('GET', '/artist-portfolio/posts', nihala)).body.posts,
    (await call('GET', `/artist-portfolio/works/${B1}`, nihala)).body.posts,
    (await call('GET', '/artist-portfolio/others?source=dropbox', fida)).body.posts,
    (await call('GET', '/artist-portfolio/reels', fida)).body.posts,
    (await call('GET', '/artist-portfolio/others?scope=gallery&source=dropbox', head)).body.posts,
  ];
  for (const [i, posts] of answers.entries()) {
    assert.ok(dropboxLinks(posts).length >= 1, `answer ${i} has Dropbox works`);
    assert.deepEqual([...new Set(dropboxLinks(posts))], [''], `answer ${i}`);
  }
  // Instagram's links are public: an artist gets the same ones as Marketing
  const igLinks = async (who) => Object.fromEntries((await call('GET', '/artist-portfolio/others?scope=gallery&source=instagram', who)).body.posts.map((p) => [p.id, p.permalink]));
  const [forHead, forMkt] = [await igLinks(head), await igLinks(mkt)];
  assert.ok(Object.keys(forHead).length >= 1);
  assert.deepEqual(forHead, Object.fromEntries(Object.keys(forHead).map((id) => [id, forMkt[id]])), 'Instagram\'s links kept');
  for (const who of [cd, mkt]) {
    const g = (await call('GET', '/artist-portfolio/others?scope=gallery&source=dropbox', who)).body.posts;
    assert.ok(g.length && dropboxLinks(g).every((l) => l.startsWith('https://www.dropbox.com/')), who.user.role);
  }
});
await check('a play address is bound to her login for 2 hours: it stops when the login is switched off or has ended', async () => {
  const m = await call('GET', `/artist-portfolio/items/${videoId}/media`, fida);
  const token = m.body.stream.split('/').pop();
  // the address is sealed: no Dropbox link in it for her to copy; the server reads whose it is and when it ends
  assert.ok(!Buffer.from(token.split('.')[0], 'base64url').toString('latin1').includes('dropbox'), 'the link is not readable');
  const body = verifyMediaToken(token, { secret: process.env.MEDIA_STREAM_SECRET || process.env.JWT_SECRET });
  assert.equal(body.viewer, String(fida.user._id));
  assert.ok(Math.abs(body.expiresAt - Date.now() - 2 * 3600 * 1000) < 60 * 1000, 'two hours');
  _forgetViewerChecks();
  assert.equal(await viewerStillIn(String(fida.user._id)), true);
  try {
    await User.updateOne({ _id: fida.user._id }, { $set: { active: false } });
    assert.equal(await viewerStillIn(String(fida.user._id)), true, 'asked at most once a minute');
    _forgetViewerChecks();
    const s = await call('GET', `/marketing/media/stream/${token}`, null);
    assert.deepEqual([s.status, s.body.code], [403, 'expired']);
    await User.updateOne({ _id: fida.user._id }, { $set: { active: true, accessExpiresAt: new Date(Date.now() - 1000) } });
    _forgetViewerChecks();
    assert.equal(await viewerStillIn(String(fida.user._id)), false, 'a login past its end date');
    assert.equal(await viewerStillIn(String(new mongoose.Types.ObjectId())), false, 'nobody');
  } finally {
    await User.updateOne({ _id: fida.user._id }, { $set: { active: true }, $unset: { accessExpiresAt: 1 } });
    _forgetViewerChecks();
  }
});
await check('Meta: the Creative Director / admin list the Instagram posts (only those, with their credit) and credit one to a work — its artists get it', async () => {
  assert.equal((await call('GET', '/artist-portfolio/manage/instagram', mkt)).status, 403, 'Marketing does not credit in the gallery');
  const list = await call('GET', '/artist-portfolio/manage/instagram', boss);
  assert.equal(list.status, 200, list.text);
  const reel = list.body.posts.find((p) => p.permalink === 'https://www.instagram.com/reel/XYZ/');
  assert.ok(reel, 'the synced post');
  assert.ok(list.body.posts.every((p) => p.permalink.startsWith('https://www.instagram.com/')), 'only Instagram posts the sync brought in');
  assert.deepEqual(reel.artists.map((a) => a.name), ['Fida']);
  const cr = await call('POST', `/artist-portfolio/manage/instagram/${reel.id}/credit`, cd, { bookingId: String(B5) });
  assert.equal(cr.status, 200, cr.text);
  const p = await Content.findById(reel.id).lean();
  assert.deepEqual([p.creditSource, ids(p.artistIds), String(p.bookingId)], ['manual', [anu.id], String(B5)]);
  assert.ok(p.workTags.includes('engagement'));
  const anuPosts = await call('GET', '/artist-portfolio/posts', anu);
  assert.ok(anuPosts.body.posts.some((x) => x.id === reel.id && x.source === 'instagram'));
  assert.equal((await call('GET', '/artist-portfolio/manage/instagram?uncredited=1', boss)).body.posts.some((x) => x.id === reel.id), false);
  assert.equal((await call('POST', `/artist-portfolio/manage/instagram/${reel.id}/credit`, mkt, { bookingId: String(B5) })).status, 403);
  assert.equal((await call('GET', '/artist-portfolio/manage/instagram', nihala)).status, 403);
  const plain = await publish(mkt, { title: 'Typed by hand' });
  assert.equal((await call('POST', `/artist-portfolio/manage/instagram/${plain._id}/credit`, boss, { bookingId: String(B5) })).status, 404, 'not a synced Instagram post');
});
await check('a Dropbox work taken out of the gallery: gone from her posts and Other Artists; only the CD / admin may (not Marketing)', async () => {
  assert.equal((await call('DELETE', `/artist-portfolio/manage/items/${photoId}`, nihala)).status, 403);
  assert.equal((await call('DELETE', `/artist-portfolio/manage/items/${photoId}`, mkt)).status, 403);
  const r = await call('DELETE', `/artist-portfolio/manage/items/${photoId}`, cd);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.status, 'removed');
  assert.equal((await call('DELETE', `/artist-portfolio/manage/items/${photoId}`, boss)).status, 404);
  const mine = await call('GET', '/artist-portfolio/posts', nihala);
  assert.deepEqual(mine.body.posts.filter((p) => p.source === 'dropbox').map((p) => p.fileName), ['amina-reel.mp4']);
  assert.equal((await call('GET', `/artist-portfolio/items/${photoId}/media`, fida)).status, 404);
  assert.equal((await Item.findById(photoId).lean()).removedByName, 'Cee Director');
});

console.log('\nPhase 7 — the work finder (bride / phone / booking, artist, dates) and a bride with two events and two videos');
// Ayana: the engagement 6 days ago (Nihala + Anu, Ravi drives) and the wedding 4 days ago (Fida + Anu) — one booking, two works
const d1 = addDays(today, -6);
const d2 = addDays(today, -4);
const BW = await raw({
  bookingNumber: 'BK-W',
  customerName: 'Ayana Riyas',
  phone: '+91 98470 12345',
  service: 'Wedding Package',
  district: 'Thrissur',
  selectedDates: [d1, d2],
  bookingItems: [
    { service: 'Engagement', selectedDates: [d1], assignedStaff: [staff(nihala, 'lead', 'Lead Artist'), staff(anu, 'assistant'), staff(ravi, 'driver')] },
    { service: 'Wedding', selectedDates: [d2], assignedStaff: [staff(fida, 'lead', 'Lead Artist'), staff(anu, 'assistant')] },
  ],
});
const BOLD = await raw({ bookingNumber: 'BK-OLD', customerName: 'Old Bride', service: 'Bridal Makeup', selectedDates: [addDays(today, -90)], assignedStaff: [staff(fida, 'lead')] });
const works = async (who, qs = '') => call('GET', `/artist-portfolio/manage/works${qs}`, who);
const rowsOf = (r) => r.body.works.map((w) => `${w.bookingNumber}@${w.day}`);
await check('the finder: one row per work day (Ayana twice), the newest first, the last 45 days up to today; never a cancelled or future work', async () => {
  const r = await works(boss);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.body.from, r.body.to], [addDays(today, -44), today]);
  assert.deepEqual(rowsOf(r), [`BK-1@${yesterday}`, `BK-X@${yesterday}`, `BK-5@${addDays(today, -2)}`, `BK-W@${d2}`, `BK-2@${addDays(today, -5)}`, `BK-W@${d1}`]);
  assert.deepEqual(r.body.works.find((w) => w.bookingNumber === 'BK-X').artists, [], 'shown, with nobody on it (the app greys it out)');
  const wed = r.body.works.find((w) => w.day === d2 && w.bookingNumber === 'BK-W');
  assert.deepEqual([wed.client, wed.dayIndex, wed.dayCount, wed.otherDays, wed.packages, wed.district], ['Ayana Riyas', 2, 2, [d1], ['Wedding'], 'Thrissur']);
  assert.deepEqual(wed.artists.map((a) => [a.name, a.role]), [['Fida', 'Lead Artist'], ['Anu', 'Assistant']]);
  const eng = r.body.works.find((w) => w.day === d1);
  assert.deepEqual(eng.artists.map((a) => a.name), ['Nihala P T', 'Anu'], 'that day\'s artists — never the driver');
  const amina = r.body.works.find((w) => w.bookingNumber === 'BK-1');
  assert.deepEqual([amina.gallery.videos, amina.gallery.photos, amina.gallery.files.map((f) => f.fileName)], [1, 0, ['amina-reel.mp4']], 'what is in the gallery already (the photo was taken out)');
  assert.equal(r.body.works.find((w) => w.bookingNumber === 'BK-5').gallery.instagram, 1);
});
await check('the finder search: the bride\'s name, her phone (any spacing) or the booking number — any date', async () => {
  assert.deepEqual(rowsOf(await works(cd, '?q=ayana')), [`BK-W@${d2}`, `BK-W@${d1}`]);
  assert.deepEqual(rowsOf(await works(cd, `?q=${encodeURIComponent('98470 12345')}`)), [`BK-W@${d2}`, `BK-W@${d1}`]);
  assert.deepEqual(rowsOf(await works(cd, '?q=BK-1')), [`BK-1@${yesterday}`]);
  assert.deepEqual(rowsOf(await works(cd, '?q=old%20bride')), [`BK-OLD@${addDays(today, -90)}`], 'older than 45 days: found by name');
});
await check('the finder filters: an artist (only the days she was on), dates, "nothing in the gallery yet"; only the CD / admin', async () => {
  assert.deepEqual(rowsOf(await works(boss, `?artist=${nihala.id}`)), [`BK-1@${yesterday}`, `BK-W@${d1}`], 'Nihala: the engagement, not the wedding; not the future BK-3 nor the cancelled BK-4');
  assert.deepEqual(rowsOf(await works(boss, `?artist=${fida.id}&from=${d1}&to=${d2}`)), [`BK-W@${d2}`, `BK-2@${addDays(today, -5)}`], 'Fida: the wedding (not the engagement) and her own BK-2');
  assert.deepEqual(rowsOf(await works(boss, `?from=${d2}&to=${d1}`)), [`BK-W@${d2}`, `BK-2@${addDays(today, -5)}`, `BK-W@${d1}`], 'from / to the wrong way round');
  assert.deepEqual(rowsOf(await works(boss, '?empty=1')), [`BK-X@${yesterday}`, `BK-W@${d2}`, `BK-W@${d1}`], 'BK-1 has a video; BK-5 and BK-2 an Instagram post');
  assert.deepEqual(rowsOf(await works(boss, `?to=${addDays(today, 5)}&from=${today}`)), [`BK-3@${addDays(today, 3)}`], 'later dates when asked');
  assert.equal((await works(boss, '?from=2026-13-40')).status, 400);
  assert.equal((await works(boss, '?artist=nope')).status, 400);
  for (const who of [mkt, head, nihala, sales]) assert.equal((await works(who)).status, 403, who.user.name);
});
const FILM = 'https://www.dropbox.com/scl/fi/w1/ayana-engagement-film.mp4?rlkey=a1&dl=0';
const REEL = 'https://www.dropbox.com/scl/fi/w2/ayana-engagement-reel.mp4?rlkey=a2&dl=0';
const WED = 'https://www.dropbox.com/scl/fi/w3/ayana-wedding.mp4?rlkey=a3&dl=0';
let filmId;
await check('two videos of one event, each with its own name, go to THAT day\'s artists only; the wedding\'s video to the wedding\'s', async () => {
  const r = await call('POST', '/artist-portfolio/manage/dropbox', cd, { bookingId: String(BW), day: d1, links: [{ link: FILM, title: 'Full film' }, { link: REEL, title: 'Reel' }] });
  assert.equal(r.status, 201, r.text);
  assert.deepEqual([r.body.day, r.body.artists], [d1, ['Nihala P T', 'Anu']]);
  assert.deepEqual(r.body.added.map((a) => [a.fileName, a.title, a.workDay]), [['ayana-engagement-film.mp4', 'Full film', d1], ['ayana-engagement-reel.mp4', 'Reel', d1]]);
  assert.deepEqual(ids(r.body.added[0].artistIds), ids([nihala.id, anu.id]), 'not Fida (the wedding), not Ravi');
  filmId = r.body.added[0].id;
  const doc = await Item.findById(filmId).lean();
  assert.equal(doc.publishedDate.toISOString(), new Date(`${d1}T12:00:00+05:30`).toISOString());
  assert.ok(doc.workTags.includes('engagement'), doc.workTags.join(','));
  const w = await call('POST', '/artist-portfolio/manage/dropbox', boss, { bookingId: String(BW), day: d2, links: `${WED}\n${FILM}`, title: 'Wedding film' });
  assert.equal(w.status, 201, w.text);
  assert.deepEqual([w.body.artists, w.body.added.map((a) => [a.fileName, a.title])], [['Fida', 'Anu'], [['ayana-wedding.mp4', 'Wedding film']]]);
  assert.deepEqual(w.body.skipped.map((x) => x.reason), [`Already added to this booking, for ${d1}.`], 'one file, one work day');
  assert.equal((await call('POST', '/artist-portfolio/manage/dropbox', boss, { bookingId: String(BW), day: addDays(today, -1), links: [WED] })).status, 400, 'not a day of the work');
  // each artist sees only her own day's works
  const fileNames = async (who) => (await call('GET', '/artist-portfolio/posts', who)).body.posts.filter((p) => p.source === 'dropbox').map((p) => p.fileName).sort();
  assert.deepEqual(await fileNames(nihala), ['amina-reel.mp4', 'ayana-engagement-film.mp4', 'ayana-engagement-reel.mp4']);
  assert.deepEqual(await fileNames(fida), ['ayana-wedding.mp4']);
  assert.deepEqual(await fileNames(anu), ['amina-reel.mp4', 'ayana-engagement-film.mp4', 'ayana-engagement-reel.mp4', 'ayana-wedding.mp4']);
  // the finder shows what each day holds now
  const after = await works(cd, '?q=ayana');
  assert.deepEqual(after.body.works.map((x) => [x.day, x.gallery.videos, x.gallery.files.map((f) => f.title)]), [[d2, 1, ['Wedding film']], [d1, 2, ['Full film', 'Reel']]]);
});
await check('Meta: an Instagram post credited to one day of the work → that day\'s artists and look', async () => {
  const igId = (await Content.collection.insertOne({ platform: 'instagram', status: 'published', igMediaId: 'ig-ayana', permalink: 'https://www.instagram.com/reel/AYANA/', title: '', caption: 'Ayana on her wedding day', mediaType: 'video', contentType: 'reel', brand: 'main', publishedDate: new Date(), artistIds: [], hashtags: [], createdAt: new Date() })).insertedId;
  const r = await call('POST', `/artist-portfolio/manage/instagram/${igId}/credit`, cd, { bookingId: String(BW), day: d2 });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.body.day, r.body.artists], [d2, ['Fida', 'Anu']]);
  const p = await Content.findById(igId).lean();
  assert.deepEqual(ids(p.artistIds), ids([fida.id, anu.id]));
  assert.ok(!p.workTags.includes('engagement'), p.workTags.join(','));
  assert.equal((await call('POST', `/artist-portfolio/manage/instagram/${igId}/credit`, cd, { bookingId: String(BW), day: 'someday' })).status, 400);
});
await check('one work\'s finished works together (the gallery\'s "More from this work"): both sources, each with its name, day and bride', async () => {
  const r = await call('GET', `/artist-portfolio/others?scope=gallery&work=${BW}`, mkt);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.posts.map((p) => [p.source, p.title, p.workDay, p.bookingId]).sort(), [
    ['dropbox', 'Full film', d1, String(BW)],
    ['dropbox', 'Reel', d1, String(BW)],
    ['dropbox', 'Wedding film', d2, String(BW)],
    ['instagram', '', '', String(BW)],
  ].sort());
  assert.deepEqual([...new Set(r.body.posts.map((p) => p.client))], ['Ayana Riyas'], 'the gallery shows whose bride it was');
  assert.ok(!r.text.includes('98470'), 'never her phone');
  assert.equal((await call('GET', '/artist-portfolio/others?scope=gallery&work=nope', mkt)).status, 404);
  // an artist's Other Artists stays as it was: never the booking or the name, and no work filter
  const art = await call('GET', `/artist-portfolio/others?scope=gallery&work=${BW}`, fida);
  assert.equal(art.status, 200, art.text);
  assert.ok(!art.text.includes('bookingId') && !art.text.includes('Full film') && !art.text.includes('Ayana') && !art.text.includes('"client"'), 'a plain artist never gets the work, the title or the bride');
  assert.ok(art.body.posts.every((p) => !p.artists.some((a) => a.id === fida.id)), 'not her own');
  // the Creative Director who is also an artist sees the whole gallery, her own works too
  const cdView = await call('GET', '/artist-portfolio/others?scope=gallery&source=dropbox', cd);
  assert.equal(cdView.body.total, 4);
  void BOLD;
});

// ── leadership (the user, 2026-12-04: "CEO needs show the portfolio") ──
const chief = await login('Chief', 'ceo', { artistRole: 'staff' });
const director = await login('Director', 'executive_director', { artistRole: 'staff' });

await check('the CEO and the Executive Director see the Artist Gallery — every work, the bride, its filters, and play its videos', async () => {
  for (const who of [chief, director]) {
    const g = await call('GET', '/artist-portfolio/others?scope=gallery&source=dropbox', who);
    assert.equal(g.status, 200, g.text);
    assert.equal(g.body.total, 4, 'the whole gallery, as the Creative Director sees it');
    assert.ok(g.text.includes('"client"'), 'the bride, as in the gallery');
    assert.equal((await call('GET', `/artist-portfolio/others?scope=gallery&work=${BW}`, who)).status, 200);
    assert.equal((await call('GET', '/artist-portfolio/others?scope=gallery&source=instagram', who)).status, 200);
    assert.equal((await call('GET', '/artist-portfolio/filters', who)).status, 200);
    assert.equal((await call('GET', '/artist-portfolio/artists', who)).status, 200);
    const m = await call('GET', `/artist-portfolio/items/${g.body.posts[0].id}/media`, who);
    assert.equal(m.status, 200, m.text);
  }
});

await check('…and change nothing: no adding, crediting, removing, reviewing, no finder, no portfolio of their own', async () => {
  const id = (await call('GET', '/artist-portfolio/others?scope=gallery&source=dropbox', chief)).body.posts[0].id;
  for (const who of [chief, director]) {
    assert.equal((await call('POST', '/artist-portfolio/manage/dropbox', who, { bookingId: BW, links: [] })).status, 403);
    assert.equal((await call('DELETE', `/artist-portfolio/manage/items/${id}`, who)).status, 403);
    assert.equal((await call('GET', '/artist-portfolio/manage/works', who)).status, 403);
    assert.equal((await call('GET', '/artist-portfolio/manage/instagram', who)).status, 403);
    assert.equal((await call('GET', '/artist-portfolio/head/queue', who)).status, 403);
    assert.equal((await call('GET', '/artist-portfolio/me', who)).status, 403);
  }
  assert.equal((await call('GET', `/artist-portfolio/items/${id}/media`)).status, 401, 'never without a login');
});

// ── Reels: the artist login's first screen (the user, 2026-12-09) ──
console.log('Reels — every artist\'s videos, the last uploaded first');
await check('Reels: Dropbox videos only, the LAST UPLOADED first (not the work\'s day), hers marked; never a photo, a rejected one, the bride or the title', async () => {
  const at = (min) => new Date(Date.now() + min * 60e3); // newer than everything added above
  const video = (min, o = {}) => ({
    status: 'published', mediaType: 'video', origin: 'link', title: 'Amina full film', fileName: 'Amina K bride.mp4',
    link: `https://www.dropbox.com/scl/fi/r${min}/v.mp4?rlkey=x`, fileUrl: `https://www.dropbox.com/scl/fi/r${min}/v.mp4?rlkey=x&raw=1`,
    bookingId: B2, artistIds: [fida.emp._id], workTags: ['party'], publishedDate: new Date(`${addDays(today, -5)}T12:00:00+05:30`),
    createdAt: at(min), updatedAt: at(min), ...o,
  });
  // 13 videos added one after another; the newest of them is Nihala's work of LONG ago (its day the oldest of all)
  const added = [];
  for (let i = 1; i <= 13; i += 1) {
    const doc = i === 13 ? video(i, { bookingId: B1, artistIds: [nihala.emp._id, anu.emp._id], workTags: ['bridal'], publishedDate: new Date('2025-01-10T12:00:00+05:30') }) : video(i);
    added.push(String((await Item.collection.insertOne(doc)).insertedId));
  }
  // newer still, and never shown: a photo, a video rejected for training, a video taken out, a video of a work under an open rejection
  await Item.collection.insertOne(video(20, { mediaType: 'image' }));
  await Item.collection.insertOne(video(21, { status: 'rejected' }));
  await Item.collection.insertOne(video(22, { status: 'removed' }));
  const BR = await raw({ bookingNumber: 'BK-R', customerName: 'Rejected Bride', service: 'Bridal Makeup', selectedDates: [addDays(today, -3)], assignedStaff: [staff(anu, 'assistant')] });
  await Item.collection.insertOne(video(23, { bookingId: BR, artistIds: [anu.emp._id] }));
  await M('PortfolioRejection').collection.insertOne({ bookingId: BR, artistId: anu.emp._id, state: 'rejected', action: 'rejected', createdAt: new Date() });

  const p1 = await call('GET', '/artist-portfolio/reels', nihala);
  assert.equal(p1.status, 200, p1.text);
  assert.equal(p1.body.posts.length, 12);
  assert.equal(p1.body.hasMore, true);
  assert.deepEqual(p1.body.posts.map((p) => p.id), added.slice(1).reverse(), 'the last uploaded first — the long-ago work added last leads');
  assert.ok(p1.body.posts.every((p) => p.source === 'dropbox' && p.mediaType === 'video'));
  assert.deepEqual(p1.body.posts.map((p) => p.mine), [true, ...Array(11).fill(false)], 'hers marked');
  assert.deepEqual(p1.body.posts[0].artists.map((a) => a.name), ['Nihala P T', 'Anu']);
  assert.ok(!p1.text.includes('Amina') && !p1.text.includes('Rejected Bride'), 'never the bride (nor the file\'s or the title\'s name)');
  for (const k of ['"client"', '"bookingId"', '"title"', '"fileName"', '"workDay"']) assert.ok(!p1.text.includes(k), k);
  const p2 = await call('GET', '/artist-portfolio/reels?page=2', nihala);
  assert.equal(p2.status, 200, p2.text);
  assert.equal(p2.body.posts[0].id, added[0], 'page 2 goes on where page 1 stopped');
  // a colleague sees the same list, with nothing marked hers
  const f = await call('GET', '/artist-portfolio/reels', fida);
  assert.deepEqual(f.body.posts.map((p) => p.mine), [false, ...Array(11).fill(true)]);
});
await check('Reels: the gallery\'s people may open it (artists, Marketing, the CEO); a driver or a salesperson may not; never without a login', async () => {
  for (const who of [anu, mkt, chief, cd]) assert.equal((await call('GET', '/artist-portfolio/reels', who)).status, 200, who.user.name);
  for (const who of [ravi, sales]) assert.equal((await call('GET', '/artist-portfolio/reels', who)).status, 403, who.user.name);
  assert.equal((await call('GET', '/artist-portfolio/reels')).status, 401);
});

console.log('\nWho did which part (Makeup / Hair / Saree draping) — each artist\'s and assistant\'s own portfolio');
const hr = await login('Hana HR', 'hr', { artistRole: 'staff' });
const partsOf = (doc) => (doc.credits ?? []).map((c) => `${String(c.employeeId)}:${c.part}`).sort();
await check('the finder offers each person\'s likely part: the lead → Makeup; an assistant with nothing said → none yet', async () => {
  const wed = (await works(cd, '?q=ayana')).body.works.find((w) => w.day === d2);
  assert.deepEqual(wed.artists.map((a) => [a.name, a.parts, a.skills]), [['Fida', ['makeup'], []], ['Anu', [], []]]);
  // the videos added before any skill was set: the lead's part guessed, the assistant's not set
  assert.deepEqual(partsOf(await Item.findById(filmId).lean()), [`${anu.id}:`, `${nihala.id}:makeup`].sort());
});
await check('skills: HR, the Artist Head and the Creative Director set them; an artist, Marketing or a salesperson may not; never a driver', async () => {
  const put = (who, id, skills) => call('PUT', `/artist-portfolio/manage/people/${id}/skills`, who, { skills });
  for (const who of [nihala, mkt, sales]) assert.equal((await put(who, anu.id, ['hair'])).status, 403, who.user.name);
  assert.equal((await put(hr, anu.id, ['nails'])).status, 400);
  assert.equal((await put(hr, ravi.id, ['hair'])).status, 404, 'a driver has no portfolio');
  assert.equal((await put(head, fida.id, ['makeup', 'Hair'])).status, 200);
  const r = await put(hr, anu.id, ['hair']);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.skills, ['hair']);
  // her credits with no part yet took her one skill (a part set by hand is never changed)
  assert.deepEqual(partsOf(await Item.findById(filmId).lean()), [`${anu.id}:hair`, `${nihala.id}:makeup`].sort());
  assert.equal((await put(cd, nihala.id, ['makeup'])).status, 200);
});
const DRAPE = 'https://www.dropbox.com/scl/fi/w9/ayana-saree.mp4?rlkey=a9&dl=0';
let drapeId;
await check('adding a video, the Creative Director says who did which part — someone not on the booking too (an active artist), never a driver', async () => {
  const add = (credits, link = DRAPE) => call('POST', '/artist-portfolio/manage/dropbox', cd, { bookingId: String(BW), day: d1, links: [{ link, title: 'Saree' }], credits });
  assert.equal((await add([{ employeeId: ravi.id, part: 'hair' }])).status, 400, 'the driver is not an artist');
  assert.equal((await add([{ employeeId: anu.id, part: 'nails' }])).status, 400);
  assert.equal((await add([])).status, 400, 'credit at least one');
  const r = await add([{ employeeId: nihala.id, part: 'makeup' }, { employeeId: anu.id, part: 'draping' }, { employeeId: fida.id, part: 'hair' }]);
  assert.equal(r.status, 201, r.text);
  drapeId = r.body.added[0].id;
  assert.deepEqual(r.body.added[0].credits.map((c) => `${c.employeeId}:${c.part}`).sort(), [`${nihala.id}:makeup`, `${anu.id}:draping`, `${fida.id}:hair`].sort());
  const doc = await Item.findById(drapeId).lean();
  assert.deepEqual(ids(doc.artistIds), ids([nihala.id, anu.id, fida.id]), 'artistIds = the people credited');
  assert.deepEqual(partsOf(doc), [`${nihala.id}:makeup`, `${anu.id}:draping`, `${fida.id}:hair`].sort());
});
await check('editing the credits later: one person on two parts; only the Creative Director / admin', async () => {
  const put = (who, credits) => call('PUT', `/artist-portfolio/manage/items/${filmId}/credits`, who, { credits });
  for (const who of [mkt, head, anu]) assert.equal((await put(who, [{ employeeId: anu.id, part: 'hair' }])).status, 403, who.user.name);
  assert.equal((await put(cd, [{ employeeId: ravi.id, part: 'hair' }])).status, 400);
  const r = await put(cd, [{ employeeId: nihala.id, part: 'makeup' }, { employeeId: anu.id, part: 'hair' }, { employeeId: anu.id, part: 'draping' }]);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.credits.map((c) => [c.name, c.part]), [['Nihala P T', 'makeup'], ['Anu', 'hair'], ['Anu', 'draping']]);
  assert.equal((await call('PUT', '/artist-portfolio/manage/items/nope/credits', cd, { credits: [] })).status, 404);
});
await check('each one\'s own portfolio says her part; the gallery names each person with her part; Reels too', async () => {
  const mine = (await call('GET', '/artist-portfolio/posts', anu)).body.posts;
  assert.deepEqual(mine.find((p) => p.id === filmId).myParts, ['hair', 'draping']);
  assert.deepEqual(mine.find((p) => p.id === drapeId).myParts, ['draping']);
  const g = await call('GET', `/artist-portfolio/others?scope=gallery&source=dropbox&work=${BW}`, cd);
  assert.deepEqual(g.body.posts.find((p) => p.id === drapeId).credits.map((c) => [c.name, c.part]), [['Nihala P T', 'makeup'], ['Anu', 'draping'], ['Fida', 'hair']]);
  const reels = await call('GET', '/artist-portfolio/reels', fida);
  const film = reels.body.posts.find((p) => p.id === filmId);
  if (film) assert.deepEqual(film.credits.map((c) => c.part), ['makeup', 'hair', 'draping']);
});
await check('the Skill filter: her hair works, anyone\'s draping works; the filters count the works per part', async () => {
  const q = (who, qs) => call('GET', `/artist-portfolio/others?scope=gallery&source=dropbox&${qs}`, who);
  const anuDraping = (await q(cd, `artist=${anu.id}&part=draping`)).body.posts.map((p) => p.id).sort();
  assert.deepEqual(anuDraping, [filmId, drapeId].sort());
  assert.deepEqual((await q(cd, `artist=${fida.id}&part=draping`)).body.posts, [], 'Fida did the hair, not the draping');
  assert.ok((await q(head, 'part=hair')).body.posts.some((p) => p.id === drapeId), 'Fida\'s hair on it');
  assert.equal((await q(cd, 'part=nails')).status, 400);
  const f = await call('GET', '/artist-portfolio/filters', head);
  const n = Object.fromEntries(f.body.skills.map((s) => [s.value, s.posts]));
  assert.ok(n.makeup >= 2 && n.hair >= 2 && n.draping >= 2, JSON.stringify(f.body.skills));
  assert.ok(f.body.months.length >= 1, 'the months are still the months');
  const a = await call('GET', '/artist-portfolio/artists', nihala);
  assert.deepEqual(a.body.artists.find((x) => x.id === anu.id).skills, ['hair']);
});
await check('an Instagram post credited to a work: who did which part, as the Creative Director says', async () => {
  const igId = (await Content.collection.insertOne({ platform: 'instagram', status: 'published', igMediaId: 'ig-ayana-2', permalink: 'https://www.instagram.com/reel/AYANA2/', title: '', caption: 'Saree reveal', mediaType: 'video', contentType: 'reel', brand: 'main', publishedDate: new Date(), artistIds: [], hashtags: [], createdAt: new Date() })).insertedId;
  const r = await call('POST', `/artist-portfolio/manage/instagram/${igId}/credit`, cd, { bookingId: String(BW), day: d2, credits: [{ employeeId: anu.id, part: 'draping' }] });
  assert.equal(r.status, 200, r.text);
  const p = await Content.findById(igId).lean();
  assert.deepEqual([ids(p.artistIds), partsOf(p), p.creditSource], [ids([anu.id]), [`${anu.id}:draping`], 'manual']);
  // no credits given: each one's likely part (Fida's skill → makeup, Anu's → hair)
  const other = (await Content.collection.insertOne({ platform: 'instagram', status: 'published', igMediaId: 'ig-ayana-3', permalink: 'https://www.instagram.com/reel/AYANA3/', title: '', caption: 'x', mediaType: 'video', contentType: 'reel', brand: 'main', publishedDate: new Date(), artistIds: [], hashtags: [], createdAt: new Date() })).insertedId;
  assert.equal((await call('POST', `/artist-portfolio/manage/instagram/${other}/credit`, cd, { bookingId: String(BW), day: d2 })).status, 200);
  assert.deepEqual(partsOf(await Content.findById(other).lean()), [`${fida.id}:makeup`, `${anu.id}:hair`].sort());
});

console.log('\nPhase 9 — the 2026-12-15 audit: no bride in a file name, a blind panel, never her own work, the right work');
await check('a colleague\'s work: no file name, name or booking for another artist (they may carry the bride\'s); its own artists and the gallery\'s managers see them', async () => {
  const others = await call('GET', '/artist-portfolio/others?source=dropbox', fida);
  assert.equal(others.status, 200, others.text);
  assert.ok(others.body.posts.length && others.body.posts.every((p) => !('fileName' in p)), 'Other Artists');
  const gallery = await call('GET', '/artist-portfolio/others?scope=gallery&source=dropbox', cd);
  assert.ok(gallery.body.posts.some((p) => p.fileName === 'amina-reel.mp4'), 'the Creative Director\'s gallery');
  const colleague = await call('GET', `/artist-portfolio/items/${videoId}/media`, fida);
  assert.equal(colleague.status, 200, colleague.text);
  assert.deepEqual([colleague.body.fileName, colleague.body.title, colleague.body.bookingId], ['', '', '']);
  assert.ok(!colleague.text.includes('amina-reel') && !colleague.text.includes(String(B1)), 'nowhere in the answer');
  assert.match(colleague.body.stream, /^\/marketing\/media\/stream\/.+/, 'it still plays');
  for (const who of [nihala, cd, mkt, boss]) {
    const r = await call('GET', `/artist-portfolio/items/${videoId}/media`, who);
    assert.equal(r.body.fileName, 'amina-reel.mp4', who.user.name);
  }
});
await check('the review panel stays blind for a reviewer who also sees the gallery (an artist): no names, file or booking', async () => {
  const Task = M('ReelReviewTask');
  const t = await Task.create({ itemId: videoId, reviewer: fida.user._id, status: 'open', dueAt: new Date(Date.now() + 864e5) });
  try {
    const r = await call('GET', `/artist-portfolio/items/${videoId}/media`, fida);
    assert.equal(r.status, 200, r.text);
    // no work day either (2026-12-17: with the look it narrows down whose it is), and no Dropbox link (direct stays null)
    assert.deepEqual(Object.keys(r.body).sort(), ['direct', 'id', 'link', 'mediaType', 'picture', 'source', 'stream']);
    assert.equal(r.body.direct, null);
    assert.ok(!r.text.includes('Nihala') && !r.text.includes(nihala.id), 'no one named');
    const own = await call('GET', `/artist-portfolio/items/${videoId}/media`, cd);
    assert.ok(own.body.credits, 'the Creative Director: all of it');
  } finally {
    await Task.deleteOne({ _id: t._id });
  }
});
await check('a Creative Director who is an artist too never adds, credits or removes her own work: an admin does', async () => {
  const BC = await raw({ bookingNumber: 'BK-CD', customerName: 'Cdbride', service: 'Bridal Makeup', selectedDates: [yesterday], assignedStaff: [staff(cd, 'artist', 'Lead Artist')] });
  const LINK = 'https://www.dropbox.com/scl/fi/cd1/cd-own.mp4?rlkey=c1&dl=0';
  const mine = await call('POST', '/artist-portfolio/manage/dropbox', cd, { bookingId: String(BC), links: [LINK] });
  assert.equal(mine.status, 403, mine.text);
  assert.match(mine.body.message, /You are on this work/);
  assert.equal((await Item.countDocuments({ bookingId: BC })).valueOf(), 0, 'nothing added');
  const byAdmin = await call('POST', '/artist-portfolio/manage/dropbox', boss, { bookingId: String(BC), links: [LINK] });
  assert.equal(byAdmin.status, 201, byAdmin.text);
  const itemId = byAdmin.body.added[0].id;
  assert.equal((await call('PUT', `/artist-portfolio/manage/items/${itemId}/credits`, cd, { credits: [{ employeeId: nihala.id, part: 'makeup' }] })).status, 403, 'not take herself off');
  assert.equal((await call('DELETE', `/artist-portfolio/manage/items/${itemId}`, cd)).status, 403, 'not remove it');
  // nor credit herself onto a colleague's work
  const onto = await call('PUT', `/artist-portfolio/manage/items/${videoId}/credits`, cd, { credits: [{ employeeId: nihala.id, part: 'makeup' }, { employeeId: cd.id, part: 'hair' }] });
  assert.equal(onto.status, 403, onto.text);
  assert.ok(!(await Item.findById(videoId).lean()).artistIds.map(String).includes(cd.id));
  assert.equal((await call('DELETE', `/artist-portfolio/manage/items/${itemId}`, boss)).status, 200, 'an admin may');
});
await check('two of her works on the same day: each work opens as itself, not the other', async () => {
  const morning = await raw({ bookingNumber: 'BK-AM', customerName: 'Morning Bride', service: 'Bridal Makeup', selectedDates: [yesterday], serviceStart: new Date(`${yesterday}T03:00:00Z`), assignedStaff: [staff(fida, 'artist', 'Lead Artist')] });
  const evening = await raw({ bookingNumber: 'BK-PM', customerName: 'Evening Bride', service: 'Bridal Makeup', selectedDates: [yesterday], serviceStart: new Date(`${yesterday}T12:00:00Z`), assignedStaff: [staff(fida, 'artist', 'Lead Artist')] });
  for (const [id, client] of [[morning, 'Morning Bride'], [evening, 'Evening Bride']]) {
    const r = await call('GET', `/artist-portfolio/works/${id}`, fida);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.body.bookingId, r.body.client], [String(id), client]);
  }
});

console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) console.log(`FAILED:\n${failures.map((f) => ` - ${f}`).join('\n')}`);
server.close();
dropbox.close();
await mongoose.disconnect();
process.exit(failures.length ? 1 : 0);
