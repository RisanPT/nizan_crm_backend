// End-to-end check of REJECTING an artist's work in the portfolio — against a THROWAWAY local MongoDB (needs a mongod on
// 127.0.0.1:27099; refuses to run against anything else and drops its database first):
//
//   mkdir -p /tmp/lead-e2e && mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/lead-e2e --fork --logpath /tmp/lead-e2e/log
//   node tests/e2e/portfolio-rejection.e2e.mjs
//
// The Artist Head (Creative Director, management) rejects one artist's work with the reasons — never her own; she is told; her finished
// work of it leaves Other Artists / the gallery for everyone but the reviewers (who see it marked) and is closed to peer reviews; she
// sends it again after new photos (or saying what she changed); it comes back to the head's queue (first), whatever its day; accepted,
// it is back; rejected again, the next round.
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
await mongoose.connect('mongodb://127.0.0.1:27099/portfolio_rejection_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const M = (n) => mongoose.model(n);
const [User, Employee, Booking, Item, Footage, Notification, Rejection] = ['User', 'Employee', 'Booking', 'PortfolioItem', 'WorkFootage', 'Notification', 'PortfolioRejection'].map(M);
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
await import(new URL('utils/asyncErrors.js', root));
const { addDays, todayIst } = await import(new URL('utils/istDate.js', root));
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));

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
const fida = await login('Fida', 'artist');
const head = await login('Hasna Head', 'artist_head');
const cd = await login('Cyra CD', 'artist', { extra: { creativeDirector: true } });
const mkt = await login('Meera', 'marketing_admin');
const ravi = await login('Ravi', 'driver', { artistRole: 'driver' });

const today = todayIst();
const yesterday = addDays(today, -1);
const staff = (who, roleType, role = 'Team member') => ({ employeeId: who.emp._id, artistName: who.emp.name, roleType, role });
const raw = async (doc) => (await Booking.collection.insertOne({ status: 'confirmed', bookingItems: [], ...doc })).insertedId;
const B1 = await raw({ bookingNumber: 'BK-1', customerName: 'Amina K', service: 'Bridal Makeup', district: 'Kozhikode', selectedDates: [yesterday], assignedStaff: [staff(nihala, 'artist', 'Lead Artist'), staff(ravi, 'driver')], bookingItems: [{ service: 'Reception Look', selectedDates: [yesterday], assignedStaff: [staff(anu, 'assistant')] }] });
const B2 = await raw({ bookingNumber: 'BK-2', customerName: 'Fathima Z', service: 'Party Makeup', selectedDates: [addDays(today, -5)], assignedStaff: [staff(fida, 'artist', 'Lead Artist'), staff(cd, 'artist')] });
const OLD = await raw({ bookingNumber: 'BK-3', customerName: 'Old Bride', service: 'Engagement', selectedDates: [addDays(today, -40)], assignedStaff: [staff(nihala, 'artist')] });
const FUTURE = await raw({ bookingNumber: 'BK-4', customerName: 'Future Bride', service: 'Bridal Makeup', selectedDates: [addDays(today, 4)], assignedStaff: [staff(nihala, 'artist')] });
const item = async (bookingId, artists, title) =>
  (await Item.create({ title, link: `https://www.dropbox.com/scl/fi/${title}.jpg?rlkey=x`, fileUrl: `https://www.dropbox.com/scl/fi/${title}.jpg?rlkey=x&raw=1`, mediaType: 'image', contentType: 'image', bookingId, artistIds: artists.map((a) => a.emp._id), publishedDate: new Date(`${yesterday}T06:30:00Z`), workTags: ['bridal'] }))._id;
const I1 = await item(B1, [nihala, anu], 'amina-both');
const I2 = await item(B1, [anu], 'amina-anu');
const I3 = await item(B2, [fida], 'fathima');
const I4 = await item(OLD, [nihala], 'old-bride');
const idsOf = (r) => (r.body.posts ?? []).map((p) => p.id);
const notes = (who, type) => Notification.find({ recipient: who.user._id, type }).sort({ createdAt: 1 }).lean();
const reject = (who, booking, artist, body) => call('PUT', `/head/works/${booking}/rejection/${artist.id}`, who, { decision: 'reject', ...body });
const accept = (who, booking, artist, body = {}) => call('PUT', `/head/works/${booking}/rejection/${artist.id}`, who, { decision: 'accept', ...body });

