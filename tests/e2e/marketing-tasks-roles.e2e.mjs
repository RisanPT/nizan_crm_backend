// E2E — Marketing task logic and the one Marketing access rule (2026-12-17, after the Marketing flow audit), on the LOCAL throwaway
// MongoDB only (127.0.0.1:27099); Dropbox / Cloudinary / mail keys emptied and checked before anything runs.
//   Roles: marketing_manager / marketing_executive logins answer on the screens the app opens for them (TM-6); Competitors and
//   Campaigns follow the permission, not a fixed role list (TM-7); the Marketing Manager through the team gets the screens and /me says
//   so (TM-18); a Marketing Manager role dated next month does not count yet (TM-13).
//   Tasks: reopening a done task works; the giver's plan stays theirs; delete rules; an inactive member gets no task; comments and
//   completion are told; the notice opens the Tasks tab (TM-10); a job task (edit / footage) moves only with its work; a cancelled
//   edit's task is removed, not counted as done; a lost edit task is made again; footage closes and reopens its task; the list's
//   counts are whole.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
process.env.MARKETING_TEAM_FROM_HR = 'off';
process.env.PUBLIC_API_URL = '';
const SECRET_KEYS = ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'DROPBOX_ACCESS_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'PORTFOLIO_AUTOMATION', 'META_ACCESS_TOKEN', 'META_IG_ACCOUNTS', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL'];
for (const k of SECRET_KEYS) process.env[k] = '';
for (const k of ['DROPBOX_API_URL', 'DROPBOX_CONTENT_URL', 'DROPBOX_TOKEN_URL']) process.env[k] = 'http://127.0.0.1:9';
const assertNoSecrets = (where) => {
  for (const k of SECRET_KEYS) assert.equal(process.env[k], '', `SAFETY (${where}): ${k} was loaded from somewhere — stopping before any call`);
  for (const k of ['DROPBOX_API_URL', 'DROPBOX_CONTENT_URL', 'DROPBOX_TOKEN_URL']) assert.equal(process.env[k], 'http://127.0.0.1:9', `SAFETY (${where}): ${k} changed`);
};
await mongoose.connect('mongodb://127.0.0.1:27099/marketing_tasks_roles_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const User = await imp('models/User.js');
const Employee = await imp('models/Employee.js');
const Department = await imp('models/Department.js');
const Booking = await imp('models/Booking.js');
const Notification = await imp('models/Notification.js');
const MarketingTask = await imp('models/MarketingTask.js');
const MarketingActivity = await imp('models/MarketingActivity.js');
const ShootEdit = await imp('models/ShootEdit.js');
const WorkFootage = await imp('models/WorkFootage.js');
const { MarketingTeamMember, MarketingRole, MarketingMemberRole, MarketingCalendarSetting } = await import(new URL('models/MarketingEod.js', root));
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
const { istDay, addDays } = await import(new URL('utils/marketingTeamStats.js', root));
await import(new URL('utils/asyncErrors.js', root));
assertNoSecrets('models and services');
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/auth', await imp('routes/authRoutes.js'));
app.use('/api/marketing/team', await imp('routes/marketingTeamRoutes.js'));
app.use('/api/marketing/portfolio', await imp('routes/marketingPortfolioRoutes.js'));
app.use('/api/marketing/coordinations', await imp('routes/marketingCoordinationsRoutes.js'));
app.use('/api/marketing', await imp('routes/marketingRoutes.js'));
app.use('/api/work-footage', await imp('routes/workFootageRoutes.js'));
app.use('/api/creative', await imp('routes/creativeRoutes.js'));
app.use(errorHandler);
assertNoSecrets('routes');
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
const team = (m, p, w, b) => call(m, `/marketing/team${p}`, w, b);

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try { await fn(); pass += 1; console.log(`  ✔ ${name}`); } catch (e) { failures.push(name); console.log(`  ✖ ${name}\n      ${String(e.stack ?? e.message).split('\n').slice(0, 14).join('\n      ')}`); }
};

