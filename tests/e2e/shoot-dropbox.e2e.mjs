// End-to-end check of a shoot's DROPBOX FOLDER and the gallery's company copies (Portfolio automation, 2026-12-17) against a THROWAWAY
// local MongoDB (needs a mongod on 127.0.0.1:27099; refuses anything else, drops its database first) and a stand-in Dropbox:
//
//   node tests/e2e/shoot-dropbox.e2e.mjs
//
// shoot number + folder (own shoots under Shoots/, booking shoots inside the bride's work folder) + raw upload page → raw footage picked up
// → a desktop file in "02 Edits" attaches to its edit by name (others wait as unsorted) → approve copies to "03 Final" → editors with a
// Dropbox email join the folder and leave it 14 days after completion → pasted gallery videos copied into the company Dropbox (dry run,
// start, resume, failures) → storage card. With Dropbox off everything falls back to pasted links.
import assert from 'node:assert/strict';
import http from 'node:http';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
process.env.MARKETING_TEAM_FROM_HR = 'off';
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'DROPBOX_ACCESS_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN', 'DROPBOX_API_URL', 'DROPBOX_CONTENT_URL', 'DROPBOX_TOKEN_URL', 'DROPBOX_ROOT', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'PORTFOLIO_AUTOMATION']) process.env[k] = '';
await mongoose.connect('mongodb://127.0.0.1:27099/shoot_dropbox_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const User = await imp('models/User.js');
const Employee = await imp('models/Employee.js');
const Booking = await imp('models/Booking.js');
const MarketingAsset = await imp('models/MarketingAsset.js');
const MarketingShoot = await imp('models/MarketingShoot.js');
const PortfolioItem = await imp('models/PortfolioItem.js');
const ShootEdit = await imp('models/ShootEdit.js');
const { MarketingTeamMember, MarketingRole, MarketingMemberRole } = await import(new URL('models/MarketingEod.js', root));
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
const { istDay, addDays } = await import(new URL('utils/marketingTeamStats.js', root));
const { runPortfolioAutomation, runDropboxPart } = await import(new URL('services/portfolioAutomation.js', root));
const { loadPortfolioSettings, _resetPortfolioSettings } = await import(new URL('services/portfolioSettings.js', root));
await import(new URL('utils/asyncErrors.js', root));
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));

