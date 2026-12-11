// End-to-end check of "CLIENT OK TO POST" (the user, 2026-12-10): staff record what the bride said on the booking, her own review-form
// tick counts too, the latest answer wins; every Dropbox video carries her answer — for those who may take videos out of the app only.
// Local throwaway DB (127.0.0.1:27099) only. Run: node tests/e2e/post-consent.e2e.mjs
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
await mongoose.connect('mongodb://127.0.0.1:27099/post_consent_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const M = (n) => mongoose.model(n);
const [User, Employee, Booking, Item, Review] = ['User', 'Employee', 'Booking', 'PortfolioItem', 'Review'].map(M);
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
await import(new URL('utils/asyncErrors.js', root));
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
const noCloudinary = () => assert.equal(process.env.CLOUDINARY_API_SECRET, '', 'SAFETY: config/cloudinary.js must not have been loaded');
noCloudinary();

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/bookings', await imp('routes/bookingRoutes.js'));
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
const fida = await login('Fida', 'artist');
const cd = await login('Cyra CD', 'artist', { extra: { creativeDirector: true } });
const mkt = await login('Meera', 'marketing_admin', { department: 'Marketing' });
const sales = await login('Riya Sales', 'sales', { department: 'Sales' });
const ceo = await login('Chief', 'ceo', { department: 'Management' });
const hr = await login('Hiba HR', 'hr', { department: 'HR' });
const admin = await login('Adil Admin', 'admin', { department: 'Management' });

const staff = (p, role = 'Lead Artist') => ({ employeeId: p.emp._id, name: p.user.name, role });
const raw = async (doc) => (await Booking.collection.insertOne({ status: 'completed', bookingItems: [], ...doc })).insertedId;
const B1 = await raw({ bookingNumber: 'BK-1', customerName: 'Amina K', selectedDates: ['2026-12-05'], assignedStaff: [staff(nihala)] });
const B2 = await raw({ bookingNumber: 'BK-2', customerName: 'Fathima Z', selectedDates: ['2026-12-06'], assignedStaff: [staff(fida)] });
const video = async (booking, artist, title) =>
  String(
    (
      await Item.collection.insertOne({
        bookingId: booking, artistIds: [artist.emp._id], credits: [{ employeeId: artist.emp._id, part: 'makeup' }], source: 'dropbox', status: 'published',
        mediaType: 'video', contentType: 'video', title, workDay: '2026-12-05', link: `https://www.dropbox.com/scl/fi/${title}/${title}.mp4?rlkey=k`,
        fileUrl: `https://www.dropbox.com/scl/fi/${title}/${title}.mp4?rlkey=k&raw=1`, fileName: `${title}.mp4`, publishedDate: new Date(), liveAt: new Date(), version: 1,
      })
    ).insertedId,
  );
const V1 = await video(B1, nihala, 'Reel1');
const V2 = await video(B2, fida, 'Reel2');

console.log('Recording her answer');
await check('nobody asked yet: unknown — the booking team, the CD, Marketing and leadership see it; artists and HR do not', async () => {
  for (const who of [sales, cd, mkt, ceo, admin]) {
    const r = await call('GET', `/bookings/${B1}/post-consent`, who);
    assert.equal(r.status, 200, `${who.user.name}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.state, 'unknown');
    assert.deepEqual(r.body.history, []);
  }
  assert.equal((await call('GET', `/bookings/${B1}/post-consent`, sales)).body.mayRecord, true);
  assert.equal((await call('GET', `/bookings/${B1}/post-consent`, cd)).body.mayRecord, false, 'the CD reads it; the booking team records it');
  for (const who of [nihala, hr]) assert.equal((await call('GET', `/bookings/${B1}/post-consent`, who)).status, 403, who.user.name);
  assert.equal((await call('GET', '/bookings/nope/post-consent', sales)).status, 404);
  assert.equal((await call('GET', `/bookings/${new mongoose.Types.ObjectId()}/post-consent`, sales)).status, 404);
});

await check('the booking team records Yes / No with a note — kept with who and when; nobody else may', async () => {
  for (const who of [nihala, cd, mkt, ceo, hr]) assert.equal((await call('PUT', `/bookings/${B1}/post-consent`, who, { answer: 'yes' })).status, 403, who.user.name);
  assert.match((await call('PUT', `/bookings/${B1}/post-consent`, sales, { answer: 'maybe' })).body.message, /Yes or No/);
  const r = await call('PUT', `/bookings/${B1}/post-consent`, sales, { answer: 'yes', note: 'Said yes at booking' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.state, r.body.source, r.body.byName, r.body.note], ['yes', 'staff', 'Riya Sales', 'Said yes at booking']);
  assert.equal(r.body.history.length, 1);
});

await check('her own review form later — sent without the tick — is a NO; a later Yes from staff counts again; all kept', async () => {
  await Review.create({ token: 'tok1', booking: B1, bookingNumber: 'BK-1', status: 'submitted', submittedAt: new Date(Date.now() + 1000), marketingConsent: false, tagConsent: true });
  const no = await call('GET', `/bookings/${B1}/post-consent`, cd);
  assert.deepEqual([no.body.state, no.body.source], ['no', 'review']);
  await new Promise((r) => setTimeout(r, 1100));
  const yes = await call('PUT', `/bookings/${B1}/post-consent`, admin, { answer: 'yes', note: 'She agreed on WhatsApp' });
  assert.deepEqual([yes.body.state, yes.body.source, yes.body.mayTag], ['yes', 'staff', true]);
  assert.deepEqual(yes.body.history.map((h) => [h.source, h.answer]), [
    ['staff', 'yes'],
    ['review', 'no'],
    ['staff', 'yes'],
  ]);
});

console.log('On the videos');
const postIn = (body, id) => [...(body.posts ?? []), ...(body.items ?? [])].find((p) => p.id === id);
await check('the Artist Gallery: each video with her answer — for the CD, Marketing and leadership', async () => {
  for (const who of [cd, mkt, ceo]) {
    const r = await call('GET', '/artist-portfolio/others?scope=gallery', who);
    assert.equal(r.status, 200, `${who.user.name}: ${JSON.stringify(r.body)}`);
    assert.equal(postIn(r.body, V1)?.consent?.state, 'yes', who.user.name);
    assert.equal(postIn(r.body, V2)?.consent?.state, 'unknown', `${who.user.name}: never asked`);
  }
});

await check('the Reels never carry the booking — her answer still comes, found by the video', async () => {
  const r = await call('GET', '/artist-portfolio/reels', cd);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const p = postIn(r.body, V1);
  assert.ok(p, 'the reel is there');
  assert.equal(p.bookingId, undefined, 'still no booking on a reel');
  assert.equal(p.consent?.state, 'yes');
});

await check('an artist never gets it (she cannot take a video out of the app)', async () => {
  for (const path of ['/artist-portfolio/reels', '/artist-portfolio/others']) {
    const r = await call('GET', path, fida);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok((r.body.posts ?? []).length > 0, path);
    assert.ok((r.body.posts ?? []).every((p) => !('consent' in p)), `${path}: no consent for an artist`);
  }
});

await check('the CD\'s list of videos from artists carries it too; a refusal is unchanged', async () => {
  await Item.collection.updateOne({ _id: new mongoose.Types.ObjectId(V2) }, { $set: { status: 'submitted', submittedAt: new Date(), submittedBy: { name: 'Fida' } } });
  await call('PUT', `/bookings/${B2}/post-consent`, sales, { answer: 'no', note: 'Private wedding' });
  const r = await call('GET', '/artist-portfolio/manage/submissions', cd);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const s = postIn(r.body, V2);
  assert.deepEqual([s.consent.state, s.consent.note], ['no', 'Private wedding']);
  assert.equal((await call('GET', '/artist-portfolio/manage/submissions', fida)).status, 403);
});

noCloudinary();
console.log(`\n${pass} passed, ${failures.length} failed`);
server.close();
await mongoose.disconnect();
if (failures.length) {
  console.log('FAILED:', failures.join(' | '));
  process.exit(1);
}
