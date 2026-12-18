// End-to-end check of THE REEL REVIEW PANEL — against a THROWAWAY local MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run
// against anything else and drops its database first). Cloudinary and Dropbox are never reached (stand-ins for the pictures).
//
//   mkdir -p /tmp/lead-e2e && mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/lead-e2e --fork --logpath /tmp/lead-e2e/log
//   node tests/e2e/reel-review.e2e.mjs
//
// The Creative Director decides who reviews (everyone / chosen departments and people / left out / paused) — nobody else may; new videos
// go by themselves to random reviewers of every department, never to one credited on the reel or who added it; two sends at once make one
// round; hand-picked reviewers are checked; the reviewer sees the reel blind and rates its parts; the artists see who reviewed; the CEO
// reviews only when given one; the sweep expires, replaces once and reminds once a day; taking a reel out or rejecting it stops its
// reviews; a reviewer newly credited on a reel stops; the quality report and the results.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'DROPBOX_ACCESS_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN', 'DROPBOX_API_URL', 'DROPBOX_CONTENT_URL', 'DROPBOX_TOKEN_URL', 'REEL_REVIEWS', 'MEDIA_STREAM_SECRET']) {
  process.env[k] = '';
}
await mongoose.connect('mongodb://127.0.0.1:27099/reel_review_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const M = (n) => mongoose.model(n);
const [User, Employee, Booking, Item, Task, Notification, Department] = ['User', 'Employee', 'Booking', 'PortfolioItem', 'ReelReviewTask', 'Notification', 'Department'].map(M);
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
await import(new URL('utils/asyncErrors.js', root));
const { _setThumbCopier } = await import(new URL('services/portfolioThumbs.js', root));
const { _setFrameGrabber, _setThumbUploader } = await import(new URL('services/videoThumbs.js', root));
const { addItemsToWork } = await import(new URL('controllers/artistGalleryController.js', root));
const { runReelReviewSweep, isReelReviewer, forgetSettings, sendReelForReview, reviewerMayPlay, panelReviewsOf, cancelReelTasks } = await import(new URL('services/reelReview.js', root));
const { teamReviewsOf } = await import(new URL('services/workQuality.js', root));
const { addDays, todayIst } = await import(new URL('utils/istDate.js', root));
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
assert.equal(process.env.CLOUDINARY_API_SECRET, '', 'SAFETY: config/cloudinary.js must not have been loaded');
_setThumbCopier(async (src, name) => `https://res.cloudinary.com/test/${name}.jpg`);
_setFrameGrabber(async () => Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
_setThumbUploader(async (jpg, name) => `https://res.cloudinary.com/test/${name}.jpg`);

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/reel-reviews', await imp('routes/reelReviewRoutes.js'));
app.use('/api/artist-portfolio', await imp('routes/artistPortfolioRoutes.js'));
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api`;
const call = async (method, path, who, body) => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...(who ? { authorization: `Bearer ${who.token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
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
const settle = () => new Promise((r) => setTimeout(r, 300)); // the automatic send runs after the answer

// ── the company ─────────────────────────────────────────────────────────────
const depts = Object.fromEntries(
  await Promise.all(['management', 'sales', 'hr', 'accounts', 'fleet', 'artist', 'marketing', 'it'].map(async (key) => [key, await Department.create({ key, name: key === 'hr' || key === 'it' ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1) })])),
);
let n = 0;
const login = async (name, role, { dept, artistRole = 'staff', extra = {} } = {}) => {
  n += 1;
  const emp = await Employee.create({ name, department: dept ? depts[dept].name : 'Operations', departmentId: dept ? depts[dept]._id : null, artistRole });
  const user = await User.create({ name, email: `r${n}@e2e.test`, password: 'secret123', role, employeeId: emp._id, ...extra });
  return { emp, user, id: String(user._id), empId: String(emp._id), token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const cd = await login('Cee Director', 'artist', { dept: 'artist', artistRole: 'artist', extra: { creativeDirector: true } });
const nihala = await login('Nihala P T', 'artist', { dept: 'artist', artistRole: 'artist' });
const anu = await login('Anu', 'artist', { dept: 'artist', artistRole: 'assistant' });
const fida = await login('Fida', 'artist', { dept: 'artist', artistRole: 'artist' });
const sam = await login('Sam Sales', 'sales', { dept: 'sales' });
const sara = await login('Sara Sales', 'sales', { dept: 'sales' });
const hema = await login('Hema HR', 'hr', { dept: 'hr' });
const acc = await login('Ali Accounts', 'accounts', { dept: 'accounts' });
const ravi = await login('Ravi Driver', 'driver', { dept: 'fleet', artistRole: 'driver' });
const ceo = await login('Chief', 'ceo', { dept: 'management' });
const mkt = await login('Meera', 'marketing_admin', { dept: 'marketing' });
const head = await login('Hasna Head', 'artist_head', { dept: 'artist', artistRole: 'artist' });
const gone = await login('Gone Staff', 'it', { dept: 'it', extra: { active: false } });

const today = todayIst();
const yesterday = addDays(today, -1);
const staff = (p, role, roleType = '') => ({ employeeId: p.emp._id, name: p.emp.name, role, roleType });
const B1 = (await Booking.collection.insertOne({ status: 'confirmed', bookingNumber: 'BK-77', customerName: 'Amina K', service: 'Bridal Makeup', selectedDates: [yesterday], assignedStaff: [staff(nihala, 'artist', 'Lead Artist'), staff(anu, 'assistant')], bookingItems: [] })).insertedId;
const work = await Booking.findById(B1).lean();
const on = { day: yesterday, team: [{ id: nihala.empId, name: 'Nihala P T', role: 'Lead Artist' }, { id: anu.empId, name: 'Anu', role: 'Assistant' }] };
const credits = [{ employeeId: nihala.empId, part: 'makeup' }, { employeeId: anu.empId, part: 'hair' }];
let k = 0;
const addVideo = async () => {
  k += 1;
  const r = await addItemsToWork({ work, on, user: cd.user, credits, entries: [{ item: { link: `https://www.dropbox.com/scl/fi/v${k}/Amina-${k}.mp4?rlkey=x`, fileUrl: `https://www.dropbox.com/scl/fi/v${k}/Amina-${k}.mp4?raw=1`, fileName: `Amina-${k}.mp4`, mediaType: 'video' }, title: `Amina film ${k}` }] });
  await settle();
  return String(r.added[0]._id);
};
const tokens = new Map([cd, nihala, anu, fida, sam, sara, hema, acc, ravi, ceo, mkt, head].map((p) => [p.id, p]));
const tokenOf = async (userId) => tokens.get(String(userId));
const tasksOf = (itemId, extra = {}) => Task.find({ itemId, ...extra }).sort({ createdAt: 1 }).lean();
const ids = (list) => list.map((t) => String(t.reviewer)).sort();
const credited = new Set([nihala.id, anu.id]);

// ── who reviews: the Creative Director's ────────────────────────────────────
await check('until the Creative Director chooses: nobody is on the panel — a new video goes to nobody; nobody has "Reels to review"', async () => {
  const v = await addVideo();
  assert.equal((await tasksOf(v)).length, 0);
  assert.equal((await Item.findById(v).lean()).reviewRound, 0, 'not sent: it can go later');
  assert.equal(await isReelReviewer(sam.user), false);
  const p = await call('GET', '/reel-reviews/panel', cd);
  assert.equal(p.status, 200, p.text);
  assert.deepEqual([p.body.settings.mode, p.body.reviewers.length, p.body.pickable], ['chosen', 0, 0]);
});

await check('only the Creative Director (and admin) choose who reviews — not an artist, the Artist Head, HR, Marketing or the CEO', async () => {
  for (const who of [nihala, head, hema, mkt]) {
    assert.equal((await call('GET', '/reel-reviews/panel', who)).status, 403, who.user.name);
    assert.equal((await call('PUT', '/reel-reviews/panel/settings', who, { mode: 'everyone' })).status, 403, who.user.name);
    assert.equal((await call('POST', '/reel-reviews/panel/people', who, { userIds: [sam.id] })).status, 403, who.user.name);
  }
  assert.equal((await call('PUT', '/reel-reviews/panel/settings', ceo, { mode: 'everyone' })).status, 403, 'leadership changes nothing');
  // the Artist Head sends reels: she reads who may review (to hand-pick), and changes none of it
  assert.equal((await call('GET', '/reel-reviews/panel/people', head)).status, 200);
  for (const who of [nihala, hema, mkt]) assert.equal((await call('GET', '/reel-reviews/panel/people', who)).status, 403, who.user.name);
});

await check('"Everyone in Team N": every department can be picked — Sales, Accounts, HR, a driver, an artist, the CEO; never the credited, the adder, the inactive', async () => {
  const r = await call('PUT', '/reel-reviews/panel/settings', cd, { mode: 'everyone', perReel: 7, days: 3 });
  assert.equal(r.status, 200, r.text);
  const p = (await call('GET', '/reel-reviews/panel', cd)).body;
  const names = p.reviewers.map((x) => x.name);
  for (const name of ['Sam Sales', 'Ali Accounts', 'Hema HR', 'Ravi Driver', 'Fida', 'Chief', 'Meera']) assert.ok(names.includes(name), name);
  assert.ok(!names.includes('Gone Staff'), 'not an inactive login');
  assert.equal(p.departments.find((d) => d.key === 'sales').allowed, 2);
  const v = await addVideo();
  const t = await tasksOf(v);
  assert.equal(t.length, 7);
  assert.ok(!t.some((x) => credited.has(String(x.reviewer)) || String(x.reviewer) === cd.id), 'never the credited or who added it');
  assert.ok(new Set(t.map((x) => x.reviewerDept)).size >= 5, `spread over the company: ${t.map((x) => x.reviewerDept)}`);
  assert.deepEqual([...new Set(t.map((x) => x.source))], ['auto']);
  const notes = await Notification.countDocuments({ type: 'reel_review_assigned', recipient: { $in: t.map((x) => x.reviewer) } });
  assert.ok(notes >= 7, `each reviewer told (${notes})`);
});

await check('two sends of one reel at the same moment make ONE round', async () => {
  await call('PUT', '/reel-reviews/panel/settings', cd, { perReel: 3, autoSend: false });
  const v = await addVideo();
  assert.equal((await tasksOf(v)).length, 0, 'automatic sending off');
  const [a, b] = await Promise.all([call('POST', '/reel-reviews/send', cd, { itemIds: [v] }), call('POST', '/reel-reviews/send', head, { itemIds: [v] })]);
  assert.equal(a.status, 200, a.text);
  assert.equal(b.status, 200, b.text);
  assert.equal((await tasksOf(v)).length, 3);
  assert.equal((await Item.findById(v).lean()).reviewRound, 1);
  // different people picked by each: still one round, one of them
  const w = await addVideo();
  const [c, d] = await Promise.all([sendReelForReview(w, { source: 'manual', reviewers: [sam.id] }), sendReelForReview(w, { source: 'manual', reviewers: [sara.id] })]);
  assert.equal((await tasksOf(w)).length, 1, 'one send won');
  assert.equal((await Item.findById(w).lean()).reviewRound, 1);
  assert.deepEqual([c.ok, d.ok].sort(), [false, true]);
  assert.equal([c, d].find((x) => !x.ok).reason, 'It was just sent.');
  assert.equal((await call('POST', '/reel-reviews/send', nihala, { itemIds: [v] })).status, 403, 'an artist does not send');
});

await check('"Only the people I choose": a whole department + one person, minus one left out — only they are picked', async () => {
  let r = await call('PUT', '/reel-reviews/panel/settings', cd, { mode: 'chosen', departments: ['sales'], perReel: 7 });
  assert.equal(r.status, 200, r.text);
  assert.equal((await call('POST', '/reel-reviews/panel/people', cd, { userIds: [hema.id] })).status, 200);
  r = await call('POST', '/reel-reviews/panel/exclude', cd, { userId: sara.id });
  assert.equal(r.status, 200, r.text);
  assert.equal((await call('PUT', '/reel-reviews/panel/settings', cd, { departments: ['sales', 'moon'] })).status, 400);
  const v = await addVideo();
  const s = await call('POST', '/reel-reviews/send', cd, { itemIds: [v] });
  assert.equal(s.status, 200, s.text);
  assert.deepEqual(ids(await tasksOf(v)), [sam.id, hema.id].sort(), 'Sales (not Sara) and Hema');
  assert.equal(s.body.results[0].short, 5, 'fewer than asked: said');
  const people = (await call('GET', `/reel-reviews/panel/people?dept=sales`, cd)).body.people;
  assert.deepEqual(people.map((p) => [p.name, p.allowed, p.excluded]), [['Sam Sales', true, false], ['Sara Sales', false, true]]);
});

await check('leaving someone out or pausing them: their open reviews stop and go to someone else; paused ones are not picked until their day', async () => {
  // Sara back in, Sam paused until tomorrow
  assert.equal((await call('DELETE', `/reel-reviews/panel/exclude/${sara.id}`, cd)).status, 200);
  const samOpen = await Task.countDocuments({ reviewer: sam.user._id, status: 'open' });
  assert.ok(samOpen >= 1);
  const r = await call('POST', '/reel-reviews/panel/pause', cd, { userId: sam.id, until: addDays(today, 1) });
  assert.equal(r.status, 200, r.text);
  assert.equal(await Task.countDocuments({ reviewer: sam.user._id, status: 'open' }), 0);
  assert.ok((await Task.countDocuments({ reviewer: sam.user._id, status: 'cancelled', cancelReason: 'paused' })) >= 1);
  assert.ok((await Task.countDocuments({ source: 'reassign' })) >= 1, 'given to another');
  const v = await addVideo();
  await call('POST', '/reel-reviews/send', cd, { itemIds: [v] });
  assert.ok(!ids(await tasksOf(v)).includes(sam.id), 'paused: not picked');
  assert.equal((await call('POST', '/reel-reviews/panel/pause', cd, { userId: sam.id, until: addDays(today, -1) })).status, 400, 'a day to come');
  assert.equal((await call('DELETE', `/reel-reviews/panel/pause/${sam.id}`, cd)).status, 200);
});

let V; // the reel Hema reviews
let hemaTask;
await check('hand-picked reviewers: each checked — one credited on the reel is refused, in words', async () => {
  await call('PUT', '/reel-reviews/panel/settings', cd, { mode: 'everyone' });
  V = await addVideo();
  const r = await call('POST', '/reel-reviews/send', cd, { itemIds: [V], reviewers: [hema.id, nihala.id, ceo.id] });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.results[0].refused.map((x) => [x.name, x.why]), [['Nihala P T', 'credited on this reel']]);
  assert.deepEqual(ids(await tasksOf(V)), [hema.id, ceo.id].sort());
  assert.deepEqual([...new Set((await tasksOf(V)).map((t) => t.source))], ['manual']);
});

await check('the reviewer sees the reel BLIND: the parts on it — never who did them, the bride, the booking, the day, the file\'s name or the reel\'s id', async () => {
  const m = await call('GET', '/reel-reviews/mine', hema);
  assert.equal(m.status, 200, m.text);
  const given = await Task.findOne({ itemId: V, reviewer: hema.user._id }).lean();
  const t = m.body.tasks.find((x) => x.id === String(given._id));
  assert.ok(t, 'her reel');
  hemaTask = t.id;
  assert.equal(t.reel.id, t.id, 'known by its task — never the reel\'s own id (Reels shows that one, with the names)');
  assert.deepEqual(t.reel.parts, ['makeup', 'hair']);
  assert.equal(t.reel.month, yesterday.slice(0, 7), 'the month at most');
  assert.ok(!('day' in t.reel), 'never the day');
  for (const secret of ['Nihala', 'Anu', 'Amina', 'BK-77', '.mp4', 'dropbox']) assert.ok(!m.text.includes(secret), secret);
  // the reel's id is in no field but the picture's address (the kept thumbnail is named after it — a known limit)
  const noPictures = JSON.stringify(m.body.tasks.map((x) => ({ ...x, reel: { ...x.reel, picture: '' } })));
  assert.ok(!noPictures.includes(V), 'no item id');
  assert.equal((await call('GET', '/reel-reviews/mine/count', hema)).body.open, m.body.counts.open);
  assert.equal(await isReelReviewer(hema.user), true);
  // she plays it through HER task — blind: a stream bound to her, never a Dropbox link, the file, the title, the booking or the credits
  const own = await call('GET', `/reel-reviews/tasks/${t.id}/media`, hema);
  assert.equal(own.status, 200, own.text);
  assert.deepEqual(Object.keys(own.body).sort(), ['direct', 'mediaType', 'picture', 'stream']);
  assert.equal(own.body.direct, null);
  assert.match(own.body.stream, /^\/marketing\/media\/stream\/[\w-]+\.[\w-]+$/);
  for (const secret of ['Amina', 'dropbox', nihala.empId, String(B1)]) assert.ok(!own.text.includes(secret), secret);
  assert.equal((await call('GET', `/reel-reviews/tasks/${t.id}/media`, acc)).status, 404, 'not her task: not found');
  assert.equal(await reviewerMayPlay(V, hema.id), true);
  assert.equal(await reviewerMayPlay(V, acc.id), false);
  // the gallery's own player (installed apps) — that one only, and blind
  const media = await call('GET', `/artist-portfolio/items/${V}/media`, hema);
  assert.equal(media.status, 200, media.text);
  assert.ok(!media.text.includes('Amina') && !media.text.includes(nihala.empId), 'no file name, no credits');
  assert.equal(media.body.direct, null, 'no Dropbox link for a blind reviewer');
  assert.equal(media.body.workDay, undefined, 'nor the work day');
  // an installed app asks the gallery's player with the id /mine now gives — the task's: played blind, through her task
  const byTask = await call('GET', `/artist-portfolio/items/${t.id}/media`, hema);
  assert.equal(byTask.status, 200, byTask.text);
  assert.equal(byTask.body.direct, null);
  assert.match(byTask.body.stream, /^\/marketing\/media\/stream\//);
  for (const secret of ['Amina', nihala.empId, String(B1)]) assert.ok(!byTask.text.includes(secret), secret);
  assert.ok([403, 404].includes((await call('GET', `/artist-portfolio/items/${t.id}/media`, acc)).status), 'someone else\'s task id: nothing');
  const other = (await tasksOf(V)).length ? (await Item.findOne({ _id: { $ne: V }, status: 'published' }).lean())._id : null;
  const notHers = await Task.exists({ itemId: other, reviewer: hema.user._id });
  if (!notHers) assert.ok([403, 404].includes((await call('GET', `/artist-portfolio/items/${other}/media`, hema)).status), 'not a reel given to her');
  const ali = await Task.exists({ itemId: V, reviewer: acc.user._id });
  if (!ali) assert.equal((await call('GET', `/artist-portfolio/items/${V}/media`, acc)).status, 403, 'Accounts, not given this reel');
});

await check('her review: the overall needed, only the parts on the reel, never someone else\'s task; changing it later keeps when it was given', async () => {
  assert.equal((await call('PUT', `/reel-reviews/tasks/${hemaTask}`, hema, { parts: [{ part: 'makeup', stars: 4 }] })).status, 400);
  assert.equal((await call('PUT', `/reel-reviews/tasks/${hemaTask}`, hema, { overall: 4, parts: [{ part: 'draping', stars: 4 }] })).status, 400);
  assert.equal((await call('PUT', `/reel-reviews/tasks/${hemaTask}`, sam, { overall: 4 })).status, 404, 'not his');
  const r = await call('PUT', `/reel-reviews/tasks/${hemaTask}`, hema, { overall: 4, parts: [{ part: 'makeup', stars: 5 }, { part: 'hair', stars: 3 }], comment: 'Lovely base' });
  assert.equal(r.status, 200, r.text);
  const saved = await Task.findById(hemaTask).lean();
  assert.deepEqual(saved.review.parts.map((p) => `${p.part}:${p.employeeId}:${p.stars}`), [`makeup:${nihala.empId}:5`, `hair:${anu.empId}:3`]);
  assert.deepEqual(saved.review.artistIds.map(String).sort(), [nihala.empId, anu.empId].sort());
  const again = await call('PUT', `/reel-reviews/tasks/${hemaTask}`, hema, { overall: 5, parts: [{ part: 'makeup', stars: 5 }, { part: 'hair', stars: 4 }], comment: 'Lovely base' });
  assert.equal(again.status, 200);
  const edited = await Task.findById(hemaTask).lean();
  assert.equal(edited.review.at.getTime(), saved.review.at.getTime());
  assert.ok(edited.review.editedAt);
});

await check('the CEO reviews a reel given to them (the one write allowed) — and nothing else of the panel', async () => {
  const t = await Task.findOne({ itemId: V, reviewer: ceo.user._id }).lean();
  const r = await call('PUT', `/reel-reviews/tasks/${t._id}`, ceo, { overall: 3 });
  assert.equal(r.status, 200, r.text);
  assert.equal((await call('PUT', `/reel-reviews/tasks/${hemaTask}`, ceo, { overall: 1 })).status, 404, 'not theirs');
  assert.equal((await call('POST', '/reel-reviews/send', ceo, { next: 1 })).status, 403);
});

await check('all of the round reviewed: the artists are told ONCE, and see each reviewer\'s full name and their own part\'s stars', async () => {
  const told = await Notification.find({ type: 'reel_reviewed' }).lean();
  assert.deepEqual(told.map((x) => String(x.recipient)).sort(), [nihala.id, anu.id].sort());
  const mine = await call('GET', '/artist-portfolio/reviews', nihala);
  assert.equal(mine.status, 200, mine.text);
  const hemas = mine.body.panel.find((p) => p.reviewerName === 'Hema HR');
  assert.deepEqual([hemas.reviewerDept, hemas.stars, hemas.parts, hemas.comment], ['HR', 5, [{ part: 'makeup', stars: 5 }], 'Lovely base']);
  assert.equal(mine.body.panel.find((p) => p.reviewerName === 'Chief').stars, 3, 'no part rated: the overall');
  assert.equal(mine.body.averages.panel, 4);
  const anus = (await call('GET', '/artist-portfolio/reviews', anu)).body.panel.find((p) => p.reviewerName === 'Hema HR');
  assert.equal(anus.stars, 4, 'her hair');
  // a second edit tells nobody again
  await call('PUT', `/reel-reviews/tasks/${hemaTask}`, hema, { overall: 5, parts: [{ part: 'makeup', stars: 5 }, { part: 'hair', stars: 4 }], comment: 'Lovely base' });
  assert.equal(await Notification.countDocuments({ type: 'reel_reviewed' }), 2);
});

await check('the sweep: a review past its day expires and goes to someone else ONCE; a reminder once a day; one who left stops', async () => {
  await call('PUT', '/reel-reviews/panel/settings', cd, { perReel: 1 });
  const v = await addVideo();
  await call('POST', '/reel-reviews/send', cd, { itemIds: [v] });
  const [first] = await tasksOf(v);
  await Task.updateOne({ _id: first._id }, { $set: { dueAt: new Date(Date.now() - 1000) } });
  let r = await runReelReviewSweep();
  assert.ok(r.expired >= 1 && r.replaced >= 1, JSON.stringify(r));
  const after = await tasksOf(v);
  assert.deepEqual(after.map((t) => [t.status, t.source]), [['expired', 'manual'], ['open', 'reassign']]);
  assert.equal((await call('PUT', `/reel-reviews/tasks/${first._id}`, await tokenOf(first.reviewer), { overall: 4 })).status, 409, 'too late');
  // the replacement is due within a day: reminded once
  await Task.updateOne({ _id: after[1]._id }, { $set: { dueAt: new Date(Date.now() + 3600 * 1000) } });
  r = await runReelReviewSweep();
  assert.equal(r.reminded >= 1, true, JSON.stringify(r));
  const reminders = await Notification.countDocuments({ type: 'reel_review_due', recipient: after[1].reviewer });
  await runReelReviewSweep();
  assert.equal(await Notification.countDocuments({ type: 'reel_review_due', recipient: after[1].reviewer }), reminders, 'once a day');
  // the replacement runs out too: never replaced again
  await Task.updateOne({ _id: after[1]._id }, { $set: { dueAt: new Date(Date.now() - 1000) } });
  await runReelReviewSweep();
  assert.deepEqual((await tasksOf(v)).map((t) => t.status), ['expired', 'expired']);
  // a reviewer who left the company: their open review stops
  const w = await addVideo();
  await call('POST', '/reel-reviews/send', cd, { itemIds: [w], reviewers: [acc.id] });
  await User.updateOne({ _id: acc.user._id }, { $set: { active: false } });
  await runReelReviewSweep();
  assert.equal((await Task.findOne({ itemId: w, reviewer: acc.user._id }).lean()).status, 'cancelled');
  await User.updateOne({ _id: acc.user._id }, { $set: { active: true } });
});

await check('a reel taken out or rejected: its open reviews stop', async () => {
  await call('PUT', '/reel-reviews/panel/settings', cd, { perReel: 2 });
  const a = await addVideo();
  const b = await addVideo();
  for (const v of [a, b]) await call('POST', '/reel-reviews/send', cd, { itemIds: [v] });
  assert.equal((await call('DELETE', `/artist-portfolio/manage/items/${a}`, cd)).status, 200);
  assert.deepEqual([...new Set((await tasksOf(a)).map((t) => t.status))], ['cancelled']);
  const r = await call('PUT', `/artist-portfolio/manage/items/${b}/outcome`, head, { outcome: 'rejected', reasons: ['look_finish'], note: 'uneven' });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([...new Set((await tasksOf(b)).map((t) => t.status))], ['cancelled']);
});

// audit 2026-12-15: one who had reviewed a reel and was credited on it afterwards could still edit that review — rating her own part
await check('a reviewer credited on a reel AFTER she reviewed it: her review stays as given, but she can no longer change it', async () => {
  const v = await addVideo();
  await call('POST', '/reel-reviews/send', cd, { itemIds: [v], reviewers: [fida.id] });
  const task = await Task.findOne({ itemId: v, reviewer: fida.user._id }).lean();
  assert.equal((await call('PUT', `/reel-reviews/tasks/${task._id}`, fida, { overall: 4 })).status, 200);
  assert.equal((await call('PUT', `/artist-portfolio/manage/items/${v}/credits`, cd, { credits: [...credits, { employeeId: fida.empId, part: 'draping' }] })).status, 200);
  await settle();
  const edit = await call('PUT', `/reel-reviews/tasks/${task._id}`, fida, { overall: 5, parts: [{ part: 'draping', stars: 5 }] });
  assert.equal(edit.status, 409, edit.text);
  assert.match(edit.body.message, /credited on this reel/);
  const kept = await Task.findById(task._id).lean();
  assert.deepEqual([kept.status, kept.review.overall], ['done', 4], 'what she gave before stays');
  assert.ok(!kept.review.artistIds.map(String).includes(fida.empId), 'it never counts as a review of her own part');
  await Task.deleteMany({ itemId: v }); // out of the later counts (the quality report)
});

// audit 2026-12-15: a number where an id goes passed mongoose's check and failed later with a 500
await check('a number for a person or a reel is "not found", not a server error', async () => {
  assert.equal((await call('POST', '/reel-reviews/panel/exclude', cd, { userId: 6 })).status, 404);
  assert.equal((await call('POST', '/reel-reviews/panel/pause', cd, { userId: 6, until: addDays(today, 1) })).status, 404);
  assert.equal((await call('POST', '/reel-reviews/send', cd, { itemIds: [6] })).status, 404);
});

await check('a reviewer newly credited on a reel stops reviewing it', async () => {
  const v = await addVideo();
  await call('POST', '/reel-reviews/send', cd, { itemIds: [v], reviewers: [fida.id] });
  assert.equal((await Task.findOne({ itemId: v, reviewer: fida.user._id }).lean()).status, 'open');
  const r = await call('PUT', `/artist-portfolio/manage/items/${v}/credits`, cd, { credits: [...credits, { employeeId: fida.empId, part: 'draping' }] });
  assert.equal(r.status, 200, r.text);
  await settle();
  const t = await Task.findOne({ itemId: v, reviewer: fida.user._id }).lean();
  assert.deepEqual([t.status, t.cancelReason], ['cancelled', 'credited on it']);
});

await check('the results: by reel and by person, with the reviewers\' names — the heads and the CD; leadership reads; an artist does not', async () => {
  const r = await call('GET', `/reel-reviews/results?artist=${nihala.empId}`, cd);
  assert.equal(r.status, 200, r.text);
  const reel = r.body.reels.find((x) => x.itemId === V);
  assert.deepEqual(reel.reviews.map((x) => x.reviewerName).sort(), ['Chief', 'Hema HR']);
  assert.deepEqual(reel.credits.map((c) => [c.name, c.part]), [['Nihala P T', 'makeup'], ['Anu', 'hair']]);
  assert.deepEqual(r.body.people.map((p) => [p.name, p.average, p.byPart.makeup]), [['Nihala P T', 4, 5]]);
  const hair = await call('GET', '/reel-reviews/results?part=hair', head);
  assert.equal(hair.status, 200, hair.text);
  assert.deepEqual(hair.body.people.map((p) => [p.name, p.average]), [['Anu', 4]], 'one part: only the people rated on it, on its stars — never the makeup artist');
  assert.equal((await call('GET', '/reel-reviews/results', ceo)).status, 200);
  assert.equal((await call('GET', '/reel-reviews/results', nihala)).status, 403);
  assert.equal((await call('GET', '/reel-reviews/results?part=nails', cd)).status, 400);
});

await check('the quality report: each person\'s panel stars next to the head\'s and the peers\'', async () => {
  const q = await teamReviewsOf([nihala.empId, anu.empId], addDays(today, -1), today);
  assert.deepEqual(q.get(nihala.empId).panel, { avg: 4, count: 2 });
  assert.deepEqual(q.get(anu.empId).panel, { avg: 3.5, count: 2 });
});

await check('one person on two parts (hair AND draping): the hair ranking counts only her hair stars', async () => {
  const two = (
    await Item.collection.insertOne({
      status: 'published', origin: 'link', mediaType: 'video', title: 'Two parts', fileName: 'two.mp4', bookingId: B1,
      link: 'https://www.dropbox.com/scl/fi/two/two.mp4?rlkey=x', fileUrl: 'https://www.dropbox.com/scl/fi/two/two.mp4?raw=1',
      artistIds: [anu.emp._id], credits: [{ employeeId: anu.emp._id, part: 'hair' }, { employeeId: anu.emp._id, part: 'draping' }],
      workDay: yesterday, publishedDate: new Date(), reviewRound: 0,
    })
  ).insertedId;
  const s = await call('POST', '/reel-reviews/send', cd, { itemIds: [String(two)], reviewers: [sara.id] });
  assert.equal(s.body.sent, 1, JSON.stringify(s.body.results));
  const t = await Task.findOne({ itemId: two, reviewer: sara.user._id }).lean();
  const r = await call('PUT', `/reel-reviews/tasks/${t._id}`, sara, { overall: 3, parts: [{ part: 'hair', stars: 5 }, { part: 'draping', stars: 1 }] });
  assert.equal(r.status, 200, r.text);
  const hair = await call('GET', '/reel-reviews/results?part=hair', cd);
  assert.deepEqual(hair.body.people.map((p) => [p.name, p.average, p.reviews]), [['Anu', 4.5, 2]], 'her hair stars 4 and 5 — not the draping 1');
  const all = await call('GET', '/reel-reviews/results', cd);
  assert.equal(all.body.people.find((p) => p.name === 'Anu').byPart.draping, 1);
});

await check('a video added BEFORE the panel (no round fields at all): sent by hand, reviewed, its artists told once', async () => {
  const old = (
    await Item.collection.insertOne({
      status: 'published', origin: 'link', mediaType: 'video', title: 'Old film', fileName: 'old.mp4', bookingId: B1,
      link: 'https://www.dropbox.com/scl/fi/old/old.mp4?rlkey=x', fileUrl: 'https://www.dropbox.com/scl/fi/old/old.mp4?raw=1',
      artistIds: [nihala.emp._id], workDay: yesterday, publishedDate: new Date(), createdAt: new Date(Date.now() - 864e5 * 400),
    })
  ).insertedId;
  const r = await call('POST', '/reel-reviews/send', cd, { itemIds: [String(old)], reviewers: [sara.id] });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.sent, 1, JSON.stringify(r.body.results));
  assert.equal((await Item.collection.findOne({ _id: old })).reviewRound, 1);
  const t = await Task.findOne({ itemId: old, reviewer: sara.user._id }).lean();
  const before = await Notification.countDocuments({ type: 'reel_reviewed', recipient: nihala.user._id });
  assert.equal((await call('PUT', `/reel-reviews/tasks/${t._id}`, sara, { overall: 4 })).status, 200);
  assert.equal(await Notification.countDocuments({ type: 'reel_reviewed', recipient: nihala.user._id }), before + 1, 'told');
  assert.equal((await Item.collection.findOne({ _id: old })).reviewNotifiedRound, 1);
});

await check('"Send next N old videos": the videos never sent, newest first', async () => {
  forgetSettings();
  const r = await call('POST', '/reel-reviews/send', cd, { next: 5 });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.asked, 1, 'the first video, never sent');
  assert.equal((await call('POST', '/reel-reviews/send', cd, { next: 0 })).status, 400);
});

// ── the review panel audit, 2026-12-17: blind, same-work reviewers, own reels, rounds, edits, orphans ─────
await call('PUT', '/reel-reviews/panel/settings', cd, { mode: 'everyone', perReel: 7, days: 3, autoSend: false, pickFrom: [] });
const adm = await login('Ada Admin', 'admin', { dept: 'management' });
const tmp = await login('Tia Temp', 'driver', { dept: 'fleet', artistRole: 'driver', extra: { accessExpiresAt: new Date(Date.now() + 864e5 * 30) } });
const hiba = await login('Hiba Hair', 'artist', { dept: 'artist', artistRole: 'assistant' });
const dev = await login('Dev Driver', 'driver', { dept: 'fleet', artistRole: 'driver' });
for (const p of [adm, tmp, hiba, dev]) tokens.set(p.id, p);
const artistOnly = async (name) => Employee.create({ name, department: 'Artist', departmentId: depts.artist._id, artistRole: 'artist' });
const member = (emp, roleType = 'lead') => ({ employeeId: emp._id, name: emp.name, artistName: emp.name, role: roleType === 'lead' ? 'artist' : roleType, roleType });
const newWork = async (number, staffList, extra = {}) =>
  (await Booking.collection.insertOne({ status: 'confirmed', bookingNumber: number, customerName: `Bride ${number}`, service: 'Bridal Makeup', district: 'Malappuram', selectedDates: [yesterday], assignedStaff: staffList, bookingItems: [], ...extra })).insertedId;
const addOn = async (bookingId, team, creditList) => {
  k += 1;
  const w = await Booking.findById(bookingId).lean();
  const r = await addItemsToWork({ work: w, on: { day: yesterday, team }, user: cd.user, credits: creditList, entries: [{ item: { link: `https://www.dropbox.com/scl/fi/w${k}/Secret-${k}.mp4?rlkey=x`, fileUrl: `https://www.dropbox.com/scl/fi/w${k}/Secret-${k}.mp4?raw=1`, fileName: `Secret-${k}.mp4`, mediaType: 'video' }, title: `Secret film ${k}` }] });
  await settle();
  return String(r.added[0]._id);
};
const taskOf = (itemId, who) => Task.findOne({ itemId, reviewer: who.user._id }).lean();
const rate = (itemId, who, body) => taskOf(itemId, who).then((t) => call('PUT', `/reel-reviews/tasks/${t._id}`, who, body));

await check('never a gallery manager (CD, admin) nor a temporary driver login — whatever the mode, even hand-picked', async () => {
  forgetSettings();
  const p = (await call('GET', '/reel-reviews/panel', cd)).body;
  const names = p.reviewers.map((x) => x.name);
  for (const name of ['Cee Director', 'Ada Admin', 'Tia Temp']) assert.ok(!names.includes(name), name);
  const people = (await call('GET', '/reel-reviews/panel/people', cd)).body.people;
  assert.ok(!people.some((x) => x.name === 'Tia Temp'), 'a temporary login is not staff here');
  assert.deepEqual(people.filter((x) => x.name === 'Ada Admin').map((x) => [x.allowed, x.never]), [[false, 'Sees who did each reel']]);
  assert.equal((await call('POST', '/reel-reviews/panel/people', cd, { userIds: [tmp.id] })).status, 400);
  const addAdmin = await call('POST', '/reel-reviews/panel/people', cd, { userIds: [adm.id] });
  assert.equal(addAdmin.status, 400, addAdmin.text);
  assert.match(addAdmin.body.message, /never review/);
  const v = await addVideo();
  const r = await call('POST', '/reel-reviews/send', cd, { itemIds: [v], reviewers: [adm.id, tmp.id, sam.id] });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.results[0].refused.map((x) => [x.name, x.why]).sort(), [['', 'not active staff'], ['Ada Admin', 'sees who did each reel (manages the gallery)']]);
  assert.deepEqual(ids(await tasksOf(v)), [sam.id]);
  assert.equal(await isReelReviewer(tmp.user), false);
  assert.equal(await isReelReviewer(adm.user), false);
});

let lina;
let B2;
await check('a "Just my part" video: nobody of that bride\'s day reviews it — the hair stylist on it, nor its driver (hand-picked or random)', async () => {
  lina = await artistOnly('Lina');
  B2 = await newWork('BK-91', [member(lina), member(hiba.emp, 'assistant')], { driverId: dev.emp._id });
  const v = await addOn(B2, [{ id: String(lina._id), name: 'Lina' }], [{ employeeId: String(lina._id), part: 'makeup' }]);
  const r = await call('POST', '/reel-reviews/send', cd, { itemIds: [v], reviewers: [hiba.id, dev.id, sam.id] });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.results[0].refused.map((x) => [x.name, x.why]), [['Hiba Hair', 'worked on this reel\'s day'], ['Dev Driver', 'worked on this reel\'s day']]);
  assert.deepEqual(ids(await tasksOf(v)), [sam.id]);
  // at random, from the two departments they are in: everyone of them but the two
  const w = await addOn(B2, [{ id: String(lina._id), name: 'Lina' }], [{ employeeId: String(lina._id), part: 'makeup' }]);
  const rr = await sendReelForReview(w, { source: 'manual', by: cd.user._id, departments: ['artist', 'fleet'] });
  assert.equal(rr.ok, true, JSON.stringify(rr));
  assert.deepEqual(ids(await tasksOf(w)), [nihala.id, anu.id, fida.id, head.id, ravi.id].sort(), 'never Hiba, Dev, the CD or the temporary driver');
});

