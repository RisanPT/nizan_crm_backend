// End-to-end check of MY TRAINING (the artist's own trainings) and of the NOTICE sent when a training is assigned — against a THROWAWAY
// local MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run against anything else and drops its database first):
//
//   mkdir -p /tmp/lead-e2e && mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/lead-e2e --fork --logpath /tmp/lead-e2e/log
//   node tests/e2e/my-training.e2e.mjs
//
// HR assigns a training from a rejected video → the artist (and the trainer) are told, once each, with a link to My Training; the artist
// sees it there: when, with whom, the course outline and the video that was rejected. A learning path tells each trainee once. Nobody
// sees anyone else's trainings, nor a rejected work they were not on.
//
// SAFETY: config/cloudinary.js reads the real .env (override). It is REPLACED below by an in-memory stand-in before anything loads, so the
// real routes (routes/lmsRoutes.js) can be mounted; the test checks the stand-in is what loaded and that no secret is set.
import { registerHooks } from 'node:module';

const STUB =
  'data:text/javascript,' +
  encodeURIComponent(
    "export const __stub = true; const no = () => { throw new Error('no Cloudinary in tests'); }; export const cloudinary = { config() {}, uploader: { upload: no, upload_stream: no, destroy: no }, url: () => '' }; export const upload = {}; export const uploadDoc = {};",
  );
registerHooks({
  resolve(specifier, context, next) {
    const r = next(specifier, context);
    return r.url.endsWith('/config/cloudinary.js') ? { url: STUB, shortCircuit: true } : r;
  },
});

const assert = (await import('node:assert/strict')).default;
const { readdirSync } = await import('node:fs');
const express = (await import('express')).default;
const jwt = (await import('jsonwebtoken')).default;
const mongoose = (await import('mongoose')).default;

