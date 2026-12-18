// End-to-end check of READY TO POST and the ARTIST SCORECARD (the user, 2026-12-10, "build 8 and 9"): the approved videos go to a list
// for Marketing (credits with Instagram handles, the bride, her OK, a draft caption); posted → its Instagram link attaches back to the
// video, the Instagram sync's post of it leaves the gallery, its artists are told. Each artist's videos: approved the first time, versions,
// days to hand in — on Artist Quality and the HR 5-Pillar hint.
// Local throwaway DB (127.0.0.1:27099) only. Run: node tests/e2e/ready-to-post.e2e.mjs
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'META_APP_SECRET', 'META_ACCESS_TOKEN', 'META_SYSTEM_TOKEN', 'DROPBOX_ACCESS_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN', 'DROPBOX_API_URL', 'DROPBOX_CONTENT_URL', 'DROPBOX_TOKEN_URL', 'DROPBOX_ROOT', 'PORTFOLIO_REMINDERS', 'VIDEO_THUMBS']) {
  process.env[k] = '';
}
process.env.VIDEO_THUMBS = 'off';
await mongoose.connect('mongodb://127.0.0.1:27099/ready_to_post_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const M = (n) => mongoose.model(n);
const [User, Employee, Booking, Item, Content, Notification] = ['User', 'Employee', 'Booking', 'PortfolioItem', 'ContentItem', 'Notification'].map(M);
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
const { protect } = await import(new URL('middleware/authMiddleware.js', root));
await import(new URL('utils/asyncErrors.js', root));
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
const noCloudinary = () => assert.equal(process.env.CLOUDINARY_API_SECRET, '', 'SAFETY: config/cloudinary.js must not have been loaded');

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/artist-portfolio', await imp('routes/artistPortfolioRoutes.js'));
app.use('/api/performance', await imp('routes/performanceRoutes.js'));
// Artist Quality's own handler (its routes file loads the Cloudinary config, which this check never does)
const { getQuality } = await import(new URL('controllers/workQualityController.js', root));
app.get('/api/marketing/portfolio/quality', protect, getQuality);
app.use(errorHandler);
noCloudinary();
const { linkPostedQuietly } = await import(new URL('services/readyToPost.js', root));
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
const login = async (name, role, { extra = {}, department = 'Artists', instagram } = {}) => {
  n += 1;
  const emp = await Employee.create({ name, department, artistRole: 'artist', ...(instagram ? { instagram } : {}) });
  const user = await User.create({ name, email: `u${n}@e2e.test`, password: 'secret123', role, employeeId: emp._id, ...extra });
  return { emp, user, id: String(emp._id), token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const nihala = await login('Nihala P T', 'artist', { instagram: 'nihala.mua' });
const sana = await login('Sana Hair', 'artist');
const fida = await login('Fida', 'artist');
const cd = await login('Cyra CD', 'artist', { extra: { creativeDirector: true } });
const mkt = await login('Meera', 'marketing_admin', { department: 'Marketing' });
const sales = await login('Riya Sales', 'sales', { department: 'Sales' });
const ceo = await login('Chief', 'ceo', { department: 'Management' });
const hr = await login('Hiba HR', 'hr', { department: 'HR' });
const admin = await login('Adil Admin', 'admin', { department: 'Management' });

const raw = async (doc) => (await Booking.collection.insertOne({ status: 'completed', bookingItems: [], ...doc })).insertedId;
const B1 = await raw({ bookingNumber: 'BK-1', customerName: 'Amina K', selectedDates: ['2026-12-05'] });
const B2 = await raw({ bookingNumber: 'BK-2', customerName: 'Fathima Z', selectedDates: ['2026-12-06'] });
const B3 = await raw({ bookingNumber: 'BK-3', customerName: 'Hiba R', selectedDates: ['2026-12-07'] });
const ago = (d) => new Date(Date.now() - d * 86400000);
const video = async (booking, people, title, extra = {}) =>
  String(
    (
      await Item.collection.insertOne({
        bookingId: booking, artistIds: people.map((p) => p.emp._id), credits: people.map((p, i) => ({ employeeId: p.emp._id, part: i === 0 ? 'makeup' : 'hair' })),
        source: 'dropbox', status: 'published', mediaType: 'video', contentType: 'video', title, workDay: '2026-12-05', workTags: ['Hindu bridal', 'Kochi', '2026-12'],
        link: `https://www.dropbox.com/scl/fi/${title}/${title}.mp4?rlkey=k`, fileUrl: `https://www.dropbox.com/scl/fi/${title}/${title}.mp4?rlkey=k&raw=1`, fileName: `${title}.mp4`,
        publishedDate: new Date(), liveAt: ago(1), approvedAt: ago(1), approvedByName: 'Cyra CD', version: 1, ...extra,
      })
    ).insertedId,
  );
const V1 = await video(B1, [nihala, sana], 'Reel1');
const V2 = await video(B2, [fida], 'Reel2');
const V3 = await video(B3, [fida], 'Full film', { liveAt: ago(2) });
const OLD = await video(B1, [nihala], 'Old', { liveAt: null }); // in the gallery before the list began
const PHOTO = await video(B1, [nihala], 'Photo', { mediaType: 'image', contentType: 'image' });
const WAITING = await video(B1, [nihala], 'Waiting', { status: 'submitted', approvedAt: null });
// the bride of BK-1 said yes (staff); BK-2's and BK-3's were never asked
await M('PostConsent').create({ booking: B1, answer: 'yes', byName: 'Riya Sales', at: ago(3) });
// Team N's recent Instagram posts (their hashtags feed the caption)
const igPost = (code, extra = {}) =>
  Content.create({ title: code, platform: 'instagram', status: 'published', contentType: 'reel', mediaType: 'video', scheduledDate: ago(0), publishedDate: ago(0), permalink: `https://www.instagram.com/reel/${code}/`, igMediaId: `ig-${code}`, ...extra });
await igPost('OLDPOST1', { hashtags: ['bridal', 'kerala'], publishedDate: ago(20), scheduledDate: ago(20) });
await igPost('OLDPOST2', { hashtags: ['bridal', 'makeover'], publishedDate: ago(30), scheduledDate: ago(30) });
// the sync already brought in Amina's reel, credited to her work (so it is in the artists' gallery too)
const IG1 = await igPost('AMINAREEL1', { bookingId: B1, artistIds: [nihala.emp._id], metrics: { views: 1200, likes: 88, comments: 9 } });
noCloudinary();

const ids = (r) => (r.body.items ?? []).map((i) => i.id);
console.log('The list');
await check('Marketing, the CD and admin open it; artists, HR, sales and leadership do not', async () => {
  for (const who of [mkt, cd, admin]) assert.equal((await call('GET', '/artist-portfolio/manage/ready', who)).status, 200, who.user.name);
  for (const who of [nihala, hr, sales, ceo]) assert.equal((await call('GET', '/artist-portfolio/manage/ready', who)).status, 403, who.user.name);
  assert.equal((await call('GET', '/artist-portfolio/manage/ready?state=nope', mkt)).status, 400);
});

await check('approved videos only, split by her OK: ready (yes) / waiting (not asked), the newest first', async () => {
  const ready = await call('GET', '/artist-portfolio/manage/ready?state=ready', mkt);
  assert.deepEqual(ids(ready), [V1]);
  assert.deepEqual(ready.body.counts, { ready: 1, waiting: 2, posted: 0, skipped: 0 });
  const waiting = await call('GET', '/artist-portfolio/manage/ready?state=waiting', mkt);
  assert.deepEqual(ids(waiting), [V2, V3], 'newest first; not the old one, the photo or the one still waiting for the CD');
  assert.equal(waiting.body.items[0].consent.state, 'unknown');
});

await check('each card: the work and bride, who did which part with her handle, a draft caption (never the bride), what may be it on Instagram', async () => {
  const r = await call('GET', '/artist-portfolio/manage/ready?state=ready', mkt);
  const c = r.body.items[0];
  assert.deepEqual(c.work, { bookingNumber: 'BK-1', client: 'Amina K', day: '2026-12-05' });
  assert.deepEqual(c.people.map((p) => [p.name, p.part, p.handle]), [['Nihala P T', 'makeup', 'nihala.mua'], ['Sana Hair', 'hair', '']]);
  assert.equal(c.consent.state, 'yes');
  assert.equal(c.caption, '✨ Hindu bridal · Kochi ✨\n\nMakeup: @nihala.mua\nHair: Sana Hair\n\n#bridal #kerala #makeover');
  assert.doesNotMatch(c.caption, /Amina/);
  assert.equal(c.found?.permalink, 'https://www.instagram.com/reel/AMINAREEL1/', 'the sync\'s post of the same work, after the approval');
  assert.equal(c.found.views, 1200);
  assert.ok(c.link, 'Marketing gets the Dropbox link (to download and post)');
  assert.equal(c.post, null);
});

console.log('Posted');
await check('posted: a bad link is refused; the right one attaches to the video, its artists are told', async () => {
  for (const who of [nihala, ceo, sales]) assert.equal((await call('PUT', `/artist-portfolio/manage/items/${V1}/post`, who, { action: 'posted', link: 'https://www.instagram.com/reel/AMINAREEL1/' })).status, 403, who.user.name);
  assert.match((await call('PUT', `/artist-portfolio/manage/items/${V1}/post`, mkt, { action: 'posted', link: 'https://www.instagram.com/teamn/' })).body.message, /Instagram link/);
  assert.match((await call('PUT', `/artist-portfolio/manage/items/${V1}/post`, mkt, { action: 'nope' })).body.message, /Posted, Not posting/);
  assert.equal((await call('PUT', `/artist-portfolio/manage/items/${WAITING}/post`, mkt, { action: 'posted', link: 'instagram.com/reel/XYZ12345' })).status, 409, 'not approved');
  assert.equal((await call('PUT', `/artist-portfolio/manage/items/${PHOTO}/post`, mkt, { action: 'posted', link: 'instagram.com/reel/XYZ12345' })).status, 404, 'videos only');
  const before = await Notification.countDocuments({ type: 'portfolio_posted' });
  const r = await call('PUT', `/artist-portfolio/manage/items/${V1}/post`, mkt, { action: 'posted', link: 'instagram.com/teamn/reel/AMINAREEL1?igsh=x' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.post.state, r.body.post.permalink, r.body.post.byName], ['posted', 'https://www.instagram.com/reel/AMINAREEL1/', 'Meera']);
  assert.equal(r.body.post.views, 1200, 'the Instagram post\'s figures');
  assert.equal(r.body.instagram, 'https://www.instagram.com/reel/AMINAREEL1/');
  const told = await Notification.find({ type: 'portfolio_posted' }).lean();
  assert.ok(told.length > before);
  const to = new Set(told.flatMap((x) => [String(x.recipient ?? x.userId ?? ''), ...(x.recipients ?? []).map(String)]));
  assert.ok(to.has(String(nihala.user._id)) && to.has(String(sana.user._id)), `both artists told: ${JSON.stringify(told.map((t) => Object.keys(t)))}`);
});

await check('the Instagram post of it leaves the gallery: the video stands for it, with the Instagram link', async () => {
  assert.equal(String((await Content.findById(IG1).lean()).dropboxItemId), V1);
  const g = await call('GET', '/artist-portfolio/others?scope=gallery', cd);
  assert.equal(g.status, 200);
  const all = g.body.posts.map((p) => p.id);
  assert.ok(!all.includes(String(IG1._id)), 'not there twice');
  assert.equal(g.body.posts.find((p) => p.id === V1)?.instagram, 'https://www.instagram.com/reel/AMINAREEL1/');
  const mine = await call('GET', '/artist-portfolio/others?scope=gallery&source=instagram', cd);
  assert.ok(!mine.body.posts.some((p) => p.id === String(IG1._id)));
  const reels = await call('GET', '/artist-portfolio/reels', fida);
  assert.equal(reels.body.posts.find((p) => p.id === V1)?.instagram, 'https://www.instagram.com/reel/AMINAREEL1/', 'the artists see it is on Instagram');
});

await check('the list moves on: Posted (n), the same Instagram post cannot be given to a second video', async () => {
  const r = await call('GET', '/artist-portfolio/manage/ready?state=posted', mkt);
  assert.deepEqual(ids(r), [V1]);
  assert.deepEqual(r.body.counts, { ready: 0, waiting: 2, posted: 1, skipped: 0 });
  assert.equal((await call('PUT', `/artist-portfolio/manage/items/${V2}/post`, mkt, { action: 'posted', link: 'https://www.instagram.com/p/AMINAREEL1/' })).status, 409);
});

await check('posted before the sync has it: tied when the sync brings it in', async () => {
  const r = await call('PUT', `/artist-portfolio/manage/items/${V2}/post`, cd, { action: 'posted', link: 'https://www.instagram.com/reel/FATHIMA22/', day: '2026-12-09' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.post.postedDay, '2026-12-09');
  assert.equal(r.body.post.views, null);
  const ig = await igPost('FATHIMA22', { bookingId: B2, artistIds: [fida.emp._id], metrics: { views: 50 } });
  await linkPostedQuietly('the test');
  assert.equal(String((await Content.findById(ig._id).lean()).dropboxItemId), V2);
  const p = await call('GET', '/artist-portfolio/manage/ready?state=posted', mkt);
  assert.equal(p.body.items.find((i) => i.id === V2).post.views, 50);
});

console.log('Not posting, undo');
await check('not posting (why) → its own list; a posted one must be undone first', async () => {
  assert.equal((await call('PUT', `/artist-portfolio/manage/items/${V1}/post`, mkt, { action: 'skip' })).status, 409);
  const r = await call('PUT', `/artist-portfolio/manage/items/${V3}/post`, mkt, { action: 'skip', note: 'Full film — too long for Instagram' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.post.state, r.body.post.note], ['skipped', 'Full film — too long for Instagram']);
  const s = await call('GET', '/artist-portfolio/manage/ready?state=skipped', mkt);
  assert.deepEqual(ids(s), [V3]);
  assert.deepEqual(s.body.counts, { ready: 0, waiting: 0, posted: 2, skipped: 1 });
});

await check('undo: back to the list, and the Instagram post comes back into the gallery', async () => {
  const r = await call('PUT', `/artist-portfolio/manage/items/${V1}/post`, admin, { action: 'undo' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.post, null);
  assert.equal(r.body.instagram, '');
  assert.equal((await Content.findById(IG1).lean()).dropboxItemId, null);
  const g = await call('GET', '/artist-portfolio/others?scope=gallery', cd);
  assert.ok(g.body.posts.some((p) => p.id === String(IG1._id)));
  assert.deepEqual(ids(await call('GET', '/artist-portfolio/manage/ready?state=ready', mkt)), [V1]);
  assert.equal((await call('PUT', `/artist-portfolio/manage/items/${V1}/post`, admin, { action: 'undo' })).status, 409, 'nothing to undo');
  // undo a skip
  assert.equal((await call('PUT', `/artist-portfolio/manage/items/${V3}/post`, mkt, { action: 'undo' })).body.post, null);
});

console.log('Sent back after posting (2026-12-17)');
await check('a posted video sent back leaves Posted and lets go of its Instagram post; put back, both return', async () => {
  const sb = await call('PUT', `/artist-portfolio/manage/items/${V2}/review`, cd, { action: 'send_back', kind: 'reedit', reasons: ['audio'], note: 'Music too loud at the start', version: 1 });
  assert.equal(sb.status, 200, JSON.stringify(sb.body));
  const p = await call('GET', '/artist-portfolio/manage/ready?state=posted', mkt);
  assert.ok(!ids(p).includes(V2), 'not in Posted while it is with the artist');
  assert.equal(p.body.counts.posted, 0);
  const ig = await Content.findOne({ permalink: 'https://www.instagram.com/reel/FATHIMA22/' }).lean();
  assert.equal(ig.dropboxItemId, null, 'the Instagram post is its own again (in the gallery)');
  assert.equal((await call('PUT', `/artist-portfolio/manage/items/${V2}/post`, mkt, { action: 'undo' })).status, 409, 'not in the gallery now: nothing to mark');
  await linkPostedQuietly('the test');
  assert.equal((await Content.findById(ig._id).lean()).dropboxItemId, null, 'the sync does not tie it back while it is out');
  const pb = await call('PUT', `/artist-portfolio/manage/items/${V2}/review`, cd, { action: 'put_back' });
  assert.equal(pb.status, 200, JSON.stringify(pb.body));
  assert.ok(ids(await call('GET', '/artist-portfolio/manage/ready?state=posted', mkt)).includes(V2), 'back in Posted');
  assert.equal(String((await Content.findById(ig._id).lean()).dropboxItemId), V2, 'tied again');
});

console.log('The scorecard');
// videos artists SENT (submittedBy) for December works: Nihala — one approved the first time (2 days), one approved at v2 (4 days);
// Fida — one sent back (with her), one waiting; the CD's own additions never count
const sent = (artist, extra) => ({ submittedBy: { userId: artist.user._id, employeeId: artist.emp._id, name: artist.user.name }, ...extra });
const at = (day, hh = '10') => new Date(`${day}T${hh}:00:00+05:30`);
await video(B1, [nihala], 'S1', sent(nihala, { workDay: '2026-12-01', submittedAt: at('2026-12-03'), approvedAt: at('2026-12-04') }));
await video(B1, [nihala, sana], 'S2', sent(nihala, { workDay: '2026-12-02', version: 2, submittedAt: at('2026-12-08'), approvedAt: at('2026-12-09'), versions: [{ version: 1, at: at('2026-12-06'), sentBack: { kind: 'reedit', note: 'Fix it' } }] }));
await video(B2, [fida], 'S3', sent(fida, { status: 'returned', approvedAt: null, workDay: '2026-12-03', submittedAt: at('2026-12-09'), sentBack: { kind: 'reedit', note: 'Again' } }));
await video(B2, [fida], 'S4', sent(fida, { status: 'submitted', approvedAt: null, workDay: '2026-12-04', submittedAt: at('2026-12-05') }));
await video(B2, [fida], 'S5', sent(fida, { status: 'removed', workDay: '2026-12-04', submittedAt: at('2026-12-05') })); // withdrawn: not counted
await video(B2, [fida], 'S6', sent(fida, { workDay: '2026-11-20', submittedAt: at('2026-11-21') })); // another month

await check('Artist Quality: each artist\'s videos — approved first time, versions, days to hand in; the ones needing a look first', async () => {
  const r = await call('GET', '/marketing/portfolio/quality?from=2026-12-01&to=2026-12-31', mkt);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  // both at 0% the first time: the slower hand-in first (Sana 4 days, Fida 3.5)
  assert.deepEqual(r.body.videos.map((v) => v.name), ['Sana Hair', 'Fida', 'Nihala P T']);
  const nih = r.body.videos.find((v) => v.id === nihala.id);
  assert.deepEqual([nih.sent, nih.decided, nih.firstTime, nih.firstTimePct, nih.avgVersions, nih.avgHandInDays, nih.slowest], [2, 2, 1, 50, 1.5, 3, 4]);
  const f = r.body.videos.find((v) => v.id === fida.id);
  assert.deepEqual([f.sent, f.decided, f.firstTimePct, f.avgVersions, f.waiting, f.withArtist], [2, 1, 0, null, 1, 1]);
  assert.deepEqual(r.body.videos.find((v) => v.id === sana.id).firstTimePct, 0, 'credited on the redone one');
  assert.ok(Array.isArray(r.body.artists), 'the client reviews are still there');
});

await check('the HR 5-Pillar hint: one person, one month — for whoever may evaluate her', async () => {
  const q = (who, emp, month = 12) => call('GET', `/performance/portfolio-hint?employeeId=${emp.id}&month=${month}&year=2026`, who);
  const r = await q(hr, nihala);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.month, r.body.sent, r.body.firstTime, r.body.firstTimePct, r.body.avgVersions, r.body.avgHandInDays], [12, 2, 1, 50, 1.5, 3]);
  assert.equal((await q(admin, fida, 11)).body.sent, 1, 'November: her other video');
  assert.equal((await q(hr, cd)).body.sent, 0, 'nothing sent: all zero');
  assert.equal((await q(fida, nihala)).status, 403, 'an artist does not read a colleague\'s');
  assert.equal((await call('GET', `/performance/portfolio-hint?employeeId=${nihala.id}&month=13&year=2026`, hr)).status, 400);
});

noCloudinary();
server.close();
await mongoose.connection.dropDatabase();
await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) {
  console.log(failures.map((f) => `  - ${f}`).join('\n'));
  process.exit(1);
}
