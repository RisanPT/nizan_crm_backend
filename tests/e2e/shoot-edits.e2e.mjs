// End-to-end check of a shoot's EDIT JOBS (Portfolio Management → a shoot → Edits, and the Editing board) against a THROWAWAY local
// MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run against anything else, and drops its database first):
//
//   node tests/e2e/shoot-edits.e2e.mjs
//
// planned outputs → edit rows with editors (crew editor first, else the least-loaded editor) and tasks → the editor starts and sends a
// version → a reviewer sends it back / approves → the approved edit is the shoot's delivered output in the gallery and the reports.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
// this suite builds the Marketing team by hand: HR's Marketing department is not added to it (tests/e2e/marketing-timebox.e2e.mjs tests that)
process.env.MARKETING_TEAM_FROM_HR = 'off';
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'DROPBOX_ACCESS_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN', 'CLOUDINARY_API_SECRET']) process.env[k] = '';
await mongoose.connect('mongodb://127.0.0.1:27099/shoot_edits_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const User = await imp('models/User.js');
const Employee = await imp('models/Employee.js');
const Notification = await imp('models/Notification.js');
const MarketingTask = await imp('models/MarketingTask.js');
const MarketingAsset = await imp('models/MarketingAsset.js');
const MarketingShoot = await imp('models/MarketingShoot.js');
const ShootEdit = await imp('models/ShootEdit.js');
const { MarketingTeamMember, MarketingRole, MarketingMemberRole } = await import(new URL('models/MarketingEod.js', root));
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
const { istDay, addDays } = await import(new URL('utils/marketingTeamStats.js', root));
await import(new URL('utils/asyncErrors.js', root));
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/marketing/portfolio', await imp('routes/marketingPortfolioRoutes.js'));
app.use(errorHandler);
// SAFETY: nothing imported may have loaded the server's .env (the company's Dropbox / Cloudinary keys)
for (const k of ['DROPBOX_ACCESS_TOKEN', 'DROPBOX_REFRESH_TOKEN', 'CLOUDINARY_API_SECRET']) assert.equal(process.env[k] ?? '', '', `SAFETY: ${k} was loaded — stopping`);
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
  try { await fn(); pass += 1; console.log(`  ✔ ${name}`); } catch (e) { failures.push(name); console.log(`  ✖ ${name}\n      ${String(e.message).split('\n').slice(0, 12).join('\n      ')}`); }
};