process.env.JWT_SECRET = 'e2e-secret';
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'META_APP_SECRET', 'META_ACCESS_TOKEN', 'META_SYSTEM_TOKEN', 'DROPBOX_ACCESS_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN', 'DROPBOX_API_URL', 'DROPBOX_CONTENT_URL', 'DROPBOX_TOKEN_URL', 'DROPBOX_ROOT', 'PORTFOLIO_REMINDERS', 'VIDEO_THUMBS']) {
  process.env[k] = '';
}
process.env.VIDEO_THUMBS = 'off';
process.env.MEDIA_DIRECT = 'off';
await mongoose.connect('mongodb://127.0.0.1:27099/my_training_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const M = (n) => mongoose.model(n);
const [User, Employee, Item, Training, Course, Booking, Notification, LearningPath, Orientation] = ['User', 'Employee', 'PortfolioItem', 'TrainingAssignment', 'Course', 'Booking', 'Notification', 'LearningPath', 'OrientationAssignment'].map(M);
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
await import(new URL('utils/asyncErrors.js', root));
const { addDays, todayIst } = await import(new URL('utils/istDate.js', root));
const lmsRoutes = await imp('routes/lmsRoutes.js');
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
const noSecrets = async () => {
  assert.equal((await import(new URL('config/cloudinary.js', root))).__stub, true, 'SAFETY: the real config/cloudinary.js loaded');
  assert.equal(process.env.CLOUDINARY_API_SECRET, '', 'SAFETY: no Cloudinary secret may be set');
  assert.equal(process.env.DROPBOX_ACCESS_TOKEN, '', 'SAFETY: the real Dropbox must not be reachable');
  assert.equal(process.env.JWT_SECRET, 'e2e-secret', 'SAFETY: no .env was read');
};
await noSecrets();

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/lms', lmsRoutes);
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api`;
const call = async (path, who, { method = 'GET', body } = {}) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(who ? { authorization: `Bearer ${who.token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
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
const person = (name, { department = 'Artist', artistRole = 'artist' } = {}) => Employee.create({ name, department, artistRole });
const login = async (name, role, { department = 'Artist', artistRole = 'artist', emp = true } = {}) => {
  n += 1;
  const e = emp ? await person(name, { department, artistRole }) : null;
  const user = await User.create({ name, email: `u${n}@e2e.test`, password: 'secret123', role, ...(e ? { employeeId: e._id } : {}) });
  return { emp: e, user, id: e ? String(e._id) : '', token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};

const hr = await login('Hema HR', 'hr', { department: 'HR', artistRole: 'staff' });
const admin = await login('Adil Admin', 'admin', { department: 'Admin', artistRole: 'staff' });
const nihala = await login('Nihala P T', 'artist');
const safa = await login('Safa', 'artist', { artistRole: 'assistant' });
const hasna = await login('Hasna', 'artist_head');
const rinu = await login('Rinu', 'artist'); // another artist, on none of these works
const noEmp = await login('Desk login', 'sales', { emp: false });
const noLogin = await person('Anu (no login yet)');

const today = todayIst();
const day = (k) => addDays(today, k);
const reels = await Course.create({
  title: 'Reels editing',
  subject: 'Editing',
  description: 'Cut to the beat, warm but true colour.',
  level: 'Beginner',
  durationText: '2h',
  presentationUrl: 'https://res.cloudinary.com/test/raw/upload/deck.pdf',
  modules: [
    { title: 'Colour', duration: '20m', videoUrl: 'https://www.dropbox.com/scl/fi/colour.mp4?rlkey=secret' },
    { title: 'Cuts on the beat', duration: '30m' },
  ],
});
const base2 = await Course.create({ title: 'Flawless Base', subject: 'Face Makeup' });
const lighting = await Course.create({ title: 'Lighting for reels', subject: 'Shooting' });
const B1 = (await Booking.collection.insertOne({ status: 'confirmed', bookingItems: [], bookingNumber: 'BK-2425', customerName: 'Riya Menon', selectedDates: [day(-3)] })).insertedId;
const video = await Item.create({
  title: 'Bridal reel',
  link: 'https://www.dropbox.com/scl/fi/work3.mp4?rlkey=x',
  fileUrl: 'https://www.dropbox.com/scl/fi/work3.mp4?rlkey=x&raw=1',
  fileName: 'work3.mp4',
  mediaType: 'video',
  contentType: 'video',
  bookingId: B1,
  artistIds: [nihala.emp._id, safa.emp._id],
  publishedDate: new Date(),
  status: 'rejected',
  rejection: { reasons: ['editing'], note: 'Colour too warm, cuts off the beat', at: new Date(), byName: 'Cyra CD' },
});
const published = await Item.create({
  title: 'A good one',
  link: 'https://www.dropbox.com/scl/fi/ok.mp4?rlkey=x',
  fileUrl: 'https://www.dropbox.com/scl/fi/ok.mp4?rlkey=x&raw=1',
  fileName: 'ok.mp4',
  mediaType: 'video',
  contentType: 'video',
  bookingId: B1,
  artistIds: [nihala.emp._id],
  publishedDate: new Date(),
  status: 'published',
});

const noticesFor = (who) => Notification.find({ recipient: who.user._id, type: 'training_assigned' }).sort({ createdAt: 1 }).lean();
const note = 'For the rejected video of Riya Menon (#BK-2425): Editing (colour, cuts, music)';

console.log('My Training — e2e');

await check('HR assigns from the rejected video: the artist is told what, when, with whom and why — linked to My Training', async () => {
  const r = await call('/lms/training', hr, {
    method: 'POST',
    body: { courseId: String(reels._id), trainerId: hasna.id, traineeIds: [nihala.id], date: day(2), time: '10:00', notes: note, portfolioItemId: String(video._id) },
  });
  assert.equal(r.status, 201, r.text);
  assert.equal(String(r.body.rows[0].portfolioItemId), String(video._id));
  const [mine, ...more] = await noticesFor(nihala);
  assert.equal(more.length, 0, 'one notice');
  assert.equal(mine.title, 'New training: Reels editing');
  assert.ok(mine.body.startsWith(`${Number(day(2).slice(8))} `), mine.body);
  assert.ok(mine.body.includes('at 10:00 AM · Trainer Hasna · For the rejected video of Riya Menon'), mine.body);
  assert.equal(mine.link, '/hr/my-training');
  assert.equal(String(mine.createdBy), String(hr.user._id));
});

await check('the trainer is told whom and when; HR (who did it) and the admins get no copy; nobody else hears of it', async () => {
  const [t] = await noticesFor(hasna);
  assert.equal(t.title, 'You are the trainer: Reels editing');
  assert.ok(t.body.startsWith('For Nihala P T · '), t.body);
  assert.equal((await noticesFor(hr)).length, 0);
  assert.equal((await noticesFor(admin)).length, 0);
  assert.equal((await noticesFor(rinu)).length, 0);
  assert.equal((await noticesFor(safa)).length, 0);
});

await check('the training is on her My Training: when, trainer, step, the course outline (no file links) and the rejected video', async () => {
  const r = await call('/lms/training/mine', nihala);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.linked, true);
  assert.deepEqual(r.body.counts, { open: 1, done: 0, giving: 0, orientations: 0 });
  const [t] = r.body.taking.open;
  assert.equal(t.courseTitle, 'Reels editing');
  assert.equal(t.day, day(2));
  assert.equal(t.timeText, '10:00 AM');
  assert.equal(t.when, 'upcoming');
  assert.equal(t.trainerName, 'Hasna');
  assert.equal(t.statusLabel, 'Assigned');
  assert.equal(t.step, 0);
  assert.equal(t.notes, note);
  assert.deepEqual(t.course.modules.map((m) => [m.title, m.hasVideo]), [['Colour', true], ['Cuts on the beat', false]]);
  assert.equal(t.course.hasPresentation, true);
  assert.ok(!r.text.includes('rlkey=secret') && !r.text.includes('deck.pdf'), 'no course file links');
  assert.equal(t.work.id, String(video._id));
  assert.equal(t.work.mediaType, 'video');
  assert.equal(t.work.link, '', 'her rejected work, only inside the app — no Dropbox link');
  assert.equal(t.work.rejection.note, 'Colour too warm, cuts off the beat');
  assert.deepEqual(t.work.rejection.reasons.map((x) => x.key), ['editing']);
  assert.deepEqual(t.work.work, { bookingId: String(B1), bookingNumber: 'BK-2425', client: 'Riya Menon', day: t.work.work.day });
});

await check('the trainer sees it under the trainings she gives (whom and when — not the trainee’s rejected work)', async () => {
  const r = await call('/lms/training/mine', hasna);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.counts, { open: 0, done: 0, giving: 1, orientations: 0 });
  assert.equal(r.body.giving[0].traineeName, 'Nihala P T');
  assert.equal(r.body.giving[0].work, null);
});

await check('a rejected work that is not a rejected one (or not there) is refused; nothing is assigned, nobody is told', async () => {
  const before = await Training.countDocuments();
  for (const portfolioItemId of [String(published._id), String(new mongoose.Types.ObjectId()), 'nope']) {
    const r = await call('/lms/training', hr, { method: 'POST', body: { courseId: String(base2._id), trainerId: hasna.id, traineeIds: [safa.id], date: day(3), portfolioItemId } });
    assert.equal(r.status, 400, `${portfolioItemId}: ${r.text}`);
    assert.equal(r.body.message, 'That rejected photo or video was not found');
  }
  assert.equal(await Training.countDocuments(), before);
  assert.equal((await noticesFor(safa)).length, 0);
});

await check('one course for several people: each is told once; someone with no login yet is skipped without a fuss', async () => {
  const r = await call('/lms/training', hr, {
    method: 'POST',
    body: { courseId: String(base2._id), trainerId: hasna.id, traineeIds: [safa.id, rinu.id, String(noLogin._id)], date: day(5), time: '14:30', portfolioItemId: String(video._id) },
  });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.rows.length, 3);
  const [s] = await noticesFor(safa);
  assert.equal(s.title, 'New training: Flawless Base');
  assert.ok(s.body.includes('at 2:30 PM · Trainer Hasna'), s.body);
  assert.equal((await noticesFor(rinu)).length, 1);
  const trainer = await noticesFor(hasna);
  assert.equal(trainer.length, 2, 'one more for the trainer — not three');
  assert.equal(trainer[1].body.split(' · ')[0], 'For Safa, Rinu, Anu (no login yet)');
});