await check('never one\'s own reel: a head credited on it cannot send it — by its id, nor among "send next"; the CD sends it', async () => {
  const B5 = await newWork('BK-95', [member(head.emp)]);
  const other = await addOn(B2, [{ id: String(lina._id), name: 'Lina' }], [{ employeeId: String(lina._id), part: 'makeup' }]);
  const hers = await addOn(B5, [{ id: head.empId, name: 'Hasna Head' }], [{ employeeId: head.empId, part: 'makeup' }]);
  const r = await call('POST', '/reel-reviews/send', head, { itemIds: [hers] });
  assert.equal(r.status, 403, r.text);
  assert.equal(r.body.message, 'This is your own work — another head or the Creative Director sends it.');
  const s2 = await sendReelForReview(hers, { source: 'manual', by: head.user._id, reviewers: [sam.id] });
  assert.deepEqual([s2.ok, s2.own], [false, true]);
  const next = await call('POST', '/reel-reviews/send', head, { next: 1 });
  assert.equal(next.status, 200, next.text);
  assert.deepEqual(next.body.results.map((x) => x.itemId), [other], 'the newest one that is not hers');
  assert.equal((await Item.findById(hers).lean()).reviewRound, 0, 'hers: not sent');
  const byCd = await call('POST', '/reel-reviews/send', cd, { itemIds: [hers], reviewers: [sara.id] });
  assert.equal(byCd.body.sent, 1, byCd.text);
});