const { default: Role } = await import(new URL('models/Role.js', root));
await Role.updateOne({ key: 'marketing_staff' }, { $setOnInsert: { key: 'marketing_staff', label: 'Marketing staff', permissions: ['marketing'] } }, { upsert: true });
const month = istDay(new Date()).slice(0, 7);
const roleIds = {};
for (const name of ['Video Editor', 'Editor', 'Content Creator', 'Creative Director']) roleIds[name] = (await MarketingRole.create({ name })).id;
let n = 0;
const login = async (key, role, { team = null, extra = {} } = {}) => {
  n += 1;
  const emp = await Employee.create({ name: key, department: 'Marketing' });
  const user = await User.create({ name: key, email: `${key.toLowerCase()}${n}@e2e.test`, password: 'secret123', role, employeeId: emp._id, ...extra });
  let member = null;
  if (team) {
    member = await MarketingTeamMember.create({ userId: user._id, name: key, shortName: key, activeFrom: new Date('2026-01-01') });
    await MarketingMemberRole.create({ memberId: member._id, roleId: roleIds[team], fromMonth: '2026-01' });
  }
  return { id: String(user._id), name: key, memberId: member ? String(member._id) : null, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const boss = await login('Boss', 'marketing_admin');
const cd = await login('Celine', 'marketing_staff', { team: 'Creative Director', extra: { creativeDirector: true } });
const asha = await login('Asha', 'marketing_staff', { team: 'Video Editor' });
const bilal = await login('Bilal', 'marketing_staff', { team: 'Editor' });
const preethi = await login('Preethi', 'marketing_staff', { team: 'Content Creator' });
const outsider = await login('Outsider', 'crm');

const today = istDay(new Date());
const S = {};
const notes = async (type, who) => Notification.find({ type, recipient: who.id }).sort({ createdAt: 1 }).lean();
const editsOf = async (shootId, who = boss) => (await pf('GET', `/shoots/${shootId}/edits`, who)).body;
const LINK = (name) => `https://www.dropbox.com/scl/fi/abc123/${encodeURIComponent(name)}?rlkey=k1&dl=0`;

await check('a plan of 2 reels + 1 still becomes 3 edits, each with an editor (least loaded), a due day and a task; editors told once', async () => {
  const r = await pf('POST', '/shoots', preethi, { title: 'Traditional Hindu bride', shootDate: addDays(today, 3), planned: { reels: 2, stills: 1 }, milestoneDates: [{ key: 'post_production', date: addDays(today, 5) }] });
  assert.equal(r.status, 201, r.text);
  S.shoot = r.body.id;
  const e = await editsOf(S.shoot);
  assert.deepEqual(e.items.map((x) => x.title), ['Reel 1', 'Reel 2', 'Still 1']);
  assert.deepEqual(e.items.map((x) => x.editor?.name), ['Asha', 'Bilal', 'Asha']);
  assert.ok(e.items.every((x) => x.autoAssigned && x.dueDate === addDays(today, 5) && x.status === 'to_edit'));
  assert.deepEqual(e.summary, { total: 3, approved: 0, inReview: 0, open: 3, late: 0, started: 0 });
  const tasks = await MarketingTask.find({ assigneeId: asha.memberId }).lean();
  assert.equal(tasks.length, 2);
  assert.ok(tasks.every((t) => t.isDeliverable && t.dueDate === addDays(today, 5) && /Traditional Hindu bride/.test(t.projectLabel)));
  const told = await notes('shoot_edit_assigned', asha);
  assert.equal(told.length, 1, 'one notice for her two edits');
  assert.match(told[0].title, /2 new edits/);
  assert.equal((await notes('shoot_edit_assigned', bilal)).length, 1);
  S.reel1 = e.items[0].id;
  S.reel2 = e.items[1].id;
  S.still1 = e.items[2].id;
});

await check('a crew member with an editor role edits all of their shoot', async () => {
  const r = await pf('POST', '/shoots', boss, { title: 'Model lookbook', shootDate: addDays(today, 4), planned: { reels: 2 }, crew: [{ memberId: bilal.memberId, role: 'Editor' }] });
  assert.equal(r.status, 201, r.text);
  S.lookbook = r.body.id;
  const e = await editsOf(S.lookbook);
  assert.deepEqual(e.items.map((x) => x.editor?.name), ['Bilal', 'Bilal']);
});

await check('fewer planned → the extra untouched edit is cancelled (its task removed); planned again → the same edit comes back', async () => {
  const task = (await ShootEdit.findById(S.reel2).lean()).taskId;
  assert.ok(task);
  assert.equal((await pf('PUT', `/shoots/${S.shoot}`, preethi, { planned: { reels: 1, stills: 1 } })).status, 200);
  assert.equal((await ShootEdit.findById(S.reel2).lean()).status, 'cancelled');
  assert.equal(await MarketingTask.exists({ _id: task }), null);
  assert.deepEqual((await editsOf(S.shoot)).items.map((x) => x.title), ['Reel 1', 'Still 1']);
  assert.equal((await pf('PUT', `/shoots/${S.shoot}`, preethi, { planned: { reels: 2, stills: 1 } })).status, 200);
  const back = await ShootEdit.findById(S.reel2).lean();
  assert.equal(back.status, 'to_edit');
  assert.ok(back.taskId, 'a new task');
  assert.equal((await editsOf(S.shoot)).items.length, 3);
});

await check('the editor starts; someone else cannot; the task shows it in progress', async () => {
  assert.equal((await pf('POST', `/edits/${S.reel1}/start`, preethi)).status, 403);
  const r = await pf('POST', `/edits/${S.reel1}/start`, asha);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.status, 'editing');
  assert.equal(r.body.mine, true);
  assert.equal((await pf('POST', `/edits/${S.reel1}/start`, asha)).status, 409);
  const e = await ShootEdit.findById(S.reel1).lean();
  assert.equal((await MarketingTask.findById(e.taskId).lean()).status, 'in_progress');
});

await check('a version is a Dropbox / Drive link → in review; the reviewers are told', async () => {
  assert.equal((await pf('POST', `/edits/${S.reel1}/version`, asha, { url: 'https://example.com/r.mp4' })).status, 400);
  const r = await pf('POST', `/edits/${S.reel1}/version`, asha, { url: LINK('Reel 1 v1.mp4'), note: 'First cut' });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.status, 'in_review');
  assert.equal(r.body.versions.length, 1);
  assert.equal(r.body.versions[0].fileName, 'Reel 1 v1.mp4');
  assert.equal((await notes('shoot_edit_review', cd)).length, 1);
  assert.equal((await notes('shoot_edit_review', boss)).length, 1);
  assert.equal((await notes('shoot_edit_review', asha)).length, 0, 'not the editor herself');
  const e = await ShootEdit.findById(S.reel1).lean();
  assert.equal((await MarketingTask.findById(e.taskId).lean()).status, 'pending');
});