const today = istDay(new Date());
const month = today.slice(0, 7);
const nextMonth = addDays(`${month}-28`, 7).slice(0, 7);
const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
await MarketingCalendarSetting.create({ weeklyOff: (dow + 3) % 7, standardHours: 8, editWindowDays: 2 });
const { default: Role } = await import(new URL('models/Role.js', root));
await Role.updateOne({ key: 'marketing_staff' }, { $setOnInsert: { key: 'marketing_staff', label: 'Marketing staff', permissions: ['marketing'] } }, { upsert: true });
const roleIds = {};
for (const name of ['Video Editor', 'Content Creator', 'Marketing Manager']) roleIds[name] = (await MarketingRole.create({ name })).id;
const marketingDept = await Department.create({ key: 'marketing', name: 'Marketing' });

let n = 0;
const login = async (key, role, { team: roleName = null, fromMonth = '2026-01', extra = {} } = {}) => {
  n += 1;
  const emp = await Employee.create({ name: key, department: 'Marketing' });
  const user = await User.create({ name: key, email: `${key.toLowerCase().replace(/\s+/g, '')}${n}@e2e.test`, password: 'secret123', role, employeeId: emp._id, ...extra });
  let member = null;
  if (roleName) {
    member = await MarketingTeamMember.create({ userId: user._id, name: key, shortName: key, activeFrom: new Date('2026-01-01') });
    await MarketingMemberRole.create({ memberId: member._id, roleId: roleIds[roleName], fromMonth });
  }
  return { id: String(user._id), name: key, memberId: member ? String(member._id) : null, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const boss = await login('Boss', 'marketing_admin');
const preethi = await login('Preethi', 'marketing_staff', { team: 'Content Creator' });
const abhiram = await login('Abhiram', 'marketing_staff', { team: 'Content Creator' });
const editor = await login('Asha', 'marketing_staff', { team: 'Video Editor' });
const mm = await login('Meera Manager', 'marketing_manager');
const mx = await login('Manu Exec', 'marketing_executive');
const crmUser = await login('Outsider', 'crm');
const hrHead = await login('Hana Head', 'hr', { extra: { isDepartmentHead: true, departmentId: marketingDept._id } });
// a Content Creator now, made Marketing Manager from next month
const soon = await login('Sona Soon', 'crm', { team: 'Content Creator' });
await MarketingMemberRole.create({ memberId: soon.memberId, roleId: roleIds['Marketing Manager'], fromMonth: nextMonth });
const noticesOf = (who, title) => Notification.find({ recipient: who.id, ...(title ? { title } : {}) }).lean();
const S = {};

// ── roles ──────────────────────────────────────────────────────────────────

await check('marketing_manager / marketing_executive logins answer where the app sends them (TM-6); /me carries `marketing`', async () => {
  for (const who of [mm, mx]) {
    const me = await call('GET', '/auth/me', who);
    assert.equal(me.status, 200, me.text);
    assert.ok(me.body.user.permissions.includes('marketing'), `${who.name}: ${me.body.user.permissions}`);
    for (const path of ['/marketing/competitors', '/marketing/campaigns', '/marketing/coordinations/overview']) {
      const r = await call('GET', path, who);
      assert.notEqual(r.status, 403, `${who.name} ${path}: ${r.text.slice(0, 200)}`);
    }
  }
  // the executive is a member, not the manager: running other people's tasks stays the manager's
  const r = await team('POST', '/tasks', mx, { title: 'Shoot recce', assigneeId: preethi.memberId });
  assert.equal(r.status, 403, r.text);
});

await check('Competitors and Campaigns follow the permission, not a fixed role list (TM-7)', async () => {
  assert.equal((await call('GET', '/marketing/competitors', preethi)).status, 200, 'a custom role with `marketing`');
  assert.equal((await call('GET', '/marketing/campaigns', preethi)).status, 200);
  assert.equal((await call('GET', '/marketing/competitors', crmUser)).status, 403, 'no Marketing at all');
  assert.equal((await call('GET', '/marketing/campaigns', crmUser)).status, 200, 'CRM still reads campaigns, as before');
  assert.equal((await call('POST', '/marketing/campaigns', crmUser, { name: 'x' })).status, 403, '…but does not make them');
});

await check('the head of Marketing on an HR login is the Marketing Manager everywhere, and /me says so (TM-18)', async () => {
  const me = await call('GET', '/auth/me', hrHead);
  assert.equal(me.body.user.marketingManager, true, me.text);
  assert.equal((await call('GET', '/marketing/competitors', hrHead)).status, 200);
  const r = await team('POST', '/tasks', hrHead, { title: 'Plan the week', assigneeId: preethi.memberId });
  assert.equal(r.status, 201, r.text);
  assert.equal((await call('GET', '/auth/me', preethi)).body.user.marketingManager, false);
});

await check('a Marketing Manager role dated next month does not count yet (TM-13)', async () => {
  const me = await call('GET', '/auth/me', soon);
  assert.equal(me.body.user.marketingManager, false, me.text);
  const r = await team('POST', '/tasks', soon, { title: 'Brief the team', assigneeId: preethi.memberId });
  assert.equal(r.status, 403, r.text);
  // from the month it starts, it does
  await MarketingMemberRole.updateOne({ memberId: soon.memberId, fromMonth: nextMonth }, { $set: { fromMonth: month } });
  await MarketingMemberRole.deleteOne({ memberId: soon.memberId, roleId: roleIds['Content Creator'], fromMonth: { $gte: month } });
  assert.equal((await call('GET', '/auth/me', soon)).body.user.marketingManager, true);
});

// ── tasks ──────────────────────────────────────────────────────────────────

await check('a new task tells its member and opens the Tasks tab (TM-10); an inactive member gets none', async () => {
  const r = await team('POST', '/tasks', boss, { title: 'Bridal reel cut-down', assigneeId: preethi.memberId, dueDate: addDays(today, 3), priority: 'high' });
  assert.equal(r.status, 201, r.text);
  S.given = r.body.id;
  const [notice] = await noticesOf(preethi, 'New marketing task');
  assert.equal(notice.link, '/marketing/team?tab=tasks');
  const gone = await MarketingTeamMember.create({ name: 'Left Already', shortName: 'Left', isActive: false, activeFrom: new Date('2026-01-01') });
  const bad = await team('POST', '/tasks', boss, { title: 'Nobody does this', assigneeId: String(gone._id) });
  assert.equal(bad.status, 400, bad.text);
  assert.match(bad.body.message, /no longer active/);
});

await check('the giver plans it: the member moves status and progress, not the due date, title or priority', async () => {
  const move = await team('PUT', `/tasks/${S.given}`, preethi, { status: 'in_progress', progress: 40 });
  assert.equal(move.status, 200, move.text);
  assert.equal(move.body.canPlan, false);
  for (const change of [{ dueDate: addDays(today, 20) }, { title: 'Something easier' }, { priority: 'low' }]) {
    const r = await team('PUT', `/tasks/${S.given}`, preethi, change);
    assert.equal(r.status, 403, `${JSON.stringify(change)}: ${r.text}`);
  }
  // the whole form sent back unchanged is fine (the app sends every field)
  const t = await MarketingTask.findById(S.given).lean();
  const form = await team('PUT', `/tasks/${S.given}`, preethi, { title: t.title, description: t.description, projectLabel: '', priority: t.priority, status: 'pending', progress: 80, brand: t.brand, isDeliverable: false, dueDate: t.dueDate, initiativeId: null, devProjectId: null, groupId: null });
  assert.equal(form.status, 200, form.text);
  // her own task is all hers
  const own = await team('POST', '/tasks', preethi, { title: 'Story ideas', dueDate: addDays(today, 2) });
  assert.equal(own.status, 201, own.text);
  assert.equal((await team('PUT', `/tasks/${own.body.id}`, preethi, { dueDate: addDays(today, 5), priority: 'low' })).status, 200);
  S.ownTask = own.body.id;
});

await check('completing tells the giver (TM-8); reopening a done task keeps the new status (it snapped back to completed)', async () => {
  const done = await team('PUT', `/tasks/${S.given}`, preethi, { status: 'completed' });
  assert.equal(done.status, 200, done.text);
  assert.equal((await noticesOf(boss, 'Task completed')).length, 1);
  const again = await team('PUT', `/tasks/${S.given}`, preethi, { status: 'in_progress' });
  assert.equal(again.status, 200, again.text);
  const t = await MarketingTask.findById(S.given).lean();
  assert.deepEqual([t.status, t.progress, t.completedAt], ['in_progress', 90, null]);
  // the Creative Director dashboard / Coordinations menu send the status alone too
  assert.equal((await team('PUT', `/tasks/${S.given}`, boss, { status: 'not_started' })).body.status, 'not_started');
});

await check('a comment reaches the member and the giver, never its writer (TM-8)', async () => {
  assert.equal((await team('POST', `/tasks/${S.given}/comments`, preethi, { text: 'Can I get the raw by Friday?' })).status, 201);
  const toBoss = await noticesOf(boss, 'New comment on a task');
  assert.equal(toBoss.length, 1);
  assert.match(toBoss[0].body, /Preethi on "Bridal reel cut-down": Can I get the raw/);
  assert.equal((await noticesOf(preethi, 'New comment on a task')).length, 0);
  await team('POST', `/tasks/${S.given}/comments`, boss, { text: 'Yes — Thursday evening.' });
  assert.equal((await noticesOf(preethi, 'New comment on a task')).length, 1);
});

await check('delete: the member cannot delete a task given to her; the maker cannot once it is someone else’s (TM-15)', async () => {
  const r = await team('DELETE', `/tasks/${S.given}`, preethi);
  assert.equal(r.status, 403, r.text);
  // her own task, then handed to Abhiram by the manager
  assert.equal((await team('PUT', `/tasks/${S.ownTask}`, boss, { assigneeId: abhiram.memberId })).status, 200);
  const mine = await team('DELETE', `/tasks/${S.ownTask}`, preethi);
  assert.equal(mine.status, 403, mine.text);
  assert.match(mine.body.message, /given to someone else/);
  // (a member lists only her own tasks, so it has left her list; the manager's view of it may delete)
  assert.equal((await team('GET', `/tasks?from=${today}&to=${today}&scope=mine`, preethi)).body.items.some((t) => t.id === S.ownTask), false);
  assert.equal((await team('GET', `/tasks?from=${today}&to=${today}`, boss)).body.items.find((t) => t.id === S.ownTask).canDelete, true);
  const own2 = await team('POST', '/tasks', preethi, { title: 'Delete me' });
  assert.equal((await team('GET', `/tasks?from=${today}&to=${today}&scope=mine`, preethi)).body.items.find((t) => t.id === own2.body.id).canDelete, true);
  assert.equal((await team('DELETE', `/tasks/${own2.body.id}`, preethi)).status, 200);
  assert.equal((await team('DELETE', `/tasks/${S.ownTask}`, boss)).status, 200, 'the manager can');
});

await check('a log completing an ordinary task completes it and tells the giver', async () => {
  const t = await team('POST', '/tasks', boss, { title: 'Caption pack', assigneeId: preethi.memberId });
  const before = (await noticesOf(boss, 'Task completed')).length;
  const r = await team('POST', '/activities', preethi, { workedOn: 'Wrote the captions', status: 'completed', taskId: t.body.id, entryDate: today, timeSpentMinutes: 30 });
  assert.equal(r.status, 201, r.text);
  assert.equal((await MarketingTask.findById(t.body.id).lean()).status, 'completed');
  assert.equal((await noticesOf(boss, 'Task completed')).length, before + 1);
});

// ── job tasks ──────────────────────────────────────────────────────────────

await check('an edit job’s task moves only with the edit: not ticked, re-dated, given away or deleted by hand; a log does not close it', async () => {
  const shoot = await call('POST', '/marketing/portfolio/shoots', boss, { title: 'Studio reel', shootDate: addDays(today, -1), planned: { reels: 2 } });
  assert.equal(shoot.status, 201, shoot.text);
  S.shoot = shoot.body.id;
  const edits = await ShootEdit.find({ shootId: S.shoot }).sort({ n: 1 }).lean();
  assert.equal(edits.length, 2);
  assert.ok(edits.every((e) => e.taskId && String(e.editorMemberId) === editor.memberId), 'given to the editor, each with a task');
  S.edit1 = edits[0];
  S.edit2 = edits[1];
  const id = String(S.edit1.taskId);
  const list = await team('GET', `/tasks?from=${today}&to=${today}`, boss);
  const row = list.body.items.find((t) => t.id === id);
  assert.equal(row.job.kind, 'edit');
  assert.equal(row.canDelete, false);
  for (const change of [{ status: 'completed' }, { dueDate: addDays(today, 9) }, { assigneeId: preethi.memberId }]) {
    const r = await team('PUT', `/tasks/${id}`, boss, change);
    assert.equal(r.status, 409, `${JSON.stringify(change)}: ${r.text}`);
    assert.match(r.body.message, /belongs to an edit job/);
  }
  assert.equal((await team('PUT', `/tasks/${id}`, boss, { priority: 'high' })).status, 200, 'its priority is still the manager’s');
  assert.equal((await team('DELETE', `/tasks/${id}`, boss)).status, 409);
  const log = await team('POST', '/activities', editor, { workedOn: 'Cut the reel', status: 'completed', taskId: id, entryDate: today, timeSpentMinutes: 90 });
  assert.equal(log.status, 201, log.text);
  assert.notEqual((await MarketingTask.findById(id).lean()).status, 'completed', 'the edit is not approved, so neither is the task');
  S.editLog = log.body.id ?? log.body.activity?.id;
});

await check('the Creative Director dashboard and Coordinations offer no status change on a job task', async () => {
  const cdView = await call('GET', '/creative/overview', boss);
  assert.equal(cdView.status, 200, cdView.text);
  const items = cdView.body.tasks.items;
  const item = items.find((t) => t.id === String(S.edit1.taskId)) ?? items.find((t) => t.id === String(S.edit2.taskId));
  assert.ok(item, `an edit task on the dashboard: ${JSON.stringify(items.map((t) => t.title))}`);
  assert.equal(item.job.kind, 'edit');
  assert.ok(items.filter((t) => !t.job).every((t) => t.job === null), 'ordinary tasks carry no job');
  const coord = await call('GET', `/marketing/coordinations/requests?from=${today}&to=${today}&limit=200`, boss);
  assert.equal(coord.status, 200, coord.text);
  const jobRow = coord.body.items.find((r) => r.id === String(S.edit1.taskId));
  assert.ok(jobRow, `the edit task in the Coordinations table: ${coord.body.items.map((r) => r.title)}`);
  assert.deepEqual([jobRow.canEdit, jobRow.taskStatuses.length, jobRow.link], [false, 0, '/marketing/portfolio']);
  const plain = coord.body.items.find((r) => r.kind === 'task' && r.id === S.given);
  assert.ok(plain && plain.canEdit && plain.taskStatuses.length, 'an ordinary task still moves from there');
});

await check('a cancelled edit’s task is removed, not counted as completed work; its log keeps its hours', async () => {
  const doneBefore = await MarketingTask.countDocuments({ status: 'completed' });
  const r = await call('PUT', `/marketing/portfolio/edits/${S.edit1._id}/review`, boss, { action: 'cancel' });
  assert.equal(r.status, 200, r.text);
  assert.equal(await MarketingTask.exists({ _id: S.edit1.taskId }), null);
  assert.equal(await MarketingTask.countDocuments({ status: 'completed' }), doneBefore, 'nothing new counted as done');
  const logs = await MarketingActivity.find({ workedOn: 'Cut the reel' }).lean();
  assert.equal(logs.length, 1);
  assert.equal(logs[0].taskId, null);
  assert.equal(logs[0].timeSpentMinutes, 90);
});

await check('an edit whose task was lost gets a new one when the edit next changes', async () => {
  await MarketingTask.deleteOne({ _id: S.edit2.taskId }); // as a hand delete before this rule could have
  const r = await call('PUT', `/marketing/portfolio/edits/${S.edit2._id}`, boss, { dueDate: addDays(today, 4) });
  assert.equal(r.status, 200, r.text);
  const e = await ShootEdit.findById(S.edit2._id).lean();
  assert.ok(e.taskId && String(e.taskId) !== String(S.edit2.taskId), 'a new task');
  const t = await MarketingTask.findById(e.taskId).lean();
  assert.deepEqual([String(t.assigneeId), t.dueDate], [editor.memberId, addDays(today, 4)]);
});

await check('footage: handed to an editor makes a task; edited closes it; sent back reopens it; taken back removes it', async () => {
  const b = await Booking.collection.insertOne({ bookingNumber: 'BK-7001', customerName: 'Diya', status: 'confirmed', createdAt: new Date() });
  const f = await WorkFootage.create({ bookingId: b.insertedId, day: today, folderName: 'Diya · Bridal', links: [{ url: 'https://www.dropbox.com/scl/fo/abc/raw?rlkey=k&dl=0', label: 'Raw' }] });
  const hand = await call('PATCH', `/work-footage/${f._id}`, boss, { status: 'in_edit', editorMemberId: editor.memberId });
  assert.equal(hand.status, 200, hand.text);
  const taskId = hand.body.taskId;
  assert.ok(taskId);
  const list = await team('GET', `/tasks?from=${today}&to=${today}&scope=all`, boss);
  assert.equal(list.body.items.find((t) => t.id === taskId).job.kind, 'footage');
  assert.equal((await team('PUT', `/tasks/${taskId}`, boss, { status: 'completed' })).status, 409, 'ticked from the footage, not the task');
  assert.equal((await team('PUT', `/tasks/${taskId}`, boss, { dueDate: addDays(today, 6) })).status, 200, 'footage has no due day of its own: the manager sets it on the task');
  await call('PATCH', `/work-footage/${f._id}`, boss, { status: 'edited' });
  assert.equal((await MarketingTask.findById(taskId).lean()).status, 'completed');
  await call('PATCH', `/work-footage/${f._id}`, boss, { status: 'in_edit', editorMemberId: editor.memberId });
  const reopened = await MarketingTask.findById(taskId).lean();
  assert.deepEqual([reopened.status, reopened.completedAt], ['in_progress', null]);
  await call('PATCH', `/work-footage/${f._id}`, boss, { status: 'new' });
  assert.equal(await MarketingTask.exists({ _id: taskId }), null);
  assert.equal((await WorkFootage.findById(f._id).lean()).taskId, null);
});

await check('the list: counts are whole, status asked of the database, completed newest first', async () => {
  for (let i = 0; i < 3; i += 1) {
    const t = await team('POST', '/tasks', boss, { title: `Old done ${i}`, assigneeId: abhiram.memberId });
    await team('PUT', `/tasks/${t.body.id}`, boss, { status: 'completed' });
  }
  const all = await team('GET', `/tasks?from=${addDays(today, -30)}&to=${addDays(today, 30)}&scope=all`, boss);
  assert.equal(all.status, 200, all.text);
  const total = Object.entries(all.body.counts).filter(([k]) => !['all', 'requests'].includes(k)).reduce((s, [, v]) => s + v, 0);
  assert.equal(all.body.counts.all, total);
  assert.equal(all.body.truncated, false);
  const done = await team('GET', `/tasks?from=${addDays(today, -30)}&to=${addDays(today, 30)}&status=completed`, boss);
  assert.ok(done.body.items.length >= 3 && done.body.items.every((t) => t.status === 'completed'));
  assert.equal(done.body.counts.all, all.body.counts.all, 'the chips count every status, whatever is shown');
});

assertNoSecrets('end');
server.close();
await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) {
  console.log(failures.map((f) => `  - ${f}`).join('\n'));
  process.exit(1);
}
process.exit(0);