await check('a rejected work is shown only to someone who was on it (Rinu was not — her training shows no video)', async () => {
  const safaMine = await call('/lms/training/mine', safa);
  assert.equal(safaMine.body.taking.open[0].work.id, String(video._id), 'the assistant was on it');
  const rinuMine = await call('/lms/training/mine', rinu);
  assert.equal(rinuMine.body.taking.open.length, 1);
  assert.equal(rinuMine.body.taking.open[0].work, null);
  assert.ok(!rinuMine.text.includes('work3.mp4'), 'nothing of that work');
});

await check('a learning path: each trainee hears ONCE (the path, from its first day), the trainer once', async () => {
  const path = await LearningPath.create({ title: 'Bridal basics', courseIds: [reels._id, base2._id, lighting._id] });
  const before = (await noticesFor(rinu)).length;
  const r = await call(`/lms/paths/${path._id}/assign`, hr, { method: 'POST', body: { traineeIds: [rinu.id], trainerId: hasna.id, date: day(7), time: '11:00' } });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.rows.length, 3);
  const mine = await noticesFor(rinu);
  assert.equal(mine.length, before + 1);
  assert.equal(mine.at(-1).title, '3 trainings assigned: Bridal basics');
  assert.ok(mine.at(-1).body.endsWith('Reels editing, Flawless Base, Lighting for reels'), mine.at(-1).body);
  assert.equal((await noticesFor(hasna)).length, 3);
});

