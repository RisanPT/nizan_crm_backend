// End-to-end check of HRMS → ARTIST TRAINING (the photos / videos rejected for training, the artists and assistants on them) — against
// a THROWAWAY local MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run against anything else and drops its database first):
//
//   mkdir -p /tmp/lead-e2e && mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/lead-e2e --fork --logpath /tmp/lead-e2e/log
//   node tests/e2e/artist-training.e2e.mjs
//
// A video kept out of the gallery as Rejected shows with the artist AND the assistant on that work, their details and whether each has
// had a training since; the filters; one person's page; HR, the Artist Head and the artists' department head see it (the others are
// refused); HR plays the rejected video and nothing else of the gallery.
//
// NOTE: routes/lmsRoutes.js is NOT mounted here — it loads config/cloudinary.js, which reads the real .env (override). The two handlers
// are mounted on their own, behind the same middleware; training records are written straight to the database.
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
process.env.MEDIA_DIRECT = 'off';
await mongoose.connect('mongodb://127.0.0.1:27099/artist_training_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const M = (n) => mongoose.model(n);
const [User, Employee, Item, Training, Course, Booking, Department] = ['User', 'Employee', 'PortfolioItem', 'TrainingAssignment', 'Course', 'Booking', 'Department'].map(M);
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
const { protect, attachRolePermissions } = await import(new URL('middleware/authMiddleware.js', root));
const { getArtistTraining, getArtistTrainingPerson } = await import(new URL('controllers/artistTrainingController.js', root));
await import(new URL('utils/asyncErrors.js', root));
const { addDays, todayIst } = await import(new URL('utils/istDate.js', root));
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
const noSecrets = () => {
  assert.equal(process.env.CLOUDINARY_API_SECRET, '', 'SAFETY: config/cloudinary.js must not have been loaded');
  assert.equal(process.env.DROPBOX_ACCESS_TOKEN, '', 'SAFETY: the real Dropbox must not be reachable');
};
noSecrets();

const { portfolioLinkGuard } = await import(new URL('middleware/portfolioLinkGuard.js', root));
// as routes/lmsRoutes.js mounts them
const lms = express.Router();
lms.use(protect, attachRolePermissions);
lms.get('/artist-training', portfolioLinkGuard, getArtistTraining);
lms.get('/artist-training/person/:employeeId', portfolioLinkGuard, getArtistTrainingPerson);
const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/lms', lms);
app.use('/api/artist-portfolio', await imp('routes/artistPortfolioRoutes.js'));
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api`;
const call = async (path, who) => {
  const res = await fetch(`${base}${path}`, { headers: who ? { authorization: `Bearer ${who.token}` } : {} });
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
const person = (name, { department = 'Artist', artistRole = 'artist', phone = '' } = {}) => Employee.create({ name, department, artistRole, phone });
const login = async (name, role, { emp = null, department = 'Artist', artistRole = 'artist', extra = {} } = {}) => {
  n += 1;
  const e = emp ?? (await person(name, { department, artistRole }));
  const user = await User.create({ name, email: `u${n}@e2e.test`, password: 'secret123', role, employeeId: e._id, ...extra });
  return { emp: e, user, id: String(e._id), token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};

const nihala = await person('Nihala P T', { phone: '9000000001' });
const anu = await person('Anu', { artistRole: 'assistant', phone: '9000000002' });
const fida = await person('Fida');
const hr = await login('Hema HR', 'hr', { department: 'HR', artistRole: 'staff' });
const head = await login('Hasna Head', 'artist_head');
const artistDeptHead = await login('Shifa Lead', 'artist', { extra: { isDepartmentHead: true } });
const salesHead = await login('Sanu Sales', 'sales', { department: 'Sales', artistRole: 'staff', extra: { isDepartmentHead: true } });
const plain = await login('Rinu', 'artist');
const mkt = await login('Meera', 'marketing_admin', { department: 'Marketing', artistRole: 'staff' });
await Department.create({ key: 'artist', name: 'Artist', division: 'creative', head: artistDeptHead.emp._id });
await Department.create({ key: 'sales', name: 'Sales', division: 'administrative', head: salesHead.emp._id });

const today = todayIst();
const raw = async (doc) => (await Booking.collection.insertOne({ status: 'confirmed', bookingItems: [], ...doc })).insertedId;
const B1 = await raw({ bookingNumber: 'BK-1', customerName: 'Amina K', service: 'Bridal Makeup', selectedDates: [addDays(today, -10)] });
const B2 = await raw({ bookingNumber: 'BK-2', customerName: 'Fathima Z', service: 'Party Makeup', selectedDates: [addDays(today, -6)] });
let k = 0;
const ago = (days, hour = 6) => new Date(`${addDays(today, -days)}T0${hour}:30:00Z`);
const item = async (bookingId, people, { type = 'video', status = 'rejected', reasons = ['look_finish'], note = '', daysAgo = 5 } = {}) => {
  k += 1;
  const ext = type === 'video' ? 'mp4' : 'jpg';
  return (
    await Item.create({
      title: `Work ${k}`,
      link: `https://www.dropbox.com/scl/fi/w${k}.${ext}?rlkey=x`,
      fileUrl: `https://www.dropbox.com/scl/fi/w${k}.${ext}?rlkey=x&raw=1`,
      fileName: `w${k}.${ext}`,
      mediaType: type,
      contentType: type,
      bookingId,
      artistIds: people.map((p) => p._id),
      publishedDate: ago(daysAgo + 1),
      status,
      ...(status === 'rejected' ? { rejection: { reasons, note, at: ago(daysAgo), byName: 'Cyra CD' } } : {}),
    })
  )._id;
};
const V1 = await item(B1, [nihala, anu], { note: 'Base patchy, lips uneven', daysAgo: 5 });
const P1 = await item(B2, [fida], { type: 'image', reasons: ['editing', 'quality'], daysAgo: 3 });
const PUB = await item(B1, [nihala, anu], { status: 'published' });
await item(B1, [nihala], { status: 'removed' });
const OLD = await item(B2, [nihala], { daysAgo: 200 });
const flawless = await Course.create({ title: 'Flawless Base', subject: 'Makeup', active: true });
await Course.create({ title: 'Reels editing', subject: 'Video', active: true });
await Course.create({ title: 'Accounts basics', active: true });
const train = (who, status, createdAt, extra = {}) =>
  Training.collection.insertOne({ courseId: flawless._id, courseTitle: 'Flawless Base', trainerId: head.emp._id, trainerName: 'Hasna Head', traineeId: who._id, traineeName: who.name, date: createdAt, time: '10:00', status, notes: '', createdAt, updatedAt: createdAt, ...extra });