let zara;
let Z; // Zara's reel, reviewed in two rounds (v1, then v2)
await check('rounds: the reel\'s and the artist\'s averages take its LATEST round only; the results show each review\'s round and version', async () => {
  zara = await artistOnly('Zara');
  const B3 = await newWork('BK-93', [member(zara)]);
  Z = await addOn(B3, [{ id: String(zara._id), name: 'Zara' }], [{ employeeId: String(zara._id), part: 'makeup' }]);
  assert.equal((await call('POST', '/reel-reviews/send', cd, { itemIds: [Z], reviewers: [sam.id, sara.id] })).body.sent, 1);
  for (const who of [sam, sara]) assert.equal((await rate(Z, who, { overall: 2, parts: [{ part: 'makeup', stars: 2 }] })).status, 200);
  assert.equal((await call('GET', `/reel-reviews/results?artist=${zara._id}`, cd)).body.reels[0].average, 2);
  // a new file of it, sent again: round 2
  await Item.updateOne({ _id: Z }, { $set: { version: 2 } });
  const again = await call('POST', '/reel-reviews/send', cd, { itemIds: [Z], again: true, reviewers: [hema.id, acc.id] });
  assert.equal(again.body.results[0].round, 2, again.text);
  assert.deepEqual((await tasksOf(Z, { round: 2 })).map((t) => t.version), [2, 2]);
  assert.equal((await rate(Z, hema, { overall: 5, parts: [{ part: 'makeup', stars: 4 }] })).status, 200);
  assert.equal((await rate(Z, acc, { overall: 4, parts: [{ part: 'makeup', stars: 5 }] })).status, 200);
  const r = (await call('GET', `/reel-reviews/results?artist=${zara._id}`, cd)).body;
  const reel = r.reels.find((x) => x.itemId === Z);
  assert.deepEqual([reel.average, reel.round, reel.version], [4.5, 2, 2], 'round 2 only — not (2 + 2 + 5 + 4) / 4');
  assert.deepEqual(reel.reviews.map((x) => [x.reviewerName, x.round, x.version]).sort(), [['Ali Accounts', 2, 2], ['Hema HR', 2, 2], ['Sam Sales', 1, 1], ['Sara Sales', 1, 1]]);
  assert.deepEqual(r.people.map((p) => [p.name, p.average, p.reviews, p.byPart.makeup]), [['Zara', 4.5, 2, 4.5]]);
  assert.equal(r.total, 4, 'every review counted');
  assert.deepEqual((await teamReviewsOf([String(zara._id)], addDays(today, -1), today)).get(String(zara._id)).panel, { avg: 4.5, count: 2 });
  const mine = await panelReviewsOf(zara._id);
  assert.deepEqual([mine.average, mine.total, mine.panel.length], [4.5, 4, 4]);
  assert.deepEqual(mine.panel.map((x) => x.round).sort(), [1, 1, 2, 2]);
  // round 1's reviewers: their reviews stay as given, no longer theirs to change or to play
  const old = await rate(Z, sam, { overall: 5 });
  assert.equal(old.status, 409, old.text);
  assert.match(old.body.message, /sent for review again/);
  assert.equal((await call('GET', `/reel-reviews/tasks/${(await taskOf(Z, sam))._id}/media`, sam)).status, 409);
  assert.equal(await reviewerMayPlay(Z, sam.id), false);
  assert.equal((await call('GET', `/artist-portfolio/items/${(await taskOf(Z, sam))._id}/media`, sam)).status, 409, 'nor through the gallery\'s player');
  assert.equal((await call('GET', `/reel-reviews/tasks/${(await taskOf(Z, hema))._id}/media`, hema)).status, 200, 'round 2: still hers');
  assert.equal(await reviewerMayPlay(Z, hema.id), true);
  const done = (await call('GET', '/reel-reviews/mine?status=done', sam)).body.tasks.find((x) => x.status === 'done' && x.round === 1 && !x.editable);
  assert.ok(done, 'her list says it can no longer be changed');
});