await check('done trainings move to Done (latest first); one whose day has gone by stays to do, soonest first', async () => {
  const [row] = await Training.find({ traineeId: nihala.emp._id }).lean();
  await Training.updateOne({ _id: row._id }, { status: 'approved', approvedAt: new Date(), approvedByName: 'Hasna' });
  await Training.create({ courseId: lighting._id, courseTitle: 'Lighting for reels', trainerId: hasna.emp._id, trainerName: 'Hasna', traineeId: nihala.emp._id, traineeName: 'Nihala P T', date: new Date(`${day(-2)}T00:00:00Z`), time: '09:00', status: 'in_training' });
  await Training.create({ courseId: base2._id, courseTitle: 'Flawless Base', trainerId: hasna.emp._id, trainerName: 'Hasna', traineeId: nihala.emp._id, traineeName: 'Nihala P T', date: new Date(`${day(9)}T00:00:00Z`), time: '' });
  const r = await call('/lms/training/mine', nihala);
  assert.deepEqual(r.body.counts, { open: 2, done: 1, giving: 0, orientations: 0 });
  assert.deepEqual(r.body.taking.open.map((t) => [t.courseTitle, t.when]), [['Lighting for reels', 'past'], ['Flawless Base', 'upcoming']]);
  assert.equal(r.body.taking.done[0].approvedByName, 'Hasna');
  assert.equal(r.body.taking.done[0].approvedDay, today);
});