// ── a stand-in Dropbox ──────────────────────────────────────────────────────
const dbx = { folders: new Set(), files: new Map(), requests: [], fail: new Set(), calls: [], links: new Map(), jobs: new Map(), members: new Map(), shared: new Map(), revoked: [] };
const dirOf = (p) => p.slice(0, p.lastIndexOf('/'));
const linkOf = (p) => {
  if (!dbx.links.has(p)) dbx.links.set(p, `https://www.dropbox.com/scl/fi/h${dbx.links.size + 1}/${encodeURIComponent(p.split('/').pop())}?rlkey=k&dl=0`);
  return dbx.links.get(p);
};
const put = (p, size = 1000) => {
  dbx.folders.add(dirOf(p));
  dbx.files.set(p, { size, at: new Date().toISOString() });
};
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
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString() || 'null') ?? {} : {};
    dbx.calls.push(path);
    if (dbx.fail.has(path)) return send(409, { error_summary: `${path}/broken/..` });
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
    if (path === 'sharing/create_shared_link_with_settings') {
      if (!dbx.files.has(body.path) && !dbx.folders.has(body.path)) return send(409, { error_summary: 'path/not_found/..' });
      return send(200, { url: linkOf(body.path) });
    }
    if (path === 'sharing/revoke_shared_link') {
      dbx.revoked.push(body.url);
      return send(200, {});
    }
    if (path === 'files/copy_v2') {
      if (!dbx.files.has(body.from_path)) return send(409, { error_summary: 'from_lookup/not_found/..' });
      put(body.to_path, dbx.files.get(body.from_path).size);
      return send(200, { metadata: { path_display: body.to_path } });
    }
    if (path === 'files/save_url') {
      if (/broken/.test(body.url)) return send(409, { error_summary: 'path/malformed_path/..' });
      if (!/dl=1/.test(body.url) && /dropbox\.com/.test(body.url)) return send(409, { error_summary: 'not a direct link' });
      if (/slow/.test(body.url)) {
        const id = `job${dbx.jobs.size + 1}`;
        dbx.jobs.set(id, { path: body.path, checks: 0, fail: /slowfail/.test(body.url) });
        return send(200, { '.tag': 'async_job_id', async_job_id: id });
      }
      put(body.path, 5000);
      return send(200, { '.tag': 'complete', path_display: body.path, name: body.path.split('/').pop() });
    }
    if (path === 'files/save_url/check_job_status') {
      const j = dbx.jobs.get(body.async_job_id);
      if (!j) return send(409, { error_summary: 'invalid_async_job_id/..' });
      j.checks += 1;
      if (j.checks < 2) return send(200, { '.tag': 'in_progress' });
      if (j.fail) return send(200, { '.tag': 'failed', failed: { '.tag': 'download_failed' } });
      put(j.path, 7000);
      return send(200, { '.tag': 'complete', path_display: j.path });
    }
    if (path === 'sharing/share_folder') {
      if (!dbx.shared.has(body.path)) dbx.shared.set(body.path, `sf${dbx.shared.size + 1}`);
      return send(200, { '.tag': 'complete', shared_folder_id: dbx.shared.get(body.path), path_lower: body.path.toLowerCase() });
    }
    if (path === 'sharing/add_folder_member') {
      const set = dbx.members.get(body.shared_folder_id) ?? new Set();
      for (const m of body.members) set.add(m.member.email);
      dbx.members.set(body.shared_folder_id, set);
      return send(200, {});
    }
    if (path === 'sharing/remove_folder_member') {
      dbx.members.get(body.shared_folder_id)?.delete(body.member.email);
      return send(200, { '.tag': 'async_job_id', async_job_id: 'rm1' });
    }
    if (path === 'users/get_space_usage') return send(200, { used: 512e9, allocation: { '.tag': 'individual', allocated: 2e12 } });
    return send(409, { error_summary: `unknown/${path}` });
  });
});
dropbox.listen(0, '127.0.0.1');
await new Promise((r) => dropbox.once('listening', r));
const DROPBOX_URL = `http://127.0.0.1:${dropbox.address().port}`;
const dropboxOn = () => Object.assign(process.env, { DROPBOX_ACCESS_TOKEN: 'test-token', DROPBOX_API_URL: DROPBOX_URL, DROPBOX_CONTENT_URL: DROPBOX_URL });
const dropboxOff = () => Object.assign(process.env, { DROPBOX_ACCESS_TOKEN: '', DROPBOX_API_URL: '', DROPBOX_CONTENT_URL: '' });

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/marketing/portfolio', await imp('routes/marketingPortfolioRoutes.js'));
app.use(errorHandler);
// SAFETY: only the local Dropbox stand-in, never the company's Dropbox; no Cloudinary keys
assert.ok(['', 'test-token'].includes(process.env.DROPBOX_ACCESS_TOKEN ?? ''), 'SAFETY: a real Dropbox key was loaded — stopping');
assert.ok(!process.env.DROPBOX_API_URL || /^http:\/\/127\.0\.0\.1:/.test(process.env.DROPBOX_API_URL), 'SAFETY: Dropbox calls must go to the local stand-in');
assert.equal(process.env.CLOUDINARY_API_SECRET ?? '', '', 'SAFETY: Cloudinary keys were loaded — stopping');
for (const k of ['DROPBOX_REFRESH_TOKEN', 'DROPBOX_APP_SECRET']) assert.equal(process.env[k] ?? '', '', `SAFETY: ${k} was loaded — stopping`);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const origin = `http://127.0.0.1:${server.address().port}/api`;
const call = async (method, path, who, body) => {
  const res = await fetch(`${origin}${path}`, { method, headers: { 'content-type': 'application/json', ...(who ? { authorization: `Bearer ${who.token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text };
};
const pf = (m, p, w, b) => call(m, `/marketing/portfolio${p}`, w, b);

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try { await fn(); pass += 1; console.log(`  ✔ ${name}`); } catch (e) { failures.push(name); console.log(`  ✖ ${name}\n      ${String(e.stack ?? e.message).split('\n').slice(0, 14).join('\n      ')}`); }
};

const { default: Role } = await import(new URL('models/Role.js', root));
await Role.updateOne({ key: 'marketing_staff' }, { $setOnInsert: { key: 'marketing_staff', label: 'Marketing staff', permissions: ['marketing'] } }, { upsert: true });
const roleIds = {};
for (const name of ['Video Editor', 'Editor', 'Content Creator', 'Creative Director']) roleIds[name] = (await MarketingRole.create({ name })).id;
let n = 0;
const login = async (key, role, { team = null, extra = {}, dropboxEmail = '' } = {}) => {
  n += 1;
  const emp = await Employee.create({ name: key, department: 'Marketing' });
  const user = await User.create({ name: key, email: `${key.toLowerCase()}${n}@e2e.test`, password: 'secret123', role, employeeId: emp._id, ...extra });
  let member = null;
  if (team) {
    member = await MarketingTeamMember.create({ userId: user._id, name: key, shortName: key, activeFrom: new Date('2026-01-01'), dropboxEmail });
    await MarketingMemberRole.create({ memberId: member._id, roleId: roleIds[team], fromMonth: '2026-01' });
  }
  return { id: String(user._id), name: key, employeeId: String(emp._id), memberId: member ? String(member._id) : null, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const boss = await login('Boss', 'marketing_admin');
const cd = await login('Celine', 'marketing_staff', { team: 'Creative Director', extra: { creativeDirector: true } });
const asha = await login('Asha', 'marketing_staff', { team: 'Video Editor', dropboxEmail: 'Asha.Edits@Example.com' });
const preethi = await login('Preethi', 'marketing_staff', { team: 'Content Creator' });

const today = istDay(new Date());
const S = {};
const shootDoc = (id) => MarketingShoot.findById(id).lean();
const editByTitle = async (shootId, title) => ShootEdit.findOne({ shootId, title }).lean();

await check('Dropbox off: the shoot gets its number, links are pasted as before, "make the folder" says Dropbox is not connected', async () => {
  dropboxOff();
  const r = await pf('POST', '/shoots', boss, { title: 'Offline shoot', shootDate: addDays(today, 5), planned: { reels: 1 } });
  assert.equal(r.status, 201, r.text);
  S.offline = r.body.id;
  const s = await shootDoc(S.offline);
  assert.equal(s.code, 'SH-0001');
  assert.equal(s.dropbox?.path ?? '', '');
  const d = await pf('GET', `/shoots/${S.offline}`, boss);
  assert.equal(d.body.code, 'SH-0001');
  assert.equal(d.body.dropbox.enabled, false);
  assert.equal(d.body.dropbox.ready, false);
  const p = await pf('POST', `/shoots/${S.offline}/dropbox/prepare`, boss);
  assert.equal(p.status, 409);
  assert.match(p.body.message, /not connected/);
  assert.equal(dbx.calls.length, 0, 'no call to Dropbox');
});

await check('a model shoot gets SH-0002 and its folder under Shoots/ with Raw / Edits / Final and a raw upload page; the path only for managers', async () => {
  dropboxOn();
  const r = await pf('POST', '/shoots', preethi, { title: 'Model lookbook', shootDate: today, planned: { reels: 2, stills: 1 } });
  assert.equal(r.status, 201, r.text);
  S.model = r.body.id;
  const s = await shootDoc(S.model);
  assert.equal(s.code, 'SH-0002');
  const base = `/Team N Works/Shoots/${today.slice(0, 7)}/${today} · SH-0002 · Model lookbook`;
  assert.equal(s.dropbox.path, base);
  for (const sub of ['01 Raw', '02 Edits', '03 Final']) assert.ok(dbx.folders.has(`${base}/${sub}`), sub);
  assert.equal(dbx.requests.at(-1).destination, `${base}/01 Raw`);
  assert.equal(dbx.requests.at(-1).title, 'Raw · SH-0002 · Model lookbook');
  assert.equal(s.dropbox.rawRequestUrl, `https://www.dropbox.com/request/${dbx.requests.at(-1).id}`);
  const mine = await pf('GET', `/shoots/${S.model}`, preethi);
  assert.equal(mine.body.dropbox.ready, true);
  assert.equal(mine.body.dropbox.path, '', 'a team member sees the upload page, not the folder path');
  assert.equal(mine.body.dropbox.rawRequestUrl, s.dropbox.rawRequestUrl);
  assert.equal((await pf('GET', `/shoots/${S.model}`, boss)).body.dropbox.path, base);
  S.base = base;
});

const { monthFolderName: mon, dayFolderName: dmy } = await import(new URL('../../utils/workFootage.js', import.meta.url));
await check('a shoot for a booking lives inside the bride\'s work folder', async () => {
  const at = new Date(`${addDays(today, 2)}T06:30:00Z`);
  // Artist → Month → Bride (2026-12-23): the shoot sits in the LEAD artist's folder of the bride (the assistant's own folder is apart)
  const lead = await Employee.create({ name: 'Anagha', department: 'Artist' });
  const asst = await Employee.create({ name: 'Bisna', department: 'Artist' });
  const staff = [{ employeeId: asst._id, artistName: 'Bisna', roleType: 'assistant' }, { employeeId: lead._id, artistName: 'Anagha', roleType: 'lead' }];
  const b = await Booking.create({ customerName: 'Amina K', service: 'Bridal Makeup', bookingNumber: 'BK-7001', status: 'confirmed', selectedDates: [addDays(today, 2)], bookingDate: at, serviceStart: at, serviceEnd: at, totalPrice: 30000, assignedStaff: staff });
  S.booking = String(b._id);
  const r = await pf('POST', '/shoots', boss, { title: 'Hindu bride', shootDate: addDays(today, 2), bookingId: S.booking, planned: { reels: 1 } });
  assert.equal(r.status, 201, r.text);
  const s = await shootDoc(r.body.id);
  assert.equal(s.dropbox.path, `/Team N Works/Anagha/${mon(addDays(today, 2))}/Amina K ${dmy(addDays(today, 2))}/Shoot · SH-0003 · Hindu bride`);
});

await check('the editor with a Dropbox email joins the shoot folder (once); editors without one do not', async () => {
  const s = await shootDoc(S.model);
  assert.equal(s.dropbox.sharedFolderId, 'sf1');
  assert.deepEqual([...dbx.members.get('sf1')], ['asha.edits@example.com']);
  assert.equal(s.dropbox.members.length, 1);
  // a second sync does not add her again
  assert.equal((await pf('PUT', `/shoots/${S.model}`, boss, { planned: { reels: 2, stills: 1 } })).status, 200);
  assert.equal((await shootDoc(S.model)).dropbox.members.length, 1);
});

await check('raw footage in "01 Raw" is picked up: counted (junk ignored), one raw asset, production done; a second check adds nothing', async () => {
  put(`${S.base}/01 Raw/C0001.MP4`, 3e9);
  put(`${S.base}/01 Raw/C0002.MP4`, 1e9);
  put(`${S.base}/01 Raw/.DS_Store`, 10);
  const r = await pf('POST', `/shoots/${S.model}/dropbox/check`, preethi);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.raw, { added: 2, total: 2 });
  assert.equal(r.body.dropbox.rawFiles, 2);
  assert.equal(r.body.dropbox.rawSize, '3.7 GB');
  assert.equal(r.body.status, 'in_production', 'the shoot day + raw footage');
  const s = await shootDoc(S.model);
  assert.ok(s.dropbox.rawAt);
  assert.ok(s.autoDone.production);
  assert.ok(s.milestones.find((m) => m.key === 'production').doneAt, 'production milestone done from the fact');
  assert.ok(s.autoLog.some((l) => /In Production/.test(l.text)));
  const raw = await MarketingAsset.find({ shootId: S.model, tags: 'raw-folder' }).lean();
  assert.equal(raw.length, 1);
  assert.equal(raw[0].stage, 'raw');
  assert.equal(raw[0].sizeMb, 4000);
  assert.equal(raw[0].url, dbx.links.get(`${S.base}/01 Raw`));
  const again = await pf('POST', `/shoots/${S.model}/dropbox/check`, preethi);
  assert.deepEqual(again.body.raw, { added: 0, total: 2 });
  assert.equal(await MarketingAsset.countDocuments({ shootId: S.model, tags: 'raw-folder' }), 1);
});

await check('a desktop file in "02 Edits" named "Reel 1…" becomes Reel 1\'s version (in review); others wait as unsorted; each file once', async () => {
  put(`${S.base}/02 Edits/Reel 1 v1 · Asha.mp4`, 2e8);
  put(`${S.base}/02 Edits/IMG_2231.mov`, 1e8);
  const r = await pf('POST', `/shoots/${S.model}/dropbox/check`, preethi);
  assert.deepEqual(r.body.edits, { attached: 1, unsorted: 1 });
  const reel1 = await editByTitle(S.model, 'Reel 1');
  assert.equal(reel1.status, 'in_review');
  assert.equal(reel1.versions.length, 1);
  assert.equal(reel1.versions[0].dropboxPath, `${S.base}/02 Edits/Reel 1 v1 · Asha.mp4`);
  assert.equal(reel1.versions[0].url, dbx.links.get(`${S.base}/02 Edits/Reel 1 v1 · Asha.mp4`));
  assert.deepEqual(r.body.dropbox.unsorted.map((u) => u.name), ['IMG_2231.mov']);
  assert.equal(r.body.status, 'post_production', 'editing started');
  const again = await pf('POST', `/shoots/${S.model}/dropbox/check`, preethi);
  assert.deepEqual(again.body.edits, { attached: 0, unsorted: 0 });
  assert.equal((await editByTitle(S.model, 'Reel 1')).versions.length, 1);
});

await check('an unsorted file is given to its edit with one tap (or dismissed — the file stays in Dropbox)', async () => {
  const reel2 = await editByTitle(S.model, 'Reel 2');
  const bad = await pf('POST', `/shoots/${S.model}/unsorted/assign`, preethi, { path: '/nope', editId: String(reel2._id) });
  assert.equal(bad.status, 404);
  const r = await pf('POST', `/shoots/${S.model}/unsorted/assign`, preethi, { path: `${S.base}/02 Edits/IMG_2231.mov`, editId: String(reel2._id) });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.status, 'in_review');
  assert.equal((await shootDoc(S.model)).dropbox.unsorted.length, 0);
  put(`${S.base}/02 Edits/notes.mp4`, 10);
  await pf('POST', `/shoots/${S.model}/dropbox/check`, preethi);
  assert.equal((await shootDoc(S.model)).dropbox.unsorted.length, 1);
  assert.equal((await pf('DELETE', `/shoots/${S.model}/unsorted`, preethi, { path: `${S.base}/02 Edits/notes.mp4` })).status, 200);
  assert.equal((await shootDoc(S.model)).dropbox.unsorted.length, 0);
  assert.ok(dbx.files.has(`${S.base}/02 Edits/notes.mp4`), 'never deleted');
});

await check('approved → copied into "03 Final" with a clean name; the gallery asset points at the final copy', async () => {
  const reel1 = await editByTitle(S.model, 'Reel 1');
  const r = await pf('PUT', `/edits/${reel1._id}/review`, cd, { action: 'approve', version: 1 });
  assert.equal(r.status, 200, r.text);
  const final = `${S.base}/03 Final/Reel 1 · Model lookbook.mp4`;
  assert.ok(dbx.files.has(final), [...dbx.files.keys()].join('\n'));
  const after = await editByTitle(S.model, 'Reel 1');
  assert.equal(after.finalPath, final);
  const asset = await MarketingAsset.findById(after.assetId).lean();
  assert.equal(asset.url, dbx.links.get(final));
  assert.equal(asset.stage, 'approved');
});

await check('a pasted-link version is fetched into "03 Final" by Dropbox itself (a slow one finishes on the next run)', async () => {
  const still = await editByTitle(S.model, 'Still 1');
  const v = await pf('POST', `/edits/${still._id}/version`, asha, { url: 'https://www.dropbox.com/scl/fi/slow1/still.jpg?rlkey=k1&dl=0' });
  assert.equal(v.status, 201, v.text);
  const r = await pf('PUT', `/edits/${still._id}/review`, cd, { action: 'approve', version: 1 });
  assert.equal(r.status, 200, r.text);
  let e = await editByTitle(S.model, 'Still 1');
  assert.equal(e.finalPath, '');
  assert.ok(e.finalJobId, 'Dropbox is copying it');
  await runPortfolioAutomation({ now: new Date() });
  e = await editByTitle(S.model, 'Still 1');
  if (e.finalJobId) {
    await runPortfolioAutomation({ now: new Date() });
    e = await editByTitle(S.model, 'Still 1');
  }
  assert.equal(e.finalJobId, '');
  assert.equal(e.finalPath, `${S.base}/03 Final/Still 1 · Model lookbook.jpg`);
});

await check('the "Copy to Final" switch off → no copy', async () => {
  assert.equal((await pf('PUT', '/automation', boss, { switches: { finalCopies: false } })).status, 200);
  const reel2 = await editByTitle(S.model, 'Reel 2');
  const before = dbx.files.size;
  assert.equal((await pf('PUT', `/edits/${reel2._id}/review`, cd, { action: 'approve', version: 1 })).status, 200);
  assert.equal(dbx.files.size, before);
  assert.equal((await editByTitle(S.model, 'Reel 2')).finalPath, '');
  assert.equal((await pf('PUT', '/automation', boss, { switches: { finalCopies: true } })).status, 200);
});

await check('the shoot completed 14+ days ago: its editors leave the folder (files kept)', async () => {
  await MarketingShoot.collection.updateOne({ _id: new mongoose.Types.ObjectId(S.model) }, { $set: { status: 'completed', updatedAt: new Date(Date.now() - 15 * 864e5) } });
  const out = await runDropboxPart(await loadPortfolioSettings({ fresh: true }));
  assert.equal(out.unshared, 1);
  assert.equal(dbx.members.get('sf1').size, 0);
  const s = await shootDoc(S.model);
  assert.ok(s.dropbox.members[0].removedAt);
  assert.ok(dbx.files.has(`${S.base}/03 Final/Reel 1 · Model lookbook.mp4`));
  assert.equal((await runDropboxPart(await loadPortfolioSettings({ fresh: true }))).unshared, 0, 'once');
});

await check('shoots planned while Dropbox was off get their folder — by the automatic run, or "Make missing folders" (managers only)', async () => {
  // the run above (runPortfolioAutomation) already made the first one's
  assert.ok((await shootDoc(S.offline)).dropbox.path.endsWith('· SH-0001 · Offline shoot'));
  dropboxOff();
  const off = await pf('POST', '/shoots', boss, { title: 'Second offline', shootDate: addDays(today, 7), planned: { reels: 1 } });
  assert.equal(off.status, 201, off.text);
  dropboxOn();
  assert.equal((await pf('POST', '/automation/make-folders', preethi)).status, 403);
  const r = await pf('POST', '/automation/make-folders', boss);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.made, 1);
  assert.equal(r.body.left, 0);
  assert.ok((await shootDoc(off.body.id)).dropbox.path.endsWith('· Second offline'));
});

await check('gallery videos (pasted links): dry run counts; only a manager starts; Dropbox copies each into the work\'s Edited folder', async () => {
  const at = new Date('2026-11-02T06:30:00Z');
  // the copy goes in the folder of the artist the video is of (its first artist) — another artist on it has her own folder
  const anu = await Employee.create({ name: 'Anu', department: 'Artist' });
  const lead = await Employee.create({ name: 'Lubna', department: 'Artist' });
  const b = await Booking.create({ customerName: 'Fathima', service: 'Bridal Makeup', bookingNumber: 'BK-7002', status: 'completed', selectedDates: ['2026-11-02'], bookingDate: at, serviceStart: at, serviceEnd: at, totalPrice: 25000, assignedStaff: [{ employeeId: lead._id, artistName: 'Lubna', roleType: 'lead' }, { employeeId: anu._id, artistName: 'Anu', roleType: 'assistant' }] });
  const item = (i, link) => ({ link, fileUrl: link.replace('dl=0', 'raw=1'), fileName: `Video ${i}.mp4`, mediaType: 'video', contentType: 'video', bookingId: b._id, publishedDate: new Date('2026-11-02T06:30:00Z'), workDay: '2026-11-02', origin: 'link' });
  await PortfolioItem.create([
    { ...item(1, 'https://www.dropbox.com/scl/fi/aa/one.mp4?rlkey=r1&dl=0'), artistIds: [anu._id] },
    item(2, 'https://www.dropbox.com/scl/fi/slow2/two.mp4?rlkey=r2&dl=0'),
    item(3, 'https://www.dropbox.com/scl/fi/broken/three.mp4?rlkey=r3&dl=0'),
    { ...item(4, 'https://www.dropbox.com/scl/fi/up/four.mp4?rlkey=r4&dl=0'), origin: 'upload', dropboxPath: '/Team N Works/x/four.mp4' },
  ]);
  const dry = await pf('POST', '/automation/gather', preethi, {});
  assert.equal(dry.status, 200, dry.text);
  assert.deepEqual({ toCopy: dry.body.gather.toCopy, copied: dry.body.gather.copied, alreadyInCompany: dry.body.gather.alreadyInCompany, on: dry.body.gather.on }, { toCopy: 3, copied: 0, alreadyInCompany: 1, on: false });
  assert.equal((await pf('POST', '/automation/gather', preethi, { start: true })).status, 403);
  // the switch alone cannot start it — the button (after the dry run) does
  assert.equal((await pf('PUT', '/automation', boss, { switches: { keepCompanyCopies: true } })).status, 409);
  const go = await pf('POST', '/automation/gather', boss, { start: true });
  assert.equal(go.status, 200, go.text);
  assert.equal(go.body.gather.on, true);
  assert.equal(go.body.gather.startedByName, 'Boss');
  const folder = '/Team N Works/Anu/November 2026/Fathima 2 Nov 26/Edited'; // Video 1 is Anu's
  const one = await PortfolioItem.findOne({ fileName: 'Video 1.mp4' }).lean();
  assert.equal(one.gather.state, 'done');
  assert.equal(one.dropboxPath, `${folder}/Video 1.mp4`);
  assert.ok(dbx.files.has(`${folder}/Video 1.mp4`));
  assert.equal((await PortfolioItem.findOne({ fileName: 'Video 2.mp4' }).lean()).gather.state, 'pending');
  const three = await PortfolioItem.findOne({ fileName: 'Video 3.mp4' }).lean();
  assert.equal(three.gather.state, 'failed');
  assert.equal(three.dropboxPath, '', 'a failed copy changes nothing');
  assert.equal((await PortfolioItem.findOne({ fileName: 'Video 4.mp4' }).lean()).gather?.state, undefined, 'an app upload is already in the company Dropbox');
  assert.match(String((await PortfolioItem.findOne({ fileName: 'Video 1.mp4' }).lean()).link), /dl=0/, 'the pasted link itself is kept');
});

await check('the gather goes on by itself (the slow copy finishes); failed ones can be tried again; it can be stopped', async () => {
  _resetPortfolioSettings();
  await runPortfolioAutomation({ now: new Date() });
  await runPortfolioAutomation({ now: new Date() });
  const two = await PortfolioItem.findOne({ fileName: 'Video 2.mp4' }).lean();
  assert.equal(two.gather.state, 'done');
  assert.equal(two.dropboxPath, '/Team N Works/Lubna/November 2026/Fathima 2 Nov 26/Edited/Video 2.mp4', 'no artist on it: the lead\'s folder');
  const counts = (await pf('GET', '/automation', boss)).body.gather;
  assert.deepEqual({ toCopy: counts.toCopy, copying: counts.copying, copied: counts.copied, failed: counts.failed }, { toCopy: 0, copying: 0, copied: 2, failed: 1 });
  const retry = await pf('POST', '/automation/gather', boss, { retry: true });
  assert.equal(retry.body.gather.toCopy, 1);
  const stop = await pf('POST', '/automation/gather', boss, { stop: true });
  assert.equal(stop.body.gather.on, false);
  await runPortfolioAutomation({ now: new Date() });
  assert.equal((await PortfolioItem.findOne({ fileName: 'Video 3.mp4' }).lean()).gather?.state, undefined, 'stopped: not tried');
});

await check('the storage card: space used and the biggest shoots by raw footage (managers only)', async () => {
  assert.equal((await pf('GET', '/automation/space', preethi)).status, 403);
  const r = await pf('GET', '/automation/space', boss);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.usedPct, 26);
  assert.equal(r.body.biggest[0].code, 'SH-0002');
  assert.equal(r.body.biggest[0].raw, '3.7 GB');
});

await check('Dropbox trouble is said plainly on the shoot and never breaks planning', async () => {
  dbx.fail.add('files/create_folder_v2');
  const r = await pf('POST', '/shoots', boss, { title: 'Trouble shoot', shootDate: addDays(today, 6), planned: { reels: 1 } });
  assert.equal(r.status, 201, r.text);
  const d = await pf('GET', `/shoots/${r.body.id}`, boss);
  assert.equal(d.body.dropbox.ready, false);
  assert.match(d.body.dropbox.problem, /could not make the folder/);
  assert.equal((await ShootEdit.countDocuments({ shootId: r.body.id })), 1, 'its edits are still made');
  dbx.fail.delete('files/create_folder_v2');
  const p = await pf('POST', `/shoots/${r.body.id}/dropbox/prepare`, boss);
  assert.equal(p.status, 200, p.text);
  assert.equal(p.body.problem, '');
});

server.close();
dropbox.close();
await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