await check('reviewing: the editor cannot approve; a stale version is refused; a send-back needs a reason and a note', async () => {
  assert.equal((await pf('PUT', `/edits/${S.reel1}/review`, asha, { action: 'approve', version: 1 })).status, 403);
  assert.equal((await pf('PUT', `/edits/${S.reel1}/review`, cd, { action: 'approve', version: 0 })).status, 409);
  assert.equal((await pf('PUT', `/edits/${S.reel1}/review`, cd, { action: 'send_back', version: 1, reasons: ['editing'] })).status, 400);
  const r = await pf('PUT', `/edits/${S.reel1}/review`, cd, { action: 'send_back', version: 1, reasons: ['editing', 'audio'], note: 'Tighter cut, softer music' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.status, 'changes');
  assert.deepEqual(r.body.lastReview.reasonLabels, ['Editing / cut', 'Music / sound']);
  const told = await notes('shoot_edit_changes', asha);
  assert.equal(told.length, 1);
  assert.match(told[0].body, /Tighter cut/);
});

await check('version 2 approved → the final gallery asset of the shoot; it counts as delivered; the task is done; the editor is told', async () => {
  assert.equal((await pf('POST', `/edits/${S.reel1}/version`, asha, { url: LINK('Reel 1 v2.mp4'), note: 'Cut tighter' })).status, 201);
  const r = await pf('PUT', `/edits/${S.reel1}/review`, cd, { action: 'approve', version: 2 });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.status, 'approved');
  assert.equal(r.body.approvedByName, 'Celine');
  const asset = await MarketingAsset.findById(r.body.assetId).lean();
  assert.equal(asset.kind, 'reel');
  assert.equal(asset.stage, 'approved');
  assert.equal(asset.isFinal, true);
  assert.equal(String(asset.shootId), S.shoot);
  assert.match(asset.url, /Reel%201%20v2/);
  const shoot = (await pf('GET', `/shoots/${S.shoot}`, boss)).body;
  assert.equal(shoot.delivered.reels, 1);
  assert.equal(shoot.edits.approved, 1);
  const e = await ShootEdit.findById(S.reel1).lean();
  assert.equal((await MarketingTask.findById(e.taskId).lean()).status, 'completed');
  assert.equal((await notes('shoot_edit_approved', asha)).length, 1);
  // an approved edit takes no more versions
  assert.equal((await pf('POST', `/edits/${S.reel1}/version`, asha, { url: LINK('Reel 1 v3.mp4') })).status, 409);
});