console.log('Rejecting — who may, and what it needs');
await check('only the reviewers above the artists reject; never her own work; only an artist of a work that has happened', async () => {
  assert.equal((await reject(fida, B1, nihala, { reasons: ['photos_unclear'] })).status, 403, 'an artist');
  assert.equal((await reject(mkt, B1, nihala, { reasons: ['photos_unclear'] })).status, 403, 'Marketing sees the gallery, does not judge');
  const own = await reject(cd, B2, cd, { reasons: ['photos_unclear'] });
  assert.equal(own.status, 403);
  assert.match(own.body.message, /your own work/);
  assert.equal((await reject(head, B1, ravi, { reasons: ['photos_unclear'] })).status, 404, 'the driver is not an artist of it');
  assert.equal((await reject(head, B1, fida, { reasons: ['photos_unclear'] })).status, 404, 'not on that work');
  assert.equal((await reject(head, FUTURE, nihala, { reasons: ['photos_unclear'] })).status, 409, 'its day has not come');
  assert.equal((await reject(head, B1, nihala, { reasons: [] })).status, 400);
  assert.equal((await reject(head, B1, nihala, { reasons: ['other'] })).status, 400, '"Something else" needs a note');
  assert.equal((await call('PUT', `/head/works/${B1}/rejection/${nihala.id}`, head, { decision: 'maybe' })).status, 400);
  assert.equal((await accept(head, B1, nihala)).status, 409, 'nothing to accept');
  assert.equal(await Rejection.countDocuments(), 0);
});