await train(nihala, 'approved', ago(20), { approvedAt: ago(19) }); // before the rejection: not for it
await train(anu, 'assigned', ago(2)); // after it: Anu is being trained

console.log('Who may open it');
await check('HR, the Artist Head and a department head open it; an artist and Marketing are refused; nobody signed out', async () => {
  assert.equal((await call('/lms/artist-training')).status, 401);
  for (const who of [plain, mkt]) {
    const r = await call('/lms/artist-training', who);
    assert.equal(r.status, 403, r.text);
    assert.match(r.body.message, /Artist Training is for HR/);
  }
  for (const who of [hr, head, artistDeptHead, salesHead]) assert.equal((await call('/lms/artist-training', who)).status, 200);
});
await check("a department head sees only their own people's rejected work", async () => {
  assert.equal((await call('/lms/artist-training', salesHead)).body.total, 0, 'no sales person on a rejected work');
  const r = await call('/lms/artist-training', artistDeptHead);
  assert.deepEqual(r.body.items.map((i) => i.id).sort(), [String(V1), String(P1)].sort());
});

console.log('\nThe rejected videos, the artist and the assistant on each');
await check('the period\'s rejected photos / videos, newest first; never a published, removed or older one', async () => {
  const r = await call('/lms/artist-training', hr);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.items.map((i) => i.id), [String(P1), String(V1)]);
  assert.equal(r.body.total, 2);
  assert.ok(!r.body.items.some((i) => [String(PUB), String(OLD)].includes(i.id)));
  assert.equal(r.body.from, addDays(today, -89));
  assert.equal(r.body.to, today);
  noSecrets();
});
await check('each shows the video, why it was rejected, the work, and the artist AND the assistant with their details', async () => {
  const r = await call('/lms/artist-training', hr);
  const v = r.body.items.find((i) => i.id === String(V1));
  assert.equal(v.mediaType, 'video');
  assert.equal(v.status, 'rejected');
  assert.deepEqual(v.rejection.reasons.map((x) => x.key), ['look_finish']);
  assert.equal(v.rejection.note, 'Base patchy, lips uneven');
  assert.equal(v.rejection.byName, 'Cyra CD');
  assert.equal(v.link, '', 'HR sees it only inside the app — no Dropbox link (middleware/portfolioLinkGuard.js)');
  assert.deepEqual(v.work, { bookingId: String(B1), bookingNumber: 'BK-1', client: 'Amina K', day: v.work.day });
  const [a, b] = v.people;
  assert.deepEqual([a.name, a.roleLabel, a.phone, a.department], ['Nihala P T', 'Artist', '9000000001', 'Artist']);
  assert.deepEqual([b.name, b.roleLabel, b.phone], ['Anu', 'Assistant', '9000000002']);
  const codes = await Employee.find({ _id: { $in: [nihala._id, anu._id] } }).select('employeeCode').lean();
  assert.deepEqual([a.employeeCode, b.employeeCode].sort(), codes.map((c) => c.employeeCode ?? '').sort());
});
await check('the training since the rejection: Anu has one running; Nihala\'s was before it, so she has none for it', async () => {
  const v = (await call('/lms/artist-training', hr)).body.items.find((i) => i.id === String(V1));
  const [nh, an] = v.people;
  assert.equal(nh.trainingState, 'none');
  assert.equal(nh.training, null);
  assert.equal(an.trainingState, 'open');
  assert.deepEqual([an.training.courseTitle, an.training.statusLabel, an.training.trainerName, an.training.time], ['Flawless Base', 'Assigned', 'Hasna Head', '10:00']);
  assert.equal(v.untrained, true);
});
await check('the figures, the reasons and the people; the courses each reason points at', async () => {
  const r = await call('/lms/artist-training', hr);
  assert.deepEqual(r.body.totals, { rejected: 2, videos: 1, photos: 1, people: 3, artists: 2, assistants: 1, untrained: 2, trainingOpen: 1, trained: 0 });
  assert.deepEqual(r.body.reasons.map((x) => [x.key, x.count]), [['look_finish', 1], ['quality', 1], ['editing', 1]]);
  assert.deepEqual(r.body.people.map((p) => p.name).sort(), ['Anu', 'Fida', 'Nihala P T']);
  assert.deepEqual(r.body.coursesByReason.look_finish.map((c) => c.title), ['Flawless Base']);
  assert.deepEqual(r.body.coursesByReason.editing.map((c) => c.title), ['Reels editing']);
  assert.deepEqual(r.body.coursesByReason.other, []);
  assert.equal(r.body.reasonList.length, 6);
});
await check('the filters: videos / photos, a reason, a person, not trained yet — the figures stay the period\'s', async () => {
  const ids = async (q) => (await call(`/lms/artist-training?${q}`, hr)).body.items.map((i) => i.id);
  assert.deepEqual(await ids('type=video'), [String(V1)]);
  assert.deepEqual(await ids('type=image'), [String(P1)]);
  assert.deepEqual(await ids('reason=editing'), [String(P1)]);
  assert.deepEqual(await ids(`person=${anu._id}`), [String(V1)]);
  assert.deepEqual(await ids('untrained=1'), [String(P1), String(V1)]);
  const f = await call('/lms/artist-training?type=image', hr);
  assert.equal(f.body.total, 1);
  assert.equal(f.body.totals.rejected, 2);
  for (const q of ['type=gif', 'reason=late', 'person=nope', 'from=2026-13-01', `from=${today}&to=${addDays(today, -1)}`, `from=${addDays(today, -800)}`]) {
    assert.equal((await call(`/lms/artist-training?${q}`, hr)).status, 400, q);
  }
  const longer = await call(`/lms/artist-training?from=${addDays(today, -365)}`, hr);
  assert.ok(longer.body.items.some((i) => i.id === String(OLD)), 'a year back shows the older one');
});

