// End-to-end check of the ARTISTS' STORIES (the user, 2026-12-11): an artist posts a photo / short video (to the company Dropbox, in
// pieces through our server — "no need store cloudinary it's store the drop box"), it shows 24 hours as a ring on the Artist Gallery and
// the Portfolio, opening only at addresses made for each viewer; a work uploaded / approved to the gallery is NEVER a story by itself
// ("when upload video didn't need the also upload to story it was seperate logic"); every story is kept for good in the Creative
// Director's Stories tab ("when they upload the story that story in creative director role gallery"); the Creative Director / admin takes one down (she is told why); she keeps chosen ones as Highlights; she sets her own profile photo. Dropbox is a
// stand-in on this machine (files held in memory) — nothing leaves. Local throwaway DB (127.0.0.1:27099) only.
// Run: node tests/e2e/artist-stories.e2e.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'META_APP_SECRET', 'META_ACCESS_TOKEN', 'META_SYSTEM_TOKEN', 'DROPBOX_ACCESS_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN', 'DROPBOX_API_URL', 'DROPBOX_CONTENT_URL', 'DROPBOX_TOKEN_URL', 'DROPBOX_ROOT', 'PORTFOLIO_REMINDERS', 'VIDEO_THUMBS', 'PUBLIC_API_URL', 'MEDIA_STREAM_SECRET', 'MEDIA_DIRECT']) {
  process.env[k] = '';
}
Object.assign(process.env, { VIDEO_THUMBS: 'off', MEDIA_CACHE_MAX_MB: '0' });
await mongoose.connect('mongodb://127.0.0.1:27099/artist_stories_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const M = (n) => mongoose.model(n);
const [User, Employee, Booking, Item, Story, Highlight, Notification, ArtistPhoto] = ['User', 'Employee', 'Booking', 'PortfolioItem', 'ArtistStory', 'StoryHighlight', 'Notification', 'ArtistPhoto'].map(M);
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
await import(new URL('utils/asyncErrors.js', root));
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
const noCloudinary = () => assert.equal(process.env.CLOUDINARY_API_SECRET, '', 'SAFETY: config/cloudinary.js must not have been loaded');

// ── a stand-in Dropbox: its files (in memory), its short-lived links, what was removed ──
const dbx = { files: new Map(), sessions: new Map(), links: new Map(), n: 0, deleted: [], asked: [] };
const CONTENT = ['files/upload_session/start', 'files/upload_session/append_v2', 'files/upload_session/finish', 'files/upload'];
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
    dbx.asked.push(path);
    const save = (target, bytes) => {
      let t = target;
      if (dbx.files.has(t)) t = t.replace(/(\.[^.]+)$/, ' (1)$1');
      dbx.files.set(t, bytes);
      return send(200, { name: t.split('/').pop(), path_display: t, size: bytes.length });
    };
    if (CONTENT.includes(path)) {
      const arg = JSON.parse(req.headers['dropbox-api-arg']);
      const bytes = Buffer.concat(chunks);
      if (path === 'files/upload') return save(arg.path, bytes);
      if (path === 'files/upload_session/start') {
        dbx.n += 1;
        dbx.sessions.set(`sess${dbx.n}`, []);
        return send(200, { session_id: `sess${dbx.n}` });
      }
      const parts = dbx.sessions.get(arg.cursor.session_id);
      if (!parts) return send(409, { error_summary: 'not_found/..', error: { '.tag': 'not_found' } });
      const have = parts.reduce((x, b) => x + b.length, 0);
      if (arg.cursor.offset !== have) return send(409, { error_summary: 'incorrect_offset/..', error: { '.tag': 'incorrect_offset', correct_offset: have } });
      if (path === 'files/upload_session/append_v2') {
        parts.push(bytes);
        return send(200, null);
      }
      dbx.sessions.delete(arg.cursor.session_id);
      return save(arg.commit.path, Buffer.concat(parts));
    }
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    if (path === 'files/get_temporary_link') {
      if (!dbx.files.has(body.path)) return send(409, { error_summary: 'path/not_found/..' });
      dbx.n += 1;
      const link = `https://e2e${dbx.n}.dl.dropboxusercontent.com/cd/0/get/${dbx.n}/file`;
      dbx.links.set(link, body.path);
      return send(200, { link, metadata: { path_display: body.path } });
    }
    if (path === 'files/delete_v2') {
      if (!dbx.files.has(body.path)) return send(409, { error_summary: 'path_lookup/not_found/..' });
      dbx.files.delete(body.path);
      dbx.deleted.push(body.path);
      return send(200, { metadata: { path_display: body.path } });
    }
    return send(409, { error_summary: `unknown/${path}` });
  });
});
dropbox.listen(0, '127.0.0.1');
await new Promise((r) => dropbox.once('listening', r));
const DROPBOX_URL = `http://127.0.0.1:${dropbox.address().port}`;
const dropboxOn = () => Object.assign(process.env, { DROPBOX_ACCESS_TOKEN: 'test-token', DROPBOX_API_URL: DROPBOX_URL, DROPBOX_CONTENT_URL: DROPBOX_URL, DROPBOX_ROOT: '/Team N Works' });
const dropboxOff = () => Object.assign(process.env, { DROPBOX_ACCESS_TOKEN: '' });
dropboxOn();
// Dropbox's short-lived links, as the relay fetches them (byte ranges too)
const { _setMediaFetch } = await import(new URL('services/mediaStream.js', root));
_setMediaFetch(async (url, opts = {}) => {
  const path = dbx.links.get(url);
  const file = path ? dbx.files.get(path) : null;
  if (!file) return new Response('gone', { status: 404, headers: { 'content-type': 'text/plain' } });
  const type = /\.(jpe?g)$/i.test(path) ? 'image/jpeg' : /\.png$/i.test(path) ? 'image/png' : 'video/mp4';
  const m = /^bytes=(\d+)-(\d*)$/.exec(opts.headers?.range ?? '');
  if (!m) return new Response(file, { status: 200, headers: { 'content-type': type, 'content-length': String(file.length) } });
  const from = Number(m[1]);
  const to = m[2] ? Math.min(Number(m[2]), file.length - 1) : file.length - 1;
  return new Response(file.subarray(from, to + 1), { status: 206, headers: { 'content-type': type, 'content-length': String(to - from + 1), 'content-range': `bytes ${from}-${to}/${file.length}` } });
});
const media = await import(new URL('services/storyMedia.js', root));
const framesAsked = [];
media._setStoryPosterMaker(async (url) => {
  framesAsked.push(url);
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]), Buffer.from('a frame')]);
});
// a stand-in Cloudinary for her profile photo (services/profilePhotos.js): what was kept, what was removed — Cloudinary is never reached
const cld = { kept: new Map(), sources: [], removed: [], failSave: false, failRemove: false };
const { _setProfilePhotoStore, PROFILE_PHOTO_FOLDER } = await import(new URL('services/profilePhotos.js', root));
_setProfilePhotoStore({
  save: async (source, { name }) => {
    if (cld.failSave) throw new Error('Cloudinary is down');
    const publicId = `${PROFILE_PHOTO_FOLDER}/${name}`;
    cld.sources.push(source);
    cld.kept.set(publicId, source);
    return { url: `https://res.cloudinary.com/test/image/upload/v1/${publicId}.jpg`, publicId };
  },
  remove: async (publicId) => {
    if (cld.failRemove) return false;
    cld.removed.push(publicId);
    cld.kept.delete(publicId);
    return true;
  },
});
const CLD_PHOTO = /^https:\/\/res\.cloudinary\.com\/test\/image\/upload\/v1\/team_n_profile_photos\/artist_[a-f0-9]{24}_\d{14}_[a-f0-9]{6}\.jpg$/;
const publicIdOf = (url) => /(team_n_profile_photos\/[^/.]+)\.jpg$/.exec(url)?.[1] ?? '';
// what a phone sends: a JPEG / an MP4 (their first bytes are checked)
const JPEG = (n = 2000) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]), Buffer.alloc(n, 7)]);
const MP4 = (n = 5000) => Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(n, 9)]);

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/artist-portfolio', await imp('routes/artistPortfolioRoutes.js'));
app.use(errorHandler);
noCloudinary();
const { sweepStories, _resetStorySweep } = await import(new URL('services/artistStories.js', root));
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const base = `${origin}/api`;
const DART = 'Dart/3.9 (dart:io)';
const call = async (method, path, who, body, { ua = '' } = {}) => {
  const res = await fetch(`${base}${path}`, {
    method, headers: { 'content-type': 'application/json', ...(who ? { authorization: `Bearer ${who.token}` } : {}), ...(ua ? { 'user-agent': ua } : {}) }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  if (process.env.E2E_DEBUG && res.status >= 400) console.log('   ', method, path, res.status, text.slice(0, 200));
  return { status: res.status, body: json, text };
};
/** What a photo / video player does: the address alone, no login. */
const open = (url, { ua = '', range = '' } = {}) => fetch(url, { redirect: 'manual', headers: { ...(ua ? { 'user-agent': ua } : {}), ...(range ? { range } : {}) } });

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try { await fn(); pass += 1; console.log(`  ✔ ${name}`); } catch (e) { failures.push(name); console.log(`  ✖ ${name}\n      ${String(e.stack ?? e.message).split('\n').slice(0, 8).join('\n      ')}`); }
};

let n = 0;
const login = async (name, role, { extra = {}, department = 'Artists', profileImage = '' } = {}) => {
  n += 1;
  const emp = await Employee.create({ name, department, artistRole: 'artist', profileImage });
  const user = await User.create({ name, email: `u${n}@e2e.test`, password: 'secret123', role, employeeId: emp._id, ...extra });
  return { emp, user, id: String(emp._id), token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const HR_PHOTO = 'https://res.cloudinary.com/x/image/upload/v1/team_n_crm/hr-sana.jpg';
const nihala = await login('Nihala P T', 'artist');
const sana = await login('Sana Hair', 'artist', { profileImage: HR_PHOTO });
const fida = await login('Fida', 'artist');
const cd = await login('Cyra CD', 'artist', { extra: { creativeDirector: true } });
const mkt = await login('Meera', 'marketing_admin', { department: 'Marketing' });
const sales = await login('Riya Sales', 'sales', { department: 'Sales' });
const ceo = await login('Chief', 'ceo', { department: 'Management' });
const admin = await login('Adil Admin', 'admin', { department: 'Management' });
const leaver = await login('Leaving Soon', 'artist');

const B1 = (await Booking.collection.insertOne({ status: 'completed', bookingItems: [], bookingNumber: 'BK-1', customerName: 'Amina Kareem', selectedDates: ['2026-12-10'] })).insertedId;
const ago = (h) => new Date(Date.now() - h * 3600e3);
const item = async (people, title, extra = {}) =>
  String(
    (
      await Item.collection.insertOne({
        bookingId: B1, artistIds: people.map((p) => p.emp._id), credits: [], source: 'dropbox', status: 'published', mediaType: 'video', contentType: 'video', title,
        link: `https://www.dropbox.com/scl/fi/${title}/${title}.mp4?rlkey=k`, fileUrl: `https://www.dropbox.com/scl/fi/${title}/${title}.mp4?rlkey=k&raw=1`, fileName: `${title}.mp4`,
        portfolioThumbUrl: `https://res.cloudinary.com/x/image/upload/${title}.jpg`, publishedDate: new Date(), liveAt: ago(2), version: 1, ...extra,
      })
    ).insertedId,
  );
const FRESH = await item([fida, sana], 'Fresh reel');
const FRESHPHOTO = await item([fida], 'Fresh photo', { mediaType: 'image', contentType: 'image' });
noCloudinary();

const rings = async (who, opts) => (await call('GET', '/artist-portfolio/stories', who, undefined, opts)).body.rings ?? [];
const ringOf = async (who, p, opts) => (await rings(who, opts)).find((r) => r.employeeId === p.id);
/** The phone: start, the pieces (as the app sends them), finish → { start, finish }. */
const send = async (who, startPath, body, bytes, { finish = true } = {}) => {
  const start = await call('POST', startPath, who, { ...body, size: bytes.length });
  if (start.status !== 201) return { start };
  for (let at = 0; at < bytes.length; at += start.body.chunkBytes) {
    const piece = bytes.subarray(at, at + start.body.chunkBytes);
    const r = await fetch(`${base}/artist-portfolio/uploads/${start.body.id}?offset=${at}`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream', authorization: `Bearer ${who.token}` }, body: piece });
    if (r.status !== 200) return { start, piece: { status: r.status, text: await r.text() } };
  }
  return { start, finish: finish ? await call('POST', `/artist-portfolio/uploads/${start.body.id}/finish`, who) : null };
};
/** Her new profile photo, as the app sends it now: one file in a form (field `photo`) → Cloudinary. */
const setPhoto = async (who, bytes, { name = 'me.jpg', type = 'image/jpeg', field = 'photo' } = {}) => {
  const form = new FormData();
  if (bytes) form.append(field, new Blob([bytes], { type }), name);
  const res = await fetch(`${base}/artist-portfolio/me/photo`, { method: 'POST', headers: who ? { authorization: `Bearer ${who.token}` } : {}, body: form });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text };
};
const post = (who, fileName, bytes, caption = '') => send(who, '/artist-portfolio/stories/upload', { fileName, caption }, bytes);
const idle = () => new Promise((r) => setTimeout(r, 150)); // a video's picture is made in the background

console.log('Who');
await check('the artists, the reviewers, Marketing and leadership see the stories; sales does not', async () => {
  for (const who of [nihala, cd, mkt, ceo, admin]) assert.equal((await call('GET', '/artist-portfolio/stories', who)).status, 200, who.user.name);
  assert.equal((await call('GET', '/artist-portfolio/stories', sales)).status, 403);
  assert.equal((await call('GET', '/artist-portfolio/stories')).status, 401);
  assert.equal((await call('GET', '/artist-portfolio/stories', nihala)).body.canPost, true);
  assert.equal((await call('GET', '/artist-portfolio/stories', mkt)).body.canPost, false);
  assert.deepEqual((await call('GET', '/artist-portfolio/stories', sana)).body.me, { employeeId: sana.id, name: 'Sana Hair', photo: HR_PHOTO });
  assert.equal((await call('GET', '/artist-portfolio/stories', mkt)).body.me, null);
  assert.equal((await call('GET', '/artist-portfolio/stories', cd)).body.canRemove, true);
  assert.equal((await call('GET', '/artist-portfolio/stories', nihala)).body.canRemove, false);
  for (const who of [mkt, ceo, sales]) assert.equal((await call('POST', '/artist-portfolio/stories/upload', who, { fileName: 'a.jpg', size: 10 })).status, 403, who.user.name);
});

console.log('Posting');
let photoStory = '';
let photoUrl = '';
await check('her photo goes to Dropbox in pieces (a month folder, her name); it is up once its last piece is in', async () => {
  const bytes = JPEG(5 * 1024 * 1024); // more than one piece
  const { start, finish } = await post(nihala, 'IMG_2041.jpeg', bytes, '  Bridal  trial ');
  assert.equal(start.status, 201, start.text);
  assert.equal(start.body.kind, 'story');
  assert.equal(start.body.chunkBytes, 4 * 1024 * 1024);
  assert.equal(finish.status, 201, finish.text);
  const s = finish.body.story;
  assert.equal(s.id, start.body.storyId);
  assert.equal(s.caption, 'Bridal trial');
  assert.equal(s.mediaType, 'photo');
  assert.equal(s.live, true);
  assert.equal((new Date(s.expiresAt) - new Date(s.at)) / 3600e3, 24);
  assert.match(s.url, new RegExp(`^${origin}/api/artist-portfolio/story-file/[\\w-]+\\.[\\w-]+$`));
  assert.equal(s.poster, s.url, 'a photo is its own picture');
  const rec = await Story.findById(s.id).lean();
  assert.match(rec.path, /^\/Team N Works\/Stories\/\d{4}-\d{2}\/Story \d{4}-\d{2}-\d{2} Nihala \d{6}\.jpg$/);
  assert.equal(dbx.files.get(rec.path).length, bytes.length, 'the whole file is in Dropbox');
  assert.ok(!JSON.stringify(finish.body).includes('Team N Works'), 'the Dropbox place never reaches the app');
  photoStory = s.id;
  photoUrl = s.url;
});
await check('not up while it is being sent; at most 3 at once; wrong or too big refused; the wrong bytes refused', async () => {
  const half = await send(fida, '/artist-portfolio/stories/upload', { fileName: 'a.jpg' }, JPEG(), { finish: false });
  assert.equal(half.start.status, 201);
  assert.equal(await ringOf(sana, fida).then((r) => r?.stories.some((x) => x.id === half.start.body.storyId) ?? false), false);
  for (let i = 0; i < 2; i += 1) assert.equal((await call('POST', '/artist-portfolio/stories/upload', fida, { fileName: 'b.jpg', size: 10 })).status, 201);
  assert.equal((await call('POST', '/artist-portfolio/stories/upload', fida, { fileName: 'c.jpg', size: 10 })).status, 429);
  await Story.deleteMany({ employeeId: fida.emp._id, status: 'uploading' });
  assert.equal((await call('POST', '/artist-portfolio/stories/upload', nihala, { fileName: 'big.mp4', size: 200 * 1024 * 1024 })).status, 400, 'too big');
  assert.equal((await call('POST', '/artist-portfolio/stories/upload', nihala, { fileName: 'a.heic', size: 10 })).status, 400, 'HEIC');
  assert.equal((await call('POST', '/artist-portfolio/stories/upload', nihala, { fileName: 'a.gif', size: 10 })).status, 400);
  const fake = await post(nihala, 'trick.mp4', JPEG());
  assert.equal(fake.piece?.status, 415, 'a photo named .mp4');
  await Story.deleteMany({ employeeId: nihala.emp._id, status: 'uploading' });
});
await check('she deletes it while it is being sent: the file that arrives after is removed', async () => {
  const half = await send(nihala, '/artist-portfolio/stories/upload', { fileName: 'oops.jpg' }, JPEG(), { finish: false });
  assert.equal((await call('DELETE', `/artist-portfolio/stories/${half.start.body.storyId}`, nihala)).status, 200);
  const f = await call('POST', `/artist-portfolio/uploads/${half.start.body.id}/finish`, nihala);
  assert.equal(f.status, 410);
  assert.ok(dbx.deleted.some((p) => p.endsWith('.jpg') && p.includes('/Stories/')));
});
let videoStory = '';
await check('a video: up at once; its picture is a frame of it, saved next to it in Dropbox', async () => {
  const { finish } = await post(nihala, 'VID_77.MOV', MP4(), 'Saree draping');
  assert.equal(finish.status, 201, finish.text);
  assert.equal(finish.body.story.mediaType, 'video');
  videoStory = finish.body.story.id;
  await idle();
  const rec = await Story.findById(videoStory).lean();
  assert.match(rec.path, /\.mov$/);
  assert.equal(rec.posterPath, rec.path.replace(/\.mov$/, ' (cover).jpg'));
  assert.ok(dbx.files.has(rec.posterPath));
  assert.equal(framesAsked.length, 1);
  assert.match(framesAsked[0], /^https:\/\/e2e\d+\.dl\.dropboxusercontent\.com\//, 'the frame is read from Dropbox\'s own link');
  const mine = (await ringOf(nihala, nihala)).stories.find((x) => x.id === videoStory);
  assert.match(mine.poster, /\/story-file\//);
  assert.notEqual(mine.poster, mine.url);
});

console.log('Opening the files');
await check('a browser gets the file through our server (byte ranges for the player); no login needed, only the address', async () => {
  const r = await open(photoUrl);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/jpeg');
  const body = Buffer.from(await r.arrayBuffer());
  assert.equal(body.length, 5 * 1024 * 1024 + 12);
  const v = (await ringOf(sana, nihala)).stories.find((x) => x.id === videoStory);
  const part = await open(v.url, { range: 'bytes=0-99' });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), `bytes 0-99/${MP4().length}`);
  assert.equal((await part.arrayBuffer()).byteLength, 100);
  const poster = await open(v.poster);
  assert.equal(poster.status, 200);
  assert.equal(Buffer.from(await poster.arrayBuffer()).toString('latin1', 12), 'a frame');
});
await check('the phone app is sent straight on to Dropbox (the video never passes through our server)', async () => {
  const v = (await ringOf(sana, nihala, { ua: DART })).stories.find((x) => x.id === videoStory);
  const r = await open(v.url);
  assert.equal(r.status, 302);
  assert.match(r.headers.get('location'), /^https:\/\/e2e\d+\.dl\.dropboxusercontent\.com\//);
  // the same Dropbox link for a while (one call to Dropbox, not one per viewer)
  const again = await open((await ringOf(fida, nihala, { ua: DART })).stories.find((x) => x.id === videoStory).url);
  assert.equal(again.headers.get('location'), r.headers.get('location'));
});
await check('a changed address, a login switched off, or a story gone: nothing opens', async () => {
  const [payload, sig] = photoUrl.split('/').pop().split('.');
  const body = JSON.parse(Buffer.from(payload, 'base64url').toString());
  const forged = Buffer.from(JSON.stringify({ ...body, s: videoStory })).toString('base64url');
  assert.equal((await open(`${base}/artist-portfolio/story-file/${forged}.${sig}`)).status, 403);
  assert.equal((await open(`${base}/artist-portfolio/story-file/nonsense`)).status, 403);
  const theirs = (await ringOf(leaver, nihala)).stories[0].url;
  await User.updateOne({ _id: leaver.user._id }, { $set: { active: false } });
  const off = await open(theirs);
  assert.equal(off.status, 403);
  assert.equal((await off.json()).code, 'expired');
});

console.log('The rings');
await check('hers first; a colleague sees her ring unseen → seen; her own views are not counted; she sees who', async () => {
  const mine = await rings(nihala);
  assert.equal(mine[0].employeeId, nihala.id);
  assert.equal(mine[0].mine, true);
  assert.equal(mine[0].stories.length, 2);
  assert.equal(mine[0].stories[0].id, photoStory, 'oldest first');
  let r = await ringOf(sana, nihala);
  assert.equal(r.seen, false);
  assert.equal(r.name, 'Nihala P T');
  assert.equal(r.stories[0].views, undefined, 'views are hers to see');
  assert.equal((await call('POST', `/artist-portfolio/stories/${photoStory}/seen`, sana)).status, 204);
  assert.equal((await call('POST', `/artist-portfolio/stories/${photoStory}/seen`, sana)).status, 204);
  assert.equal((await call('POST', `/artist-portfolio/stories/${photoStory}/seen`, nihala)).status, 204);
  r = await ringOf(sana, nihala);
  assert.equal(r.stories[0].seen, true);
  assert.equal(r.seen, false, 'the video is still unseen');
  assert.equal((await ringOf(nihala, nihala)).stories[0].views, 1);
  const v = await call('GET', `/artist-portfolio/stories/${photoStory}/viewers`, nihala);
  assert.deepEqual(v.body.viewers.map((x) => x.name), ['Sana Hair']);
  assert.equal((await call('GET', `/artist-portfolio/stories/${photoStory}/viewers`, sana)).status, 404, 'only hers');
});
await check('a work uploaded / approved to the gallery is never a story by itself — her story is only what she posts', async () => {
  for (const who of [sana, fida, cd, mkt, admin]) assert.equal(await ringOf(who, fida), undefined, `no ring for Fida's fresh works (${who.user.name})`);
  assert.equal(await ringOf(nihala, sana), undefined, 'nor for Sana, credited on one');
  const all = JSON.stringify(await rings(mkt));
  for (const hidden of ['Amina', 'BK-1', FRESH, FRESHPHOTO, '.mp4?rlkey', 'Team N Works', 'dropboxusercontent']) assert.ok(!all.includes(hidden), hidden);
  assert.equal(await Story.countDocuments({ source: 'work' }), 0, 'reading the rings makes none');
  assert.deepEqual((await call('GET', `/artist-portfolio/people/${fida.id}/stories`, sana)).body.stories, [], 'nor on her Portfolio');
});
await check('a work story made before (the old automatic kind) never shows, and cannot be seen, deleted, taken down or kept', async () => {
  const old = (
    await Story.collection.insertOne({
      employeeId: fida.emp._id, source: 'work', itemId: new mongoose.Types.ObjectId(FRESH), status: 'active', mediaType: 'video', path: '', posterPath: '', caption: '',
      postedAt: new Date(), expiresAt: new Date(Date.now() + 20 * 3600e3), views: [], viewCount: 0, createdAt: new Date(), updatedAt: new Date(),
    })
  ).insertedId;
  const id = String(old);
  for (const who of [fida, sana, cd]) assert.equal(await ringOf(who, fida), undefined, who.user.name);
  assert.deepEqual((await call('GET', `/artist-portfolio/people/${fida.id}/stories`, fida)).body.stories, []);
  assert.ok(!JSON.stringify((await call('GET', '/artist-portfolio/stories/archive', fida)).body).includes(id), 'not in her archive');
  assert.equal((await call('POST', `/artist-portfolio/stories/${id}/seen`, sana)).status, 204);
  assert.equal((await Story.findById(old).lean()).viewCount, 0, 'no view counted');
  assert.equal((await call('GET', `/artist-portfolio/stories/${id}/viewers`, fida)).status, 404);
  assert.equal((await call('DELETE', `/artist-portfolio/stories/${id}`, fida)).status, 404);
  assert.equal((await call('PUT', `/artist-portfolio/stories/${id}/remove`, cd, { reason: 'quality' })).status, 404);
  assert.equal((await call('POST', '/artist-portfolio/highlights', fida, { title: 'Old', storyIds: [id] })).status, 409);
  assert.equal(await Item.countDocuments({ _id: { $in: [FRESH, FRESHPHOTO].map((x) => new mongoose.Types.ObjectId(x)) }, status: 'published' }), 2, 'the works stay in the gallery');
  await Story.deleteOne({ _id: old });
});

console.log('Taken down');
await check('the CD takes her story down with a reason; she is told why; it is gone; its file removed from Dropbox', async () => {
  const { finish } = await post(nihala, 'selfie.jpg', JPEG(), 'Selfie with the bride');
  const id = finish.body.story.id;
  const path = (await Story.findById(id).lean()).path;
  const url = (await ringOf(sana, nihala)).stories.find((x) => x.id === id).url;
  assert.equal((await call('PUT', `/artist-portfolio/stories/${id}/remove`, mkt, { reason: 'privacy' })).status, 403, 'Marketing does not');
  assert.equal((await call('PUT', `/artist-portfolio/stories/${id}/remove`, sana, { reason: 'privacy' })).status, 403, 'a colleague does not');
  assert.equal((await call('PUT', `/artist-portfolio/stories/${id}/remove`, cd, {})).status, 400, 'a reason');
  const r = await call('PUT', `/artist-portfolio/stories/${id}/remove`, cd, { reason: 'privacy', note: 'Her face shows' });
  assert.equal(r.status, 200, r.text);
  assert.ok(!(await ringOf(sana, nihala)).stories.some((s) => s.id === id));
  assert.ok(dbx.deleted.includes(path), 'its file removed');
  assert.equal((await open(url)).status, 404, 'its address no longer opens');
  assert.equal((await Story.findById(id).lean()).fileGone, true);
  const told = await Notification.find({ type: 'story_removed' }).lean();
  const toHer = told.find((x) => String(x.recipient) === String(nihala.user._id));
  assert.ok(toHer, 'she is told');
  assert.match(toHer.body, /Cyra CD took down your story: Shows the bride or a client without their OK — "Her face shows"/);
  assert.equal(toHer.link, '/portfolio');
  assert.ok(told.some((x) => String(x.recipient) === String(admin.user._id)), 'admins get their copy');
  assert.equal((await call('PUT', `/artist-portfolio/stories/${id}/remove`, cd, { reason: 'privacy' })).status, 404, 'already down');
});
await check('never her own (she deletes it); admin may take one down too', async () => {
  const { finish } = await post(cd, 'cd.jpg', JPEG());
  assert.equal((await call('PUT', `/artist-portfolio/stories/${finish.body.story.id}/remove`, cd, { reason: 'quality' })).status, 403);
  assert.equal((await call('DELETE', `/artist-portfolio/stories/${finish.body.story.id}`, cd)).status, 200);
  const mine = (await post(fida, 'fida.jpg', JPEG())).finish.body.story.id;
  assert.equal((await call('PUT', `/artist-portfolio/stories/${mine}/remove`, admin, { reason: 'offtopic' })).status, 200);
  assert.equal(await ringOf(sana, fida), undefined);
});
await check('she deletes her own (its file too); never a colleague\'s', async () => {
  const { finish } = await post(nihala, 'mine.jpg', JPEG());
  const path = (await Story.findById(finish.body.story.id).lean()).path;
  assert.equal((await call('DELETE', `/artist-portfolio/stories/${finish.body.story.id}`, sana)).status, 404);
  assert.equal((await call('DELETE', `/artist-portfolio/stories/${finish.body.story.id}`, nihala)).status, 200);
  assert.ok(dbx.deleted.includes(path));
  assert.equal(await Story.countDocuments({ _id: finish.body.story.id }), 0);
});

console.log('Highlights');
let bridal = '';
await check('she keeps stories as a named Highlight; colleagues see it on her Portfolio; never another\'s stories', async () => {
  assert.equal((await call('POST', '/artist-portfolio/highlights', nihala, { title: 'Bridal', storyIds: [] })).status, 400);
  assert.equal((await call('POST', '/artist-portfolio/highlights', nihala, { title: '', storyIds: [photoStory] })).status, 400);
  const fidaOwn = (await post(fida, 'fida2.jpg', JPEG())).finish.body.story.id;
  assert.equal((await call('POST', '/artist-portfolio/highlights', nihala, { title: 'Bridal', storyIds: [fidaOwn] })).status, 409, 'Fida\'s');
  const h = await call('POST', '/artist-portfolio/highlights', nihala, { title: 'Bridal', storyIds: [photoStory] });
  assert.equal(h.status, 201, h.text);
  assert.equal(h.body.count, 1);
  assert.match(h.body.cover, /\/story-file\//);
  assert.equal((await open(h.body.cover)).status, 200, 'its cover opens');
  bridal = h.body.id;
  const page = await call('GET', `/artist-portfolio/people/${nihala.id}/stories`, sana);
  assert.equal(page.status, 200);
  assert.deepEqual(page.body.highlights.map((x) => x.title), ['Bridal']);
  assert.equal(page.body.mine, false);
  assert.equal(page.body.stories.length, 2);
  const opened = await call('GET', `/artist-portfolio/highlights/${bridal}`, mkt);
  assert.deepEqual(opened.body.stories.map((s) => s.id), [photoStory]);
  assert.equal((await open(opened.body.stories[0].url)).status, 200);
  assert.equal((await call('PUT', `/artist-portfolio/highlights/${bridal}`, sana, { title: 'Mine now' })).status, 404, 'not hers');
  assert.equal((await call('GET', `/artist-portfolio/highlights/${bridal}`, sales)).status, 403);
});
await check('after its 24 hours a story is KEPT (record and Dropbox files), in a Highlight or not — only a never-sent upload and an old automatic work story are cleaned up', async () => {
  const video = await Story.findById(videoStory).lean();
  await Story.updateMany({ _id: { $in: [photoStory, video._id] } }, { $set: { postedAt: ago(80), expiresAt: ago(56) } });
  assert.equal(await ringOf(sana, nihala), undefined, 'out of the rings');
  const kept = await call('GET', `/artist-portfolio/highlights/${bridal}`, sana);
  assert.deepEqual(kept.body.stories.map((s) => s.id), [photoStory]);
  assert.equal((await open(kept.body.stories[0].url)).status, 200, 'still opens in the Highlight');
  const stale = await Story.create({ employeeId: nihala.emp._id, source: 'own', status: 'uploading', mediaType: 'photo' });
  await Story.collection.updateOne({ _id: stale._id }, { $set: { createdAt: ago(30) } });
  const oldWork = await Story.collection.insertOne({ employeeId: fida.emp._id, source: 'work', status: 'active', mediaType: 'video', path: '', postedAt: ago(100), expiresAt: ago(76) });
  _resetStorySweep();
  const done = await sweepStories(new Date());
  assert.equal(done.uploads, 1);
  assert.equal(done.expired, 1, 'the old work story (no file)');
  assert.equal(await Story.countDocuments({ _id: oldWork.insertedId }), 0);
  assert.ok(await Story.exists({ _id: video._id }), 'the video: in no Highlight — kept all the same');
  assert.ok(dbx.files.has(video.path) && dbx.files.has(video.posterPath), 'its file and its picture stay in Dropbox');
  const u = await call('PUT', `/artist-portfolio/highlights/${bridal}`, nihala, { remove: [photoStory], title: 'Bridal looks' });
  assert.equal(u.status, 200);
  assert.equal(u.body.title, 'Bridal looks');
  assert.equal(u.body.count, 0);
  await sweepStories(new Date(Date.now() + 400 * 24 * 3600e3)); // a year on
  const photo = await Story.findById(photoStory).lean();
  assert.ok(photo, 'out of the Highlight, a year on — still kept');
  assert.ok(dbx.files.has(photo.path));
  assert.ok(await Story.exists({ _id: video._id }));
  assert.equal((await call('DELETE', `/artist-portfolio/highlights/${bridal}`, nihala)).status, 200);
  assert.equal(await Highlight.countDocuments({}), 0);
});
let archived = '';
await check('the archive: every story of hers she can put in a Highlight (newest first; never one taken down)', async () => {
  const { finish } = await post(nihala, 'arch.png', Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG\r\n\x1a\n'), Buffer.alloc(400, 1)]));
  assert.equal(finish.status, 201, finish.text);
  archived = finish.body.story.id;
  const a = await call('GET', '/artist-portfolio/stories/archive', nihala);
  assert.equal(a.status, 200);
  assert.deepEqual(a.body.stories.map((s) => s.id), [archived, videoStory, photoStory]);
  assert.equal((await call('GET', '/artist-portfolio/stories/archive', mkt)).status, 403);
});

console.log('The Stories tab (the Creative Director)');
const library = (who, query = '') => call('GET', `/artist-portfolio/manage/stories${query}`, who);
await check('only the Creative Director and admin see it; not the artists, Marketing, leadership or sales', async () => {
  for (const who of [cd, admin]) assert.equal((await library(who)).status, 200, who.user.name);
  for (const who of [nihala, fida, mkt, ceo, sales]) assert.equal((await library(who)).status, 403, who.user.name);
  assert.equal((await library()).status, 401);
});
let fidaStory = '';
await check('every story the artists posted — up now or past its 24 hours — newest first, with who, views, Highlights and its Dropbox file', async () => {
  const r = await library(cd);
  const ids = r.body.stories.map((s) => s.id);
  const expected = (await Story.find({ status: 'active', source: 'own', fileGone: { $ne: true }, path: { $ne: '' } }).sort({ postedAt: -1, _id: -1 }).lean()).map((s) => String(s._id));
  assert.deepEqual(ids, expected);
  assert.equal(ids[0], archived);
  assert.ok(ids.includes(videoStory) && ids.includes(photoStory), 'past their 24 hours: still here');
  fidaStory = r.body.stories.find((s) => s.employeeId === fida.id)?.id ?? '';
  assert.ok(fidaStory, 'Fida\'s too');
  for (const gone of await Story.find({ status: 'removed' }).select('_id').lean()) assert.ok(!ids.includes(String(gone._id)), 'never one taken down');
  const v = r.body.stories.find((s) => s.id === videoStory);
  assert.equal(v.name, 'Nihala P T');
  assert.equal(v.mediaType, 'video');
  assert.equal(v.live, false);
  assert.equal(v.seen, true, 'opening it here counts no view');
  assert.equal(v.caption, 'Saree draping');
  assert.match(v.dropboxPath, /^\/Team N Works\/Stories\/\d{4}-\d{2}\/Story .+ Nihala \d{6}\.mov$/);
  assert.equal((await open(v.url)).status, 200, 'it opens');
  assert.equal((await open(v.poster)).status, 200, 'its picture opens');
  assert.equal(r.body.stories.find((s) => s.id === archived).live, true);
  assert.equal(r.body.total, ids.length);
  assert.equal(r.body.hasMore, false);
  assert.deepEqual(r.body.artists.map((a) => [a.name, a.count]), [['Fida', 1], ['Nihala P T', 3]]);
  assert.equal(r.body.months.reduce((n, m) => n + m.count, 0), ids.length);
  assert.ok(r.body.reasons.some((x) => x.key === 'privacy'));
});
await check('by artist, photo / video, month and page — a bad filter is ignored', async () => {
  assert.deepEqual((await library(cd, `?artist=${fida.id}`)).body.stories.map((s) => s.id), [fidaStory]);
  assert.deepEqual((await library(cd, `?artist=${nihala.id}&type=video`)).body.stories.map((s) => s.id), [videoStory]);
  const month = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 7);
  assert.ok((await library(cd, `?month=${month}`)).body.stories.some((s) => s.id === archived));
  assert.deepEqual((await library(cd, '?month=2020-01')).body.stories, []);
  const two = await library(cd, '?page=2');
  assert.deepEqual(two.body.stories, []);
  assert.equal(two.body.page, 2);
  assert.equal((await library(cd, '?artist=x&type=reel&page=-1')).body.total, (await library(cd)).body.total);
});
await check('the CD deletes one past its 24 hours (its Dropbox file and her Highlight too); one still up is taken down instead', async () => {
  const h = await call('POST', '/artist-portfolio/highlights', nihala, { title: 'Old', storyIds: [photoStory, videoStory] });
  assert.equal(h.status, 201, h.text);
  const before = (await library(cd)).body.stories.find((s) => s.id === photoStory);
  assert.equal(before.inHighlight, true);
  assert.equal((await call('DELETE', `/artist-portfolio/manage/stories/${archived}`, cd)).status, 409, 'still up');
  for (const who of [nihala, mkt, ceo]) assert.equal((await call('DELETE', `/artist-portfolio/manage/stories/${photoStory}`, who)).status, 403, who.user.name);
  const path = (await Story.findById(photoStory).lean()).path;
  const r = await call('DELETE', `/artist-portfolio/manage/stories/${photoStory}`, cd);
  assert.equal(r.status, 200, r.text);
  assert.equal(await Story.countDocuments({ _id: photoStory }), 0);
  assert.ok(!dbx.files.has(path), 'its file is gone from Dropbox');
  assert.ok(!(await library(cd)).body.stories.some((s) => s.id === photoStory));
  assert.deepEqual((await call('GET', `/artist-portfolio/highlights/${h.body.id}`, nihala)).body.stories.map((s) => s.id), [videoStory], 'out of her Highlight');
  assert.equal((await call('DELETE', `/artist-portfolio/manage/stories/${photoStory}`, cd)).status, 404, 'already gone');
  assert.equal(await Notification.countDocuments({ type: 'story_removed', recipient: nihala.user._id }), 1, 'no new notice (only the earlier take-down)');
  assert.equal((await call('DELETE', `/artist-portfolio/highlights/${h.body.id}`, nihala)).status, 200);
});
await check('she deletes her own: gone from the Stories tab too', async () => {
  assert.equal((await call('DELETE', `/artist-portfolio/stories/${archived}`, nihala)).status, 200);
  assert.ok(!(await library(admin)).body.stories.some((s) => s.id === archived));
});

console.log('Her profile photo');
await check('she sets her own photo: it is kept in Cloudinary (not Dropbox) and is her photo everywhere', async () => {
  const bytes = JPEG(3000);
  const r = await setPhoto(nihala, bytes);
  assert.equal(r.status, 201, r.text);
  assert.match(r.body.photo, CLD_PHOTO);
  assert.ok(r.body.photo.includes(nihala.id), 'named by her employee id, never her name');
  assert.equal(r.body.photoMine, true);
  assert.equal((await Employee.findById(nihala.emp._id).lean()).profileImage, r.body.photo);
  assert.deepEqual(cld.kept.get(publicIdOf(r.body.photo)), bytes);
  assert.ok(![...dbx.files.keys()].some((p) => p.includes('/Profile photos/')), 'nothing in Dropbox');
  const me = await call('GET', '/artist-portfolio/me', nihala);
  assert.ok(JSON.stringify(me.body).includes('"photoMine":true'));
  assert.equal((await call('GET', `/artist-portfolio/people/${nihala.id}/stories`, sana)).body.photoMine, true);
  // a new one replaces it: the old one is removed from Cloudinary
  const second = await setPhoto(nihala, Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG\r\n\x1a\n'), Buffer.alloc(300, 2)]), { name: 'me2.png', type: 'image/png' });
  assert.equal(second.status, 201, second.text);
  assert.notEqual(second.body.photo, r.body.photo);
  assert.ok(cld.removed.includes(publicIdOf(r.body.photo)));
  assert.equal(await ArtistPhoto.countDocuments({ employeeId: nihala.emp._id }), 1);
  // taken off
  assert.equal((await call('DELETE', '/artist-portfolio/me/photo', nihala)).status, 200);
  assert.equal((await Employee.findById(nihala.emp._id).lean()).profileImage, '');
  assert.ok(cld.removed.includes(publicIdOf(second.body.photo)));
  assert.equal(await ArtistPhoto.countDocuments({ employeeId: nihala.emp._id }), 0);
});
await check('an older app (pieces into Dropbox): the photo is copied into Cloudinary and its Dropbox file removed', async () => {
  const { start, finish } = await send(nihala, '/artist-portfolio/me/photo/upload', { fileName: 'me.jpg' }, JPEG(3000));
  assert.equal(start.status, 201, start.text);
  assert.equal(start.body.kind, 'profile');
  assert.equal(finish.status, 201, finish.text);
  assert.match(finish.body.photo, CLD_PHOTO);
  assert.equal((await Employee.findById(nihala.emp._id).lean()).profileImage, finish.body.photo);
  // Cloudinary was given Dropbox's short-lived link to the file, and the file was then removed from Dropbox
  const path = dbx.links.get(cld.sources.at(-1));
  assert.match(path, /^\/Team N Works\/Profile photos\/Nihala P T \d{4}-\d{2}-\d{2} \d{6}\.jpg$/);
  assert.ok(dbx.deleted.includes(path));
  assert.ok(![...dbx.files.keys()].some((p) => p.includes('/Profile photos/')));
  assert.equal((await call('DELETE', '/artist-portfolio/me/photo', nihala)).status, 200);
  assert.ok(cld.removed.includes(publicIdOf(finish.body.photo)));
});
await check('a photo she set in Dropbox before still shows; replacing or taking it off removes its Dropbox file', async () => {
  const OLD = '/Team N Works/Profile photos/Nihala P T old.jpg';
  const setOld = async () => {
    const token = crypto.randomBytes(16).toString('hex');
    dbx.files.set(OLD, JPEG(500));
    await ArtistPhoto.create({ employeeId: nihala.emp._id, token, path: OLD, bytes: 512 });
    const photo = `${origin}/api/artist-portfolio/photos/${token}`;
    await Employee.updateOne({ _id: nihala.emp._id }, { $set: { profileImage: photo } });
    return photo;
  };
  const old = await setOld();
  const pic = await open(old);
  assert.equal(pic.status, 200);
  assert.equal(pic.headers.get('content-type'), 'image/jpeg');
  assert.equal((await call('GET', `/artist-portfolio/people/${nihala.id}/stories`, sana)).body.photoMine, true);
  const r = await setPhoto(nihala, JPEG());
  assert.equal(r.status, 201, r.text);
  assert.ok(dbx.deleted.includes(OLD));
  assert.equal((await open(old)).status, 404);
  assert.equal((await call('DELETE', '/artist-portfolio/me/photo', nihala)).status, 200);
  // taken off while it is still the Dropbox one
  const again = await setOld();
  dbx.deleted.length = 0;
  assert.equal((await call('DELETE', '/artist-portfolio/me/photo', nihala)).status, 200);
  assert.ok(dbx.deleted.includes(OLD));
  assert.equal((await open(again)).status, 404);
  assert.equal(await ArtistPhoto.countDocuments({ employeeId: nihala.emp._id }), 0);
});
await check('a Cloudinary record is never served from our Dropbox address', async () => {
  const r = await setPhoto(nihala, JPEG());
  const p = await ArtistPhoto.findOne({ employeeId: nihala.emp._id, current: true }).lean();
  assert.equal(p.url, r.body.photo);
  assert.equal((await open(`${base}/artist-portfolio/photos/${p.token}`)).status, 404);
  assert.equal((await call('DELETE', '/artist-portfolio/me/photo', nihala)).status, 200);
});
await check('Cloudinary down: nothing changes (said plainly); a removal it refused is tried again by the clean-up', async () => {
  cld.failSave = true;
  try {
    const r = await setPhoto(nihala, JPEG());
    assert.equal(r.status, 502);
    assert.match(r.body.message, /could not be saved/);
    assert.equal((await Employee.findById(nihala.emp._id).lean()).profileImage, '');
    assert.equal(await ArtistPhoto.countDocuments({ employeeId: nihala.emp._id }), 0);
  } finally {
    cld.failSave = false;
  }
  const first = await setPhoto(nihala, JPEG());
  cld.failRemove = true;
  try {
    assert.equal((await setPhoto(nihala, JPEG())).status, 201);
  } finally {
    cld.failRemove = false;
  }
  assert.equal(await ArtistPhoto.countDocuments({ employeeId: nihala.emp._id, current: false }), 1, 'kept until its file is gone');
  _resetStorySweep();
  const done = await sweepStories(new Date());
  assert.equal(done.photos, 1);
  assert.ok(cld.removed.includes(publicIdOf(first.body.photo)));
  assert.equal(await ArtistPhoto.countDocuments({ employeeId: nihala.emp._id }), 1);
  assert.equal((await call('DELETE', '/artist-portfolio/me/photo', nihala)).status, 200);
});
await check('HR\'s photo stays HR\'s to change; a video, a big file or a photo of someone else\'s address is refused', async () => {
  assert.equal((await call('DELETE', '/artist-portfolio/me/photo', sana)).status, 409);
  assert.equal((await Employee.findById(sana.emp._id).lean()).profileImage, HR_PHOTO);
  assert.equal((await setPhoto(sana, MP4(), { name: 'a.jpg', type: 'image/jpeg' })).status, 415, 'a video named .jpg');
  assert.equal((await setPhoto(sana, MP4(), { name: 'a.mp4', type: 'video/mp4' })).status, 415);
  assert.equal((await setPhoto(sana, JPEG(11 * 1024 * 1024))).status, 413);
  assert.equal((await setPhoto(sana, null)).status, 400, 'no photo in the form');
  assert.equal((await setPhoto(sana, JPEG(), { field: 'image' })).status, 415, 'the wrong field');
  assert.equal((await Employee.findById(sana.emp._id).lean()).profileImage, HR_PHOTO);
  // the older app's way refuses the same
  assert.equal((await call('POST', '/artist-portfolio/me/photo/upload', sana, { fileName: 'a.jpg', size: 11 * 1024 * 1024 })).status, 400);
  assert.equal((await call('POST', '/artist-portfolio/me/photo/upload', sana, { fileName: 'a.mp4', size: 10 })).status, 400);
  const fake = await send(sana, '/artist-portfolio/me/photo/upload', { fileName: 'a.jpg' }, MP4());
  assert.equal(fake.piece?.status, 415, 'a video named .jpg');
  assert.equal((await Employee.findById(sana.emp._id).lean()).profileImage, HR_PHOTO);
  // a profile address someone typed in (HR could paste one) — ours or one in her Cloudinary folder: not hers to take off
  await Employee.updateOne({ _id: fida.emp._id }, { $set: { profileImage: `${origin}/api/artist-portfolio/photos/${'a'.repeat(32)}` } });
  assert.equal((await call('DELETE', '/artist-portfolio/me/photo', fida)).status, 409);
  await Employee.updateOne({ _id: fida.emp._id }, { $set: { profileImage: 'https://res.cloudinary.com/x/image/upload/v1/team_n_profile_photos/someone.jpg' } });
  assert.equal((await call('DELETE', '/artist-portfolio/me/photo', fida)).status, 409);
  for (const who of [mkt, ceo]) {
    assert.equal((await setPhoto(who, JPEG())).status, 403);
    assert.equal((await call('POST', '/artist-portfolio/me/photo/upload', who, { fileName: 'a.jpg', size: 10 })).status, 403);
  }
  assert.equal((await setPhoto(null, JPEG())).status, 401);
  assert.equal((await open(`${base}/artist-portfolio/photos/../../stories`)).status, 404);
});
await check('only another\'s upload: nobody sends pieces into hers', async () => {
  const half = await send(nihala, '/artist-portfolio/me/photo/upload', { fileName: 'p.jpg' }, JPEG(), { finish: false });
  const r = await fetch(`${base}/artist-portfolio/uploads/${half.start.body.id}/finish`, { method: 'POST', headers: { authorization: `Bearer ${sana.token}` } });
  assert.equal(r.status, 404);
});

console.log('Dropbox not connected');
await check('nothing can be sent (said plainly); the stories still read', async () => {
  dropboxOff();
  try {
    const s = await call('POST', '/artist-portfolio/stories/upload', nihala, { fileName: 'a.jpg', size: 10 });
    assert.equal(s.status, 409);
    assert.match(s.body.message, /Dropbox is not connected/);
    assert.equal((await call('POST', '/artist-portfolio/me/photo/upload', nihala, { fileName: 'a.jpg', size: 10 })).status, 409);
    // her profile photo does not need Dropbox any more
    const p = await setPhoto(nihala, JPEG());
    assert.equal(p.status, 201, p.text);
    assert.equal((await call('DELETE', '/artist-portfolio/me/photo', nihala)).status, 200);
    const r = await call('GET', '/artist-portfolio/stories', nihala);
    assert.equal(r.status, 200);
    assert.equal(r.body.canPost, false);
  } finally {
    dropboxOn();
  }
});

assert.ok(dbx.asked.every((p) => ['files/upload_session/start', 'files/upload_session/append_v2', 'files/upload_session/finish', 'files/upload', 'files/get_temporary_link', 'files/delete_v2'].includes(p)), `only these were asked of Dropbox: ${[...new Set(dbx.asked)]}`);
noCloudinary();
server.close();
dropbox.close();
await mongoose.connection.dropDatabase();
await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) {
  console.log(failures.map((f) => `  - ${f}`).join('\n'));
  process.exit(1);
}