await check('a change of credits never moves a review\'s stars; a done review changes only until its due time, never by one off the panel', async () => {
  const yara = await artistOnly('Yara');
  const re = await call('PUT', `/artist-portfolio/manage/items/${Z}/credits`, cd, { credits: [{ employeeId: String(yara._id), part: 'makeup' }] });
  assert.equal(re.status, 200, re.text);
  await settle();
  const edit = await rate(Z, hema, { overall: 5, parts: [{ part: 'makeup', stars: 3 }], comment: 'still hers' });
  assert.equal(edit.status, 200, edit.text);
  const kept = await taskOf(Z, hema);
  assert.deepEqual(kept.review.parts.map((x) => `${x.part}:${x.employeeId}:${x.stars}`), [`makeup:${zara._id}:3`], 'Zara\'s makeup — never moved to Yara');
  assert.deepEqual(kept.review.artistIds.map(String), [String(zara._id)]);
  const r = (await call('GET', `/reel-reviews/results?artist=${yara._id}`, cd)).body;
  assert.deepEqual([r.total, r.people.length], [0, 0], 'Yara has none of the reviews given before her');
  // past its due time: no longer
  await Task.updateOne({ _id: kept._id }, { $set: { dueAt: new Date(Date.now() - 1000) } });
  const late = await rate(Z, hema, { overall: 1 });
  assert.equal(late.status, 409, late.text);
  assert.match(late.body.message, /time to change/);
  assert.equal((await call('GET', `/reel-reviews/tasks/${kept._id}/media`, hema)).status, 409);
  // one left out of the panel: neither changes nor plays her done review
  assert.equal((await call('POST', '/reel-reviews/panel/exclude', cd, { userId: acc.id })).status, 200);
  const off = await rate(Z, acc, { overall: 1 });
  assert.equal(off.status, 403, off.text);
  assert.equal((await call('GET', `/reel-reviews/tasks/${(await taskOf(Z, acc))._id}/media`, acc)).status, 403);
  assert.equal(await reviewerMayPlay(Z, acc.id), false);
  assert.equal((await call('DELETE', `/reel-reviews/panel/exclude/${acc.id}`, cd)).status, 200);
  assert.equal((await taskOf(Z, acc)).review.overall, 4, 'what she gave stays');
});