await check('only ever your own: another artist sees none of hers; a login with no employee record gets an empty, "not linked" answer', async () => {
  const r = await call('/lms/training/mine', rinu);
  assert.ok(!r.text.includes('Nihala P T') || r.body.taking.open.every((t) => t.traineeName === 'Rinu'), 'not hers');
  assert.ok(r.body.taking.open.every((t) => t.traineeId === rinu.id));
  const none = await call('/lms/training/mine', noEmp);
  assert.equal(none.status, 200, none.text);
  assert.deepEqual(none.body, { linked: false, today: '', taking: { open: [], done: [] }, giving: [], orientations: [], counts: { open: 0, done: 0, giving: 0, orientations: 0 } });
  assert.equal((await call('/lms/training/mine', null)).status, 401);
});

await check('only a training HR assigns is notified: an admin or the Artist Head may assign one (it is on My Training) but nobody is told; an HR-department manager is HR', async () => {
  const total = async () => Notification.countDocuments({ type: 'training_assigned' });
  const before = await total();
  const safaOpen = (await call('/lms/training/mine', safa)).body.taking.open.length;
  const byAdmin = await call('/lms/training', admin, { method: 'POST', body: { courseId: String(reels._id), trainerId: hasna.id, traineeIds: [safa.id], date: day(9), time: '10:00' } });
  assert.equal(byAdmin.status, 201, byAdmin.text);
  const byHead = await call('/lms/training', hasna, { method: 'POST', body: { courseId: String(lighting._id), trainerId: hasna.id, traineeIds: [safa.id], date: day(10) } });
  assert.equal(byHead.status, 201, byHead.text);
  const viaPath = await LearningPath.create({ title: 'Head path', courseIds: [reels._id] });
  const pathByHead = await call(`/lms/paths/${viaPath._id}/assign`, hasna, { method: 'POST', body: { traineeIds: [safa.id], trainerId: hasna.id, date: day(11) } });
  assert.equal(pathByHead.status, 201, pathByHead.text);
  assert.equal(await total(), before, 'not HR → no notice to the trainee or the trainer');
  assert.equal((await call('/lms/training/mine', safa)).body.taking.open.length, safaOpen + 3, 'the trainings are there all the same');
  const hrManager = await login('Huda (HR manager)', 'manager', { department: 'HR', artistRole: 'staff' });
  const byHrDept = await call('/lms/training', hrManager, { method: 'POST', body: { courseId: String(base2._id), trainerId: hasna.id, traineeIds: [safa.id], date: day(12) } });
  assert.equal(byHrDept.status, 201, byHrDept.text);
  assert.equal(await total(), before + 2, 'HR department → the trainee and the trainer are told');
  assert.equal((await noticesFor(safa)).at(-1).title, 'New training: Flawless Base');
});

await check('an artist may not assign trainings (nothing is made, nobody is told)', async () => {
  const before = await Notification.countDocuments();
  const r = await call('/lms/training', nihala, { method: 'POST', body: { courseId: String(reels._id), trainerId: hasna.id, traineeIds: [safa.id], date: day(2) } });
  assert.equal(r.status, 403, r.text);
  assert.equal(await Notification.countDocuments(), before);
});

// ── A new joiner's training, run by a senior artist (2026-12-08): the trainer starts it, adds result photos and submits it from My
// Training; HR or the Artist Head approves or sends it back — never the trainer; HR hears of each submit, the artists of nothing more.
const fathima = await login('Fathima (senior artist)', 'artist');
const neha = await login('Neha (new joiner)', 'artist');
const submitted = (who) => Notification.find({ recipient: who.user._id, type: 'training_submitted' }).sort({ createdAt: 1 }).lean();
const photo = (k) => ({ url: `https://res.cloudinary.com/test/image/upload/lms/results/p${k}.jpg`, uploadedAt: new Date(), byName: 'Fathima (senior artist)' });
let session;