console.log('\nRejected — she is told, it leaves the portfolio');
await check('the head rejects Nihala\'s work on Amina\'s booking: she is told why; not twice while it waits for her', async () => {
  const r = await reject(head, B1, nihala, { reasons: ['look_finish', 'photos_unclear'], note: 'Too dark, base patchy' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.rejection.state, 'rejected');
  assert.deepEqual(r.body.rejection.reasons.map((x) => x.key), ['photos_unclear', 'look_finish'], 'in the list\'s order');
  assert.equal(r.body.rejection.round, 1);
  assert.equal(r.body.rejection.byName, 'Hasna Head');
  const [told] = await notes(nihala, 'artist_work_rejected');
  assert.ok(told, 'she is told');
  assert.match(told.body, /Hasna Head rejected your work for Amina K: Photos blurry, dark or badly lit; The look is not finished/);
  assert.match(told.body, /"Too dark, base patchy"/);
  assert.equal(told.link, '/portfolio?tab=works');
  assert.equal((await notes(anu, 'artist_work_rejected')).length, 0, 'not the assistant on the same work');
  const again = await reject(cd, B1, nihala, { reasons: ['wrong_files'] });
  assert.equal(again.status, 409);
});
await check('her portfolio shows the work rejected, with the reasons; her other works and the assistant\'s are untouched', async () => {
  const me = await call('GET', '/me?month=all', nihala);
  assert.equal(me.status, 200, me.text);
  const w = me.body.works.find((x) => x.bookingId === String(B1));
  assert.equal(w.rejection.state, 'rejected');
  assert.equal(w.rejection.note, 'Too dark, base patchy');
  assert.equal(w.posts.length, 1, 'she still sees her own finished work');
  assert.equal(me.body.works.find((x) => x.bookingId === String(OLD)).rejection, null);
  const anuMe = await call('GET', '/me?month=all', anu);
  assert.equal(anuMe.body.works.find((x) => x.bookingId === String(B1)).rejection, null, 'the assistant was not rejected');
});
await check('Other Artists and the gallery leave it out — for colleagues and Marketing; the reviewers see it, marked', async () => {
  const fidaSees = await call('GET', '/others', fida);
  assert.equal(fidaSees.status, 200, fidaSees.text);
  assert.ok(!idsOf(fidaSees).includes(String(I1)), 'the rejected work is out');
  assert.ok(idsOf(fidaSees).includes(String(I2)), 'the assistant\'s own photo of that work stays');
  assert.ok(idsOf(fidaSees).includes(String(I4)), 'Nihala\'s other work stays');
  assert.equal(fidaSees.body.total, 2, 'the count leaves it out too: I2 and I4 (I3 is her own)');
  for (const p of fidaSees.body.posts) assert.equal(p.rejected, undefined, 'a colleague is not told it was rejected');
  const mktSees = await call('GET', '/others?scope=gallery', mkt);
  assert.equal(mktSees.status, 200, mktSees.text);
  assert.ok(!idsOf(mktSees).includes(String(I1)), 'Marketing does not post a rejected work');
  const headSees = await call('GET', '/others?scope=gallery', head);
  assert.equal(headSees.status, 200, headSees.text);
  assert.equal(headSees.body.posts.find((p) => p.id === String(I1))?.rejected, true, 'the head sees it, marked');
  assert.equal(headSees.body.posts.find((p) => p.id === String(I2))?.rejected, undefined);
  assert.ok(idsOf(await call('GET', '/others?scope=gallery', cd)).includes(String(I1)), 'the Creative Director too');
});
await check('no peer review of a rejected work — of any artist credited on it', async () => {
  const body = { ratings: { overall: 4 } };
  const r = await call('PUT', `/others/${I1}/reviews/${nihala.id}`, fida, body);
  assert.equal(r.status, 409);
  assert.match(r.body.message, /rejected/);
  assert.equal((await call('PUT', `/others/${I1}/reviews/${anu.id}`, fida, body)).status, 409, 'the assistant on the same post');
  assert.equal((await call('PUT', `/others/${I2}/reviews/${anu.id}`, fida, body)).status, 200, 'the assistant\'s own photo is open');
});
await check('the head\'s queue holds it: Nihala rejected (waiting for her), Anu still to review', async () => {
  const q = await call('GET', '/head/queue', head);
  assert.equal(q.status, 200, q.text);
  const w = q.body.items.find((i) => i.bookingId === String(B1));
  assert.ok(w);
  assert.deepEqual([w.rejected, w.resubmitted, w.waiting], [1, 0, 2], 'both still need the head\'s stars; Nihala is rejected');
  assert.equal(w.artists.find((a) => a.id === nihala.id).rejection.state, 'rejected');
  assert.equal(w.artists.find((a) => a.id === anu.id).rejection, null);
});

console.log('\nSent again');
await check('only she sends it again; with nothing new she says what she changed; new photos are enough', async () => {
  assert.equal((await call('POST', `/works/${B1}/resubmit`, anu, {})).status, 409, 'the assistant was not rejected');
  assert.equal((await call('POST', `/works/${B1}/resubmit`, fida, {})).status, 403, 'not her work');
  assert.equal((await call('POST', `/works/${B1}/resubmit`, head, {})).status, 403, 'the head is not an artist');
  const bare = await call('POST', `/works/${B1}/resubmit`, nihala, {});
  assert.equal(bare.status, 400);
  assert.match(bare.body.message, /Add the better photos first/);
  assert.equal((await call('POST', `/works/${B1}/resubmit`, nihala, { note: 'redo' })).status, 400, 'too short to say anything');
  await new Promise((r) => setTimeout(r, 15));
  await Footage.create({ bookingId: B1, day: yesterday, files: [{ name: 'Photo new.jpg', path: '/x/Photo new.jpg', size: 10 }] });
  const r = await call('POST', `/works/${B1}/resubmit`, nihala, {});
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.rejection.state, 'resubmitted');
  assert.equal((await call('POST', `/works/${B1}/resubmit`, nihala, { note: 'once more please' })).status, 409, 'not twice');
  const [told] = await notes(head, 'artist_work_resubmitted');
  assert.ok(told, 'the Artist Head is told');
  assert.match(told.body, /Nihala P T sent her work for Amina K again/);
  assert.equal(told.link, '/artist-head/reviews');
  assert.equal((await notes(nihala, 'artist_work_resubmitted')).length, 0, 'not herself');
});
await check('a work sent again comes first in the head\'s queue, still out of the portfolio until accepted', async () => {
  const q = await call('GET', '/head/queue', head);
  assert.equal(q.body.items[0].bookingId, String(B1));
  assert.deepEqual([q.body.items[0].resubmitted, q.body.items[0].rejected], [1, 0]);
  assert.ok(!idsOf(await call('GET', '/others', fida)).includes(String(I1)), 'still out');
});