await check('orphans: a reel out of the gallery, or whose work a head rejected, is not listed, counted, played, rated or sent — the sweep stops its reviews', async () => {
  const wafa = await artistOnly('Wafa');
  const B4 = await newWork('BK-94', [member(wafa)]);
  const team = [{ id: String(wafa._id), name: 'Wafa' }];
  const credit = [{ employeeId: String(wafa._id), part: 'makeup' }];
  const v = await addOn(B4, team, credit);
  const later = await addOn(B4, team, credit);
  assert.equal((await call('POST', '/reel-reviews/send', cd, { itemIds: [v], reviewers: [sam.id, mkt.id] })).body.sent, 1);
  const task = await taskOf(v, sam);
  const rejection = await M('PortfolioRejection').create({ bookingId: B4, artistId: wafa._id, state: 'rejected', reasons: ['look_finish'] });
  const list = await call('GET', '/reel-reviews/mine', sam);
  assert.ok(!list.body.tasks.some((x) => x.id === String(task._id)), 'not listed');
  const count = (await call('GET', '/reel-reviews/mine/count', sam)).body.open;
  assert.deepEqual([count, list.body.counts.open], [list.body.tasks.length, list.body.tasks.length], 'the badge counts what is listed');
  assert.equal((await call('GET', `/reel-reviews/tasks/${task._id}/media`, sam)).status, 409);
  assert.equal(await reviewerMayPlay(v, sam.id), false);
  assert.equal((await call('PUT', `/reel-reviews/tasks/${task._id}`, sam, { overall: 4 })).status, 409);
  const s2 = await call('POST', '/reel-reviews/send', cd, { itemIds: [later], reviewers: [sara.id] });
  assert.deepEqual([s2.body.sent, s2.body.results[0].reason], [0, 'Its work was rejected by a head — it can go once the work is accepted again.']);
  assert.equal((await Item.findById(later).lean()).reviewRound, 0, 'not stuck "Already sent"');
  await runReelReviewSweep();
  assert.deepEqual((await tasksOf(v)).map((t) => [t.status, t.cancelReason]), [['cancelled', 'not in the gallery'], ['cancelled', 'not in the gallery']]);
  await M('PortfolioRejection').deleteOne({ _id: rejection._id });
  // sent back while its stop was missed: the sweep stops it; a reel out of the gallery is never claimed for a round
  assert.equal((await call('POST', '/reel-reviews/send', cd, { itemIds: [later], reviewers: [sara.id] })).body.sent, 1);
  await Item.updateOne({ _id: later }, { $set: { status: 'returned' } });
  await runReelReviewSweep();
  assert.equal((await taskOf(later, sara)).status, 'cancelled');
  const back = await sendReelForReview(later, { source: 'manual', by: cd.user._id, again: true });
  assert.deepEqual([back.ok, (await Item.findById(later).lean()).reviewRound], [false, 1]);
  assert.equal(await cancelReelTasks('not-an-id', 'test'), 0, 'a failure is logged, never thrown');
});