await check('a new joiner’s training is on the trainer’s My Training; she starts it; Submit needs a result photo first', async () => {
  const r = await call('/lms/training', hr, { method: 'POST', body: { courseId: String(base2._id), trainerId: fathima.id, traineeIds: [neha.id], date: today, time: '10:00', notes: 'Week 1 practical' } });
  assert.equal(r.status, 201, r.text);
  session = String(r.body.rows[0]._id);
  const giving = (await call('/lms/training/mine', fathima)).body.giving;
  assert.deepEqual(giving.map((t) => [t.id, t.traineeName, t.statusLabel]), [[session, 'Neha (new joiner)', 'Assigned']]);
  const start = await call(`/lms/training/${session}/advance`, fathima, { method: 'POST' });
  assert.equal(start.status, 200, start.text);
  assert.equal(start.body.status, 'in_training');
  const early = await call(`/lms/training/${session}/advance`, fathima, { method: 'POST' });
  assert.equal(early.status, 400, early.text);
  assert.equal(early.body.message, 'Upload at least one result photo first');
  assert.equal((await Training.findById(session).lean()).status, 'in_training');
});

await check('another artist may not run her session; the trainer may not delete it', async () => {
  for (const who of [rinu, neha]) {
    const r = await call(`/lms/training/${session}/advance`, who, { method: 'POST' });
    assert.equal(r.status, 403, `${who.user.name}: ${r.text}`);
  }
  const del = await call(`/lms/training/${session}`, fathima, { method: 'DELETE' });
  assert.equal(del.status, 403, del.text);
  assert.ok(await Training.exists({ _id: session }));
});

await check('with a photo she submits it → HR (each HR login) is told “Training to approve”, linked to the assignments; no artist, no admin', async () => {
  const artistsBefore = await Notification.countDocuments({ recipient: { $in: [fathima, neha, hasna, nihala].map((p) => p.user._id) } });
  await Training.updateOne({ _id: session }, { $push: { photos: photo(1) } });
  const r = await call(`/lms/training/${session}/advance`, fathima, { method: 'POST' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.status, 'submitted');
  const [mine, ...more] = await submitted(hr);
  assert.equal(more.length, 0, 'one notice');
  assert.equal(mine.title, 'Training to approve: Neha (new joiner)');
  assert.ok(mine.body.startsWith('Flawless Base — submitted by Fathima (senior artist) · '), mine.body);
  assert.ok(mine.body.includes('at 10:00 AM · 1 result photo · Approve it or send it back'), mine.body);
  assert.equal(mine.link, '/hr/lms?tab=assignments');
  assert.equal(String(mine.createdBy), String(fathima.user._id));
  const hrManager = await User.findOne({ name: 'Huda (HR manager)' }).lean();
  assert.equal((await Notification.countDocuments({ recipient: hrManager._id, type: 'training_submitted' })), 1, 'the HR-department manager too');
  assert.equal(await Notification.countDocuments({ recipient: { $in: [fathima, neha, hasna, nihala].map((p) => p.user._id) } }), artistsBefore, 'no artist is told');
  assert.equal((await submitted(admin)).length, 0, 'no admin copy');
  assert.equal((await call('/lms/training/mine', fathima)).body.giving[0].statusLabel, 'Submitted');
});

await check('the trainer may not approve her own session, nor send it back', async () => {
  const ok = await call(`/lms/training/${session}/advance`, fathima, { method: 'POST' });
  assert.equal(ok.status, 403, ok.text);
  assert.equal(ok.body.message, 'HR or the Artist Head approves a training — never the trainer of that session');
  const back = await call(`/lms/training/${session}/reopen`, fathima, { method: 'POST' });
  assert.equal(back.status, 403, back.text);
  assert.equal((await Training.findById(session).lean()).status, 'submitted');
});

await check('HR sends it back; she re-submits (HR told again); the Artist Head approves → done on the new joiner’s My Training', async () => {
  const back = await call(`/lms/training/${session}/reopen`, hr, { method: 'POST' });
  assert.equal(back.status, 200, back.text);
  assert.equal(back.body.status, 'in_training');
  await Training.updateOne({ _id: session }, { $push: { photos: photo(2) } });
  const again = await call(`/lms/training/${session}/advance`, fathima, { method: 'POST' });
  assert.equal(again.status, 200, again.text);
  const notes = await submitted(hr);
  assert.equal(notes.length, 2);
  assert.ok(notes[1].body.includes('2 result photos'), notes[1].body);
  const ok = await call(`/lms/training/${session}/advance`, hasna, { method: 'POST' });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.status, 'approved');
  assert.equal(ok.body.approvedByName, 'Hasna');
  assert.equal((await submitted(hasna)).length, 0, 'approving tells nobody');
  const hers = (await call('/lms/training/mine', neha)).body;
  assert.deepEqual(hers.taking.done.map((t) => [t.courseTitle, t.approvedByName]), [['Flawless Base', 'Hasna']]);
  assert.equal((await call('/lms/training/mine', fathima)).body.giving.length, 0, 'approved — off the trainer’s list');
});