console.log('\nOne person');
await check('her details, her rejected work, her trainings, where she stands and the courses to suggest', async () => {
  const r = await call(`/lms/artist-training/person/${anu._id}`, hr);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.body.person.name, r.body.person.roleLabel, r.body.person.phone, r.body.person.active], ['Anu', 'Assistant', '9000000002', true]);
  assert.deepEqual(r.body.items.map((i) => i.id), [String(V1)]);
  assert.equal(r.body.items[0].people.length, 2, 'with the artist she worked with');
  assert.deepEqual(r.body.counts, { rejected: 1, videos: 1, photos: 0 });
  assert.deepEqual(r.body.reasons.map((x) => x.key), ['look_finish']);
  assert.equal(r.body.trainings.length, 1);
  assert.equal(r.body.trainingState, 'open');
  assert.equal(r.body.improvement.state, 'open');
  assert.deepEqual(r.body.suggested.map((c) => c.title), ['Flawless Base']);
});
await check('Nihala: trained before, rejected after — no training for it; the older rejection counts in the before / after', async () => {
  const r = await call(`/lms/artist-training/person/${nihala._id}`, hr);
  assert.equal(r.body.trainingState, 'none');
  assert.equal(r.body.improvement.state, 'done');
  assert.equal(r.body.improvement.after, 1, 'the video 5 days ago');
});
await check('a department head: their own people only; a bad or unknown id is not found', async () => {
  assert.equal((await call(`/lms/artist-training/person/${anu._id}`, salesHead)).status, 403);
  assert.equal((await call(`/lms/artist-training/person/${anu._id}`, artistDeptHead)).status, 200);
  assert.equal((await call(`/lms/artist-training/person/${anu._id}`, plain)).status, 403);
  assert.equal((await call('/lms/artist-training/person/nope', hr)).status, 404);
  assert.equal((await call(`/lms/artist-training/person/${new mongoose.Types.ObjectId()}`, hr)).status, 404);
});