console.log('\nAccepted — and again');
await check('accepted: back in the portfolio, she is told; nothing more to accept', async () => {
  assert.equal((await accept(fida, B1, nihala)).status, 403);
  assert.equal((await accept(head, B1, nihala, { note: 7 })).status, 400);
  const r = await accept(head, B1, nihala, { note: 'Much better' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.rejection.state, 'accepted');
  assert.deepEqual(r.body.rejection.history.map((h) => h.action), ['accepted', 'resubmitted', 'rejected'], 'newest first');
  const [told] = await notes(nihala, 'artist_work_accepted');
  assert.match(told.body, /accepted your work for Amina K: "Much better"/);
  assert.ok(idsOf(await call('GET', '/others', fida)).includes(String(I1)), 'back in Other Artists');
  assert.equal((await accept(head, B1, nihala)).status, 409);
  const me = await call('GET', '/me?month=all', nihala);
  assert.equal(me.body.works.find((x) => x.bookingId === String(B1)).rejection, null, 'nothing open on her work');
  assert.equal((await call('PUT', `/others/${I1}/reviews/${nihala.id}`, fida, { ratings: { overall: 5 } })).status, 200, 'open for reviews again');
});
await check('rejected again: the next round, the history kept', async () => {
  const r = await reject(cd, B1, nihala, { reasons: ['wrong_files'] });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.rejection.round, 2);
  assert.equal(r.body.rejection.byName, 'Cyra CD');
  assert.equal(r.body.rejection.history.length, 4);
  assert.equal(r.body.rejection.resubmittedAt, null, 'a fresh round');
  // the head may also change their mind before she sends it again
  assert.equal((await accept(head, B1, nihala)).status, 200);
});
await check('a rejected work from before the queue\'s two weeks is in the queue all the same', async () => {
  let q = await call('GET', '/head/queue', head);
  assert.ok(!q.body.items.some((i) => i.bookingId === String(OLD)), 'not before it is rejected');
  assert.equal((await reject(head, OLD, nihala, { reasons: ['photos_missing'] })).status, 200);
  q = await call('GET', '/head/queue', head);
  const w = q.body.items.find((i) => i.bookingId === String(OLD));
  assert.ok(w, 'it is there');
  assert.deepEqual(w.days, [addDays(today, -40)]);
  assert.equal(w.rejected, 1);
  assert.ok(!idsOf(await call('GET', '/others', fida)).includes(String(I4)));
});
await check('a reviewer who is an artist herself does not see her own rejection in her queue', async () => {
  assert.equal((await reject(head, B2, cd, { reasons: ['photos_unclear'] })).status, 200);
  const q = await call('GET', '/head/queue', cd);
  const w = q.body.items.find((i) => i.bookingId === String(B2));
  assert.ok(!w || !w.artists.some((a) => a.id === cd.id), 'she is left out of it');
  assert.equal((await accept(cd, B2, cd)).status, 403, 'she does not accept her own');
});

console.log('\nThe heads\' rules (audit 2026-12-17)');
const mgr = await login('Mona Manager', 'manager');
const review = (who, booking, artist, overall = 4) =>
  call('PUT', `/head/works/${booking}/reviews/${artist.id}`, who, { ratings: { overall, finish: overall, skin: overall, hair: overall, drape: overall, time: overall, client: overall }, wentWell: 'Clean base', improve: 'Faster' });