await check('when the Artist Head is herself the trainer, she runs the session but HR approves it', async () => {
  const row = await Training.findOne({ trainerId: hasna.emp._id, traineeId: safa.emp._id, status: 'assigned' });
  await Training.updateOne({ _id: row._id }, { status: 'in_training', $push: { photos: photo(3) } });
  const sub = await call(`/lms/training/${row._id}/advance`, hasna, { method: 'POST' });
  assert.equal(sub.status, 200, sub.text);
  assert.equal((await submitted(hasna)).length, 0, 'she is not told of her own submit');
  const own = await call(`/lms/training/${row._id}/advance`, hasna, { method: 'POST' });
  assert.equal(own.status, 403, own.text);
  const byHr = await call(`/lms/training/${row._id}/advance`, hr, { method: 'POST' });
  assert.equal(byHr.status, 200, byHr.text);
  assert.equal(byHr.body.approvedByName, 'Hema HR');
});

await check('the new joiner sees her orientation plan day by day (read-only); nobody else sees it', async () => {
  const start = new Date(`${day(-1)}T04:00:00Z`);
  await Orientation.create({
    employeeId: neha.emp._id,
    employeeName: 'Neha (new joiner)',
    roleTitle: 'Makeup Artist',
    department: 'Artist',
    trainerName: 'Fathima (senior artist)',
    startDate: start,
    currentDay: 2,
    totalDays: 3,
    days: [
      { dayNumber: 3, title: 'Bridal look', topics: ['Base', 'Eyes'] },
      { dayNumber: 1, title: 'Welcome & kit', objective: 'Know the team', signedOff: true, signedOffBy: 'Hema HR', signedOffAt: start, sessions: [{ time: '10:00', activity: 'Kit check', facilitator: 'Fathima' }] },
      { dayNumber: 2, title: 'Skin prep', topics: ['Cleanse', 'Prime'], notes: 'Bring your brushes' },
    ],
  });
  const r = await call('/lms/training/mine', neha);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.counts.orientations, 1);
  const [o] = r.body.orientations;
  assert.equal(o.roleTitle, 'Makeup Artist');
  assert.equal(o.trainerName, 'Fathima (senior artist)');
  assert.equal(o.startDay, day(-1));
  assert.deepEqual([o.currentDay, o.totalDays, o.signedDays, o.done], [2, 3, 1, false]);
  assert.deepEqual(o.days.map((d) => [d.dayNumber, d.title, d.state]), [[1, 'Welcome & kit', 'signed'], [2, 'Skin prep', 'current'], [3, 'Bridal look', 'upcoming']]);
  assert.equal(o.days[0].signedOffBy, 'Hema HR');
  assert.deepEqual(o.days[0].sessions, [{ time: '10:00', activity: 'Kit check', facilitator: 'Fathima' }]);
  assert.equal(o.days[1].notes, 'Bring your brushes');
  for (const who of [fathima, rinu, hasna]) {
    const other = await call('/lms/training/mine', who);
    assert.deepEqual(other.body.orientations, [], `${who.user.name} sees no one else’s orientation`);
  }
});

await noSecrets();
server.close();
await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