await check('reopened by a reviewer: back to changes, and the asset no longer counts as delivered', async () => {
  const r = await pf('PUT', `/edits/${S.reel1}/review`, boss, { action: 'reopen', reasons: ['colour'], note: 'Client asked for warmer tones' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.status, 'changes');
  const asset = await MarketingAsset.findById(r.body.assetId).lean();
  assert.equal(asset.stage, 'in_review');
  assert.equal(asset.isFinal, false);
  assert.equal((await pf('GET', `/shoots/${S.shoot}`, boss)).body.delivered.reels, 0);
  // approved again: the same asset, not a second one
  await pf('POST', `/edits/${S.reel1}/version`, asha, { url: LINK('Reel 1 v3.mp4') });
  const again = await pf('PUT', `/edits/${S.reel1}/review`, cd, { action: 'approve', version: 3 });
  assert.equal(again.body.assetId, r.body.assetId);
  assert.equal(await MarketingAsset.countDocuments({ shootId: S.shoot }), 1);
});

await check('the Editing board: mine, the columns, in review, late', async () => {
  const mine = await pf('GET', '/edits?editor=me&state=all', asha);
  assert.equal(mine.status, 200, mine.text);
  assert.ok(mine.body.items.every((x) => x.mine));
  assert.deepEqual(mine.body.items.map((x) => x.title).sort(), ['Reel 1', 'Still 1']); // Reel 2 went to Bilal
  assert.equal(mine.body.items[0].shoot.title.length > 0, true);
  await pf('POST', `/edits/${S.still1}/version`, asha, { url: LINK('Still 1.jpg') });
  const board = await pf('GET', '/edits', boss);
  assert.equal(board.body.counts.in_review, 1);
  assert.equal(board.body.counts.approved, 1);
  assert.equal(board.body.isReviewer, true);
  const review = await pf('GET', '/edits?state=in_review', boss);
  assert.deepEqual(review.body.items.map((x) => x.title), ['Still 1']);
  await ShootEdit.updateOne({ _id: S.reel2 }, { $set: { dueDate: addDays(today, -1) } });
  const late = await pf('GET', '/edits?late=1', boss);
  assert.deepEqual(late.body.items.map((x) => x.title), ['Reel 2']);
  assert.equal(late.body.items[0].late, true);
  assert.equal((await pf('GET', '/edits?brand=kerala', boss)).body.total, 0);
});

await check('who may change an edit: a reviewer moves it to another editor (task + notice follow); its editor only writes the brief', async () => {
  const before = (await notes('shoot_edit_assigned', bilal)).length;
  assert.equal((await pf('PUT', `/edits/${S.still1}`, asha, { editorMemberId: bilal.memberId })).status, 403);
  assert.equal((await pf('PUT', `/edits/${S.still1}`, asha, { brief: { notes: 'Warm grade', format: '4:5' } })).status, 200);
  const r = await pf('PUT', `/edits/${S.still1}`, boss, { editorMemberId: bilal.memberId, dueDate: addDays(today, 6) });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.editor.name, 'Bilal');
  assert.equal(r.body.autoAssigned, false);
  assert.equal(r.body.brief.format, '4:5');
  const e = await ShootEdit.findById(S.still1).lean();
  const task = await MarketingTask.findById(e.taskId).lean();
  assert.equal(String(task.assigneeId), bilal.memberId);
  assert.equal(task.dueDate, addDays(today, 6));
  assert.equal((await notes('shoot_edit_assigned', bilal)).length, before + 1);
  assert.equal((await pf('PUT', `/edits/${S.still1}`, boss, { editorMemberId: new mongoose.Types.ObjectId().toString() })).status, 404);
});

await check('a reviewer never approves an edit they made themselves', async () => {
  const e = await ShootEdit.findById(S.reel2).lean();
  await ShootEdit.updateOne({ _id: e._id }, { $set: { editorMemberId: cd.memberId, editorName: 'Celine' } });
  assert.equal((await pf('POST', `/edits/${S.reel2}/version`, cd, { url: LINK('Reel 2.mp4') })).status, 201);
  const own = await pf('PUT', `/edits/${S.reel2}/review`, cd, { action: 'approve', version: 1 });
  assert.equal(own.status, 403);
  assert.match(own.body.message, /another reviewer/);
  assert.equal((await pf('PUT', `/edits/${S.reel2}/review`, boss, { action: 'approve', version: 1 })).status, 200);
});

await check('a cancelled shoot cancels its untouched edits; started ones stay', async () => {
  assert.equal((await pf('PUT', `/shoots/${S.lookbook}`, boss, { status: 'cancelled' })).status, 200);
  const rows = await ShootEdit.find({ shootId: S.lookbook }).lean();
  assert.ok(rows.every((r) => r.status === 'cancelled'));
  assert.equal((await editsOf(S.lookbook)).items.length, 0);
});

await check('a shoot planned before edits existed: opening its Edits tab makes nothing; a reviewer makes them (audit CP-1)', async () => {
  const old = await MarketingShoot.create({ title: 'Old plan', shootDate: addDays(today, 2), planned: { films: 1 }, milestones: [] });
  const e = await editsOf(old.id);
  assert.deepEqual(e.items.map((x) => x.title), []);
  assert.equal(e.managed, false);
  assert.equal((await pf('POST', `/shoots/${old.id}/edits/make`, outsider)).status, 403);
  const made = await pf('POST', `/shoots/${old.id}/edits/make`, boss);
  assert.equal(made.status, 200, made.text);
  assert.deepEqual((await editsOf(old.id)).items.map((x) => x.title), ['Film 1']);
});

await check('outside Marketing: refused', async () => {
  assert.equal((await pf('GET', '/edits', outsider)).status, 403);
  assert.equal((await pf('PUT', `/edits/${S.still1}/review`, outsider, { action: 'approve', version: 1 })).status, 403);
  assert.equal((await pf('GET', '/edits/setup', asha)).body.editors[0].editor, true);
});

console.log(`\n${pass} passed, ${failures.length} failed`);
server.close();
await mongoose.disconnect();
process.exit(failures.length ? 1 : 0);