await check('nobody to give it to, or a failure after the round was claimed: not sent, and the round is given back', async () => {
  const v = await addVideo();
  const none = await sendReelForReview(v, { source: 'manual', by: cd.user._id, reviewers: [nihala.id] });
  assert.deepEqual([none.ok, none.reason, 'round' in none], [false, 'None of the people chosen can review it.', false]);
  assert.equal((await Item.findById(v).lean()).reviewRound, 0);
  const Dept = M('Department');
  const find = Dept.find;
  Dept.find = () => {
    throw new Error('the database went away');
  };
  let crashed;
  try {
    crashed = await sendReelForReview(v, { source: 'manual', by: cd.user._id });
  } finally {
    Dept.find = find;
  }
  assert.deepEqual([crashed.ok, crashed.reason], [false, 'It could not be sent just now — try again.']);
  assert.equal((await Item.findById(v).lean()).reviewRound, 0, 'not stuck "Already sent"');
  const ok = await call('POST', '/reel-reviews/send', cd, { itemIds: [v], reviewers: [sam.id, sara.id, nihala.id] });
  assert.deepEqual([ok.body.sent, ok.body.short, ok.body.results[0].short], [1, 0, 0], 'refused ones are said, not short');
  await call('PUT', '/reel-reviews/panel/settings', cd, { perReel: 7, pickFrom: ['sales'] });
  const few = await call('POST', '/reel-reviews/send', cd, { itemIds: [await addVideo()] });
  assert.deepEqual([few.body.reviews, few.body.short], [2, 5], 'Sales has two: 5 fewer than asked');
  await call('PUT', '/reel-reviews/panel/settings', cd, { pickFrom: [] });
});