await check('a head who worked a booking reviews or rejects none of its artists — another head does; her queue leaves it out', async () => {
  const r = await review(cd, B2, fida);
  assert.equal(r.status, 403, r.text);
  assert.match(r.body.message, /worked this booking yourself/);
  assert.equal((await reject(cd, B2, fida, { reasons: ['photos_unclear'] })).status, 403);
  const q = await call('GET', '/head/queue', cd);
  assert.ok(!q.body.items.some((i) => i.bookingId === String(B2)), 'the booking she worked is not in her queue');
  assert.equal((await review(head, B2, fida)).status, 200, 'the Artist Head may');
});
await check('two heads: each sees HER review as "yours", the other only named; reviewed by anyone = not waiting', async () => {
  assert.equal((await review(mgr, B2, fida, 2)).status, 200);
  const qh = (await call('GET', '/head/queue', head)).body.items.find((i) => i.bookingId === String(B2));
  const qm = (await call('GET', '/head/queue', mgr)).body.items.find((i) => i.bookingId === String(B2));
  const fh = qh?.artists.find((a) => a.id === fida.id);
  const fm = qm?.artists.find((a) => a.id === fida.id);
  assert.ok(fh && fm, 'B2 is in both queues (Cyra\'s rejection is open)');
  assert.equal(fh.headReview.ratings.overall, 4, 'the Artist Head sees her own stars');
  assert.deepEqual(fh.reviewedBy, ['Mona Manager']);
  assert.equal(fh.unreviewed, false);
  assert.equal(fm.headReview.ratings.overall, 2);
  assert.deepEqual(fm.reviewedBy, ['Hasna Head']);
  const me = await call('GET', '/me?month=all', fida);
  const w = me.body.works.find((x) => x.bookingId === String(B2));
  assert.equal(w.headReview.ratings.overall, 2, 'she sees the latest review');
});
await check('no head review of a work that has not happened', async () => {
  assert.equal((await review(head, FUTURE, nihala)).status, 409);
});
await check('a folder sync with nothing new is not "better photos"; a new file is', async () => {
  const D = addDays(today, -3);
  const B5 = await raw({ bookingNumber: 'BK-5', customerName: 'Sync Bride', service: 'Bridal Makeup', selectedDates: [D], assignedStaff: [staff(nihala, 'artist')] });
  await Footage.create({ bookingId: B5, day: D, files: [{ name: 'Photo a.jpg', path: '/x/Photo a.jpg', size: 10, modifiedAt: new Date() }] });
  assert.equal((await reject(head, B5, nihala, { reasons: ['photos_unclear'] })).status, 200);
  assert.deepEqual((await Rejection.findOne({ bookingId: B5 }).lean()).filesAtReject, ['Photo a.jpg']);
  await Footage.updateOne({ bookingId: B5, day: D }, { $set: { files: [{ name: 'Photo a.jpg', path: '/x/Photo a.jpg', size: 10, modifiedAt: new Date() }] } });
  assert.equal((await call('POST', `/works/${B5}/resubmit`, nihala, {})).status, 400, 'the same file again: nothing new');
  // a photo dropped into Dropbox keeps its camera date (before the rejection): still new
  await Footage.updateOne({ bookingId: B5, day: D }, { $push: { files: { name: 'Photo b.jpg', path: '/x/Photo b.jpg', size: 10, modifiedAt: new Date(`${D}T08:00:00Z`) } } });
  assert.equal((await call('POST', `/works/${B5}/resubmit`, nihala, {})).status, 200);
});
await check('she leaves a rejected booking: it stays in the queue to be closed — accepted, not rejected again', async () => {
  const D = addDays(today, -2);
  const B6 = await raw({ bookingNumber: 'BK-6', customerName: 'Moved Bride', service: 'Bridal Makeup', selectedDates: [D], assignedStaff: [staff(nihala, 'artist'), staff(fida, 'artist')] });
  assert.equal((await reject(head, B6, nihala, { reasons: ['photos_unclear'] })).status, 200);
  await Booking.updateOne({ _id: B6 }, { $pull: { assignedStaff: { employeeId: nihala.emp._id } } });
  const w = (await call('GET', '/head/queue', head)).body.items.find((i) => i.bookingId === String(B6));
  const her = w?.artists.find((a) => a.id === nihala.id);
  assert.ok(her, 'still listed');
  assert.equal(her.gone, true);
  assert.equal(her.rejection.state, 'rejected');
  assert.equal((await reject(head, B6, nihala, { reasons: ['wrong_files'] })).status, 404, 'not on it now: nothing more to reject');
  assert.equal((await accept(head, B6, nihala)).status, 200, 'closed');
  await Booking.updateOne({ _id: B6 }, { $set: { status: 'cancelled' } });
  assert.ok(!(await call('GET', '/head/queue', head)).body.items.some((i) => i.bookingId === String(B6)), 'a cancelled work with nothing open: gone');
});

server.close();
await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) {
  console.log(failures.map((f) => `  - ${f}`).join('\n'));
  process.exit(1);
}