console.log('\nPlaying the video');
await check('HR and the artists\' department head play the rejected video; HR opens nothing else of the gallery', async () => {
  for (const who of [hr, artistDeptHead, head]) {
    const r = await call(`/artist-portfolio/items/${V1}/media`, who);
    assert.equal(r.status, 200, `${who.user.name}: ${r.text}`);
    assert.equal(r.body.id, String(V1));
  }
  assert.equal((await call(`/artist-portfolio/items/${PUB}/media`, hr)).status, 404, 'a published one is the gallery\'s');
  assert.equal((await call(`/artist-portfolio/items/${V1}/media`, salesHead)).status, 404, 'not their people');
  assert.equal((await call(`/artist-portfolio/items/${V1}/media`, mkt)).status, 404, 'Marketing sees the gallery, not the rejected');
  noSecrets();
});

// ── 2026-12-17 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
console.log('\nThe review fixes (2026-12-17)');
const { artistTrainingPerson } = await import(new URL('services/artistTraining.js', root));
await check('a training assigned FROM the rejected work counts for it, whatever its date (editing the reasons moved the rejection later)', async () => {
  const R2 = await item(B2, [fida], { reasons: ['editing'], daysAgo: 1 });
  // assigned from R2 three days before its (edited) rejection moment
  await train(fida, 'in_training', ago(4), { portfolioItemId: R2 });
  const r = await call('/lms/artist-training', hr);
  const v = r.body.items.find((i) => i.id === String(R2));
  assert.equal(v.people[0].trainingState, 'open', JSON.stringify(v.people[0]));
  assert.equal(v.untrained, false);
  const p = await call(`/lms/artist-training/person/${fida._id}`, hr);
  assert.equal(p.body.trainingState, 'open', 'her latest rejection has its training');
  // one assigned from ANOTHER work before this rejection still does not count for it (the date rule)
  const R3 = await item(B2, [anu], { reasons: ['quality'], daysAgo: 1 });
  await train(anu, 'assigned', ago(4), { portfolioItemId: R2 });
  const w = (await call('/lms/artist-training', hr)).body.items.find((i) => i.id === String(R3));
  assert.equal(w.people[0].trainingState, 'none');
});

await check("a department head sees the phone and code of her own people only — someone of another department on the work: name only", async () => {
  const zara = await person('Zara (Marketing)', { department: 'Marketing', artistRole: 'assistant', phone: '9000000009' });
  const MIX = await item(B1, [nihala, zara], { reasons: ['look_finish'], daysAgo: 2 });
  const mineOf = async (who) => (await call('/lms/artist-training', who)).body.items.find((i) => i.id === String(MIX));
  const h = await mineOf(artistDeptHead);
  assert.ok(h, 'her artist is on it');
  const [own, other] = h.people;
  assert.deepEqual([own.name, own.phone, own.department], ['Nihala P T', '9000000001', 'Artist']);
  assert.equal(own.limited, undefined);
  assert.deepEqual(other, { id: String(zara._id), name: 'Zara (Marketing)', artistRole: 'assistant', roleLabel: 'Assistant', limited: true, training: null, trainingState: 'none' });
  const text = JSON.stringify(await call('/lms/artist-training', artistDeptHead));
  assert.ok(!text.includes('9000000009'), 'her phone is nowhere in the answer');
  // HR and the Artist Head: everyone's details
  for (const who of [hr, head]) {
    const v = await mineOf(who);
    assert.equal(v.people[1].phone, '9000000009', who.user.name);
    assert.equal(v.people[1].limited, undefined);
  }
  // her person page: the others on her works by name only (the controller passes the head's people — see services/artistTraining.js)
  const ids = (await Employee.find({ department: 'Artist' }).select('_id').lean()).map((e) => String(e._id));
  const page = await artistTrainingPerson({ employeeId: String(nihala._id), from: addDays(today, -89), to: today, today, ids });
  const onMix = page.items.find((i) => i.id === String(MIX));
  assert.equal(onMix.people.find((p) => p.id === String(zara._id)).phone, undefined);
  assert.equal(onMix.people.find((p) => p.id === String(nihala._id)).phone, '9000000001');
  const all = await artistTrainingPerson({ employeeId: String(nihala._id), from: addDays(today, -89), to: today, today });
  assert.equal(all.items.find((i) => i.id === String(MIX)).people.find((p) => p.id === String(zara._id)).phone, '9000000009', 'HR: all');
});

server.close();
await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) {
  console.log(failures.map((f) => `  - ${f}`).join('\n'));
  process.exit(1);
}