await check('a round that ends because its last open review stopped (not replaced) still tells the artists — once', async () => {
  const v = await addVideo();
  await call('POST', '/reel-reviews/send', cd, { itemIds: [v], reviewers: [sam.id, hema.id] });
  assert.equal((await rate(v, sam, { overall: 4 })).status, 200);
  const before = await Notification.countDocuments({ type: 'reel_reviewed', recipient: nihala.user._id });
  await Task.updateOne({ itemId: v, reviewer: hema.user._id }, { $set: { source: 'reassign' } }); // a replacement is never replaced
  assert.equal((await call('POST', '/reel-reviews/panel/pause', cd, { userId: hema.id, until: addDays(today, 2) })).status, 200);
  assert.equal((await taskOf(v, hema)).status, 'cancelled');
  assert.equal(await Notification.countDocuments({ type: 'reel_reviewed', recipient: nihala.user._id }), before + 1, 'told');
  await runReelReviewSweep();
  assert.equal(await Notification.countDocuments({ type: 'reel_reviewed', recipient: nihala.user._id }), before + 1, 'once');
  await call('DELETE', `/reel-reviews/panel/pause/${hema.id}`, cd);
});

console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) console.log(`FAILED:\n${failures.map((f) => ` - ${f}`).join('\n')}`);
server.close();
await mongoose.disconnect();
process.exit(failures.length ? 1 : 0);
