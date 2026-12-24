// Community groups: node --test tests/community.test.js
// The real routes, sign-in check, controllers and schemas on in-memory collections (tests/helpers/memoryMongo.js). No database.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';

const { default: mongoose } = await import('mongoose');
mongoose.set('autoIndex', false);
mongoose.set('autoCreate', false);
mongoose.set('bufferTimeoutMS', 500); // anything that is not in memory fails fast
const { default: express } = await import('express');
const { default: jwt } = await import('jsonwebtoken');
await import('../utils/asyncErrors.js');
const { inMemory } = await import('./helpers/memoryMongo.js');
const model = async (n) => (await import(`../models/${n}.js`)).default;
const [User, Employee, Department, Notification, Role, Group, Message, Read] = await Promise.all(
  ['User', 'Employee', 'Department', 'Notification', 'Role', 'CommunityGroup', 'CommunityMessage', 'CommunityRead'].map(model),
);
const { ceoVerdict } = await import('../utils/ceoAccess.js');
const { default: communityRoutes } = await import('../routes/communityRoutes.js');
// Set after the imports: config/cloudinary.js reads the developer's own .env over whatever was set before.
process.env.JWT_SECRET = 'test-only-secret';
process.env.CLOUDINARY_CLOUD_NAME = 'teamn';

const users = inMemory(User);
const emps = inMemory(Employee);
const depts = inMemory(Department);
const notes = inMemory(Notification);
inMemory(Role);
inMemory(Group, [(g) => (g.departmentId && g.active ? String(g.departmentId) : null)]);
const messages = inMemory(Message, [(m) => (m.clientId ? `${m.groupId}|${m.senderId}|${m.clientId}` : null)]);
inMemory(Read, [(r) => `${r.groupId}|${r.userId}`]);

let server;
let base;
before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/community', communityRoutes);
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api/community`;
});
after(() => server.close());

const oid = () => new mongoose.Types.ObjectId();
const dept = (name) => { const d = { _id: oid(), name, key: name.toLowerCase(), head: null, active: true }; depts.push(d); return d; };
const login = (name, role, extra = {}) => {
  const u = { _id: oid(), name, email: `${name}@t.test`, role, active: true, ...extra };
  users.push(u);
  return { ...u, id: String(u._id), row: u, token: jwt.sign({ id: String(u._id) }, process.env.JWT_SECRET) };
};
const call = async (who, method, path, body) => {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(who ? { authorization: `Bearer ${who.token}` } : {}) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const ok = async (...a) => { const r = await call(...a); assert.ok(r.status < 300, `${a[1]} ${a[2]} → ${r.status} ${r.body?.message}`); return r.body; };
const refused = async (status, ...a) => { const r = await call(...a); assert.equal(r.status, status, `${a[1]} ${a[2]} → ${r.status} ${r.body?.message}`); return r.body.message; };
const say = (who, g, text, more = {}) => ok(who, 'POST', `/groups/${g}/messages`, { text, ...more });
const chat = async (who, g, q = '') => (await ok(who, 'GET', `/groups/${g}/messages${q}`)).messages;
const age = (id, ms) => { const m = messages.find((x) => String(x._id) === id); m.createdAt = new Date(m.createdAt.getTime() - ms); };

const sales = dept('Sales');
const hrDept = dept('HR');
const fleet = dept('Fleet');
const headEmp = { _id: oid(), name: 'Head' };
const linkedEmp = { _id: oid(), departmentId: sales._id };
const namedEmp = { _id: oid(), departmentId: null, department: ' sales ' };
emps.push(headEmp, linkedEmp, namedEmp);
sales.head = headEmp._id;

const admin = login('Admin', 'admin');
const hr = login('Hr', 'hr', { departmentId: hrDept._id });
const head = login('Head', 'sales', { employeeId: headEmp._id }); // the head only by Department.head
const asha = login('Asha', 'sales', { departmentId: sales._id });
const binu = login('Binu', 'sales', { employeeId: linkedEmp._id }); // team from the staff record, by link
const chitra = login('Chitra', 'employee', { employeeId: namedEmp._id }); // …and by name
const driver = login('Driver', 'driver', { departmentId: fleet._id });
const temp = login('Temp', 'driver', { departmentId: sales._id, accessExpiresAt: new Date(Date.now() + 864e5) });
const ceo = login('Ceo', 'ceo');
login('Gone', 'sales', { departmentId: sales._id, active: false });

test('who may make a group, and each person sees their own team', async () => {
  assert.deepEqual(await ok(asha, 'GET', '/me'), { team: 'Sales', canCreate: false, teams: [] });
  assert.equal((await ok(chitra, 'GET', '/me')).team, 'Sales');
  const h = await ok(head, 'GET', '/me');
  assert.equal(h.canCreate, true);
  assert.deepEqual(h.teams.map((t) => t.name), ['Sales']);
  assert.equal((await ok(hr, 'GET', '/me')).teams.length, 3);
  await refused(403, asha, 'POST', '/groups', { name: 'x' });
  await refused(403, driver, 'POST', '/groups', { name: 'x' });
  await refused(403, ceo, 'POST', '/groups', { name: 'x' });
  await refused(403, head, 'POST', '/groups', { name: 'x', departmentId: String(fleet._id) });
  await refused(403, asha, 'GET', '/people');
  await refused(401, null, 'GET', '/groups');
});

let team;
test('a team group takes in the whole team, and nobody else can see it — admin and HR included', async () => {
  team = (await ok(head, 'POST', '/groups', { name: '  Sales   Team ', departmentId: String(sales._id) })).id;
  const g = await ok(head, 'GET', `/groups/${team}`);
  assert.equal(g.name, 'Sales Team');
  assert.deepEqual(g.members.map((m) => m.name), ['Head', 'Asha', 'Binu', 'Chitra'], 'admins first; no temporary, inactive or other-team login');
  assert.equal(g.isAdmin, true);
  assert.equal((await ok(asha, 'GET', '/groups'))[0].name, 'Sales Team');
  const { id: mid } = await say(asha, team, 'hello');
  for (const outsider of [admin, hr, driver, temp, ceo]) {
    assert.deepEqual(await ok(outsider, 'GET', '/groups'), []);
    assert.equal((await ok(outsider, 'GET', '/unread-count')).count, 0);
    for (const [m, p, b] of [
      ['GET', ''], ['GET', '/messages'], ['POST', '/messages', { text: 'x' }], ['DELETE', `/messages/${mid}?for=everyone`],
      ['POST', '/read', { messageId: mid }], ['GET', `/messages/${mid}/files/0`], ['POST', '/attachments'], ['PUT', '/mute', { muted: true }],
    ]) await refused(404, outsider, m, `/groups/${team}${p}`, b);
  }
  await refused(409, admin, 'POST', '/groups', { name: 'Again', departmentId: String(sales._id) });
  await refused(404, asha, 'GET', '/groups/not-an-id');
});

test('moving to another department moves the person out of the team group at once', async () => {
  asha.row.departmentId = fleet._id;
  await refused(404, asha, 'GET', `/groups/${team}/messages`);
  asha.row.departmentId = sales._id;
  await ok(asha, 'GET', `/groups/${team}/messages`);
});

test('unread, alerts (one per group until opened, no message text) and seen by', async () => {
  const mine = () => notes.filter((n) => String(n.recipient) === binu.id && n.type === 'community_message');
  await say(asha, team, 'secret figure 48211');
  const last = await say(asha, team, 'second');
  assert.equal(mine().length, 1, 'not one alert per message');
  assert.ok(!JSON.stringify(notes).includes('48211'));
  assert.ok(!notes.some((n) => [admin.id, hr.id].includes(String(n.recipient))), 'no admin copy');
  assert.equal((await ok(binu, 'GET', '/unread-count')).count, 3);
  assert.equal((await ok(asha, 'GET', '/unread-count')).count, 0, 'own messages are not unread');
  await ok(binu, 'POST', `/groups/${team}/read`, { messageId: last.id });
  assert.equal((await ok(binu, 'GET', '/unread-count')).count, 0);
  assert.equal(mine()[0].read, true);
  const seen = await ok(asha, 'GET', `/groups/${team}/messages/${last.id}/seen`);
  assert.deepEqual(seen.seen.map((p) => p.name), ['Binu']);
  assert.deepEqual(seen.notYet.map((p) => p.name), ['Head', 'Chitra']);
  await refused(403, binu, 'GET', `/groups/${team}/messages/${last.id}/seen`);
  await ok(binu, 'PUT', `/groups/${team}/mute`, { muted: true });
  await say(asha, team, 'third');
  assert.equal(mine().length, 1, 'muted: no alert');
  assert.equal((await ok(binu, 'GET', '/unread-count')).count, 0, 'muted: not in the menu badge');
  assert.equal((await ok(binu, 'GET', '/groups'))[0].unread, 1, 'still counted on the group');
});

test('edit: own message, 15 minutes', async () => {
  const m = await say(asha, team, 'metting at 5');
  const since = encodeURIComponent((await ok(binu, 'GET', `/groups/${team}/messages`)).now);
  const e = await ok(asha, 'PATCH', `/groups/${team}/messages/${m.id}`, { text: 'meeting at 5' });
  assert.deepEqual([e.text, e.edited], ['meeting at 5', true]);
  assert.equal((await chat(binu, team, `?since=${since}`)).find((x) => x.id === m.id).text, 'meeting at 5', 'others get the change');
  await refused(403, binu, 'PATCH', `/groups/${team}/messages/${m.id}`, { text: 'x' });
  await refused(403, head, 'PATCH', `/groups/${team}/messages/${m.id}`, { text: 'x' });
  await refused(400, asha, 'PATCH', `/groups/${team}/messages/${m.id}`, { text: '  ' });
  age(m.id, 16 * 60_000);
  assert.match(await refused(400, asha, 'PATCH', `/groups/${team}/messages/${m.id}`, { text: 'late' }), /15 minutes/);
});

test('delete for everyone empties the message, the quote and the pin; delete for me hides it from me only', async () => {
  const m = await say(asha, team, 'wrong price');
  const reply = await say(binu, team, 'ok', { replyTo: m.id });
  assert.equal(reply.replyTo.text, 'wrong price');
  await ok(head, 'PUT', `/groups/${team}/messages/${m.id}/pin`, { pinned: true });
  assert.equal((await chat(binu, team, '?pinned=1')).length, 1);
  await refused(403, binu, 'DELETE', `/groups/${team}/messages/${m.id}?for=everyone`);
  await ok(asha, 'DELETE', `/groups/${team}/messages/${m.id}?for=everyone`);
  const list = await chat(binu, team);
  assert.deepEqual([list.find((x) => x.id === m.id).deleted, list.find((x) => x.id === m.id).text], [true, '']);
  assert.equal(list.find((x) => x.id === reply.id).replyTo.text, 'This message was deleted');
  assert.equal(messages.find((x) => String(x._id) === m.id).text, '', 'gone from the database too');
  assert.equal((await chat(binu, team, '?pinned=1')).length, 0);
  await refused(400, asha, 'PATCH', `/groups/${team}/messages/${m.id}`, { text: 'back' });
  await refused(400, binu, 'POST', `/groups/${team}/messages`, { text: 'x', replyTo: m.id });

  await ok(binu, 'DELETE', `/groups/${team}/messages/${reply.id}?for=me`);
  assert.ok(!(await chat(binu, team)).some((x) => x.id === reply.id));
  assert.ok((await chat(asha, team)).some((x) => x.id === reply.id));

  const old = await say(asha, team, 'old one');
  age(old.id, 49 * 3_600_000);
  assert.match(await refused(400, asha, 'DELETE', `/groups/${team}/messages/${old.id}?for=everyone`), /48 hours/);
  assert.equal((await ok(head, 'DELETE', `/groups/${team}/messages/${old.id}?for=everyone`)).deletedByAdmin, true, 'the group admin always can');
});

test('sending: retry posts once, admins-only groups, empty text, foreign links, paging and search', async () => {
  const a = await say(asha, team, 'once', { clientId: 'c1' });
  assert.equal((await say(asha, team, 'once', { clientId: 'c1' })).id, a.id);
  await refused(400, asha, 'POST', `/groups/${team}/messages`, { text: '   ' });
  await refused(400, asha, 'POST', `/groups/${team}/messages`, { attachments: [{ url: 'https://evil.example/team_n_crm/community/a.pdf' }] });
  const f = await say(asha, team, '', { attachments: [{ url: 'https://res.cloudinary.com/teamn/raw/upload/v1/team_n_crm/community/a.pdf', name: 'a.pdf', size: 9 }] });
  assert.deepEqual(f.attachments, [{ name: 'a.pdf', size: 9, mime: '' }], 'the stored link is not sent out');
  await refused(403, asha, 'PATCH', `/groups/${team}`, { onlyAdminsPost: true });
  await ok(head, 'PATCH', `/groups/${team}`, { onlyAdminsPost: true });
  await refused(403, asha, 'POST', `/groups/${team}/messages`, { text: 'x' });
  assert.equal((await ok(asha, 'GET', `/groups/${team}`)).canPost, false);
  await say(head, team, 'notice');
  await ok(head, 'PATCH', `/groups/${team}`, { onlyAdminsPost: false });
  for (let i = 0; i < 60; i += 1) await say(asha, team, `row ${i} (a+b)`);
  const p1 = await ok(binu, 'GET', `/groups/${team}/messages`);
  assert.deepEqual([p1.messages.length, p1.hasMore, p1.messages.at(-1).text], [50, true, 'row 59 (a+b)']);
  const p2 = await ok(binu, 'GET', `/groups/${team}/messages?before=${p1.messages[0].id}`);
  assert.equal(p2.messages.at(-1).text, 'row 9 (a+b)');
  assert.equal((await chat(binu, team, `?q=${encodeURIComponent('ROW 7 (a+b)')}`)).length, 1);
});

test('a hand-picked group: add, remove, group admins, leave, delete', async () => {
  const g = (await ok(hr, 'POST', '/groups', { name: 'Event crew', memberIds: [driver.id, ceo.id, asha.id] })).id;
  assert.equal(notes.filter((n) => n.type === 'community_added' && String(n.recipient) === driver.id).length, 1);
  await refused(403, driver, 'POST', `/groups/${g}/members`, { userIds: [binu.id] });
  await ok(hr, 'POST', `/groups/${g}/members`, { userIds: [binu.id, temp.id] });
  await ok(temp, 'GET', `/groups/${g}`);
  await ok(ceo, 'POST', `/groups/${g}/messages`, { text: 'from the CEO' });
  await refused(400, hr, 'PUT', `/groups/${g}/members/${ceo.id}/admin`, { admin: true });
  await refused(400, hr, 'PUT', `/groups/${g}/members/${hr.id}/admin`, { admin: false });
  await ok(hr, 'DELETE', `/groups/${g}/members/${driver.id}`);
  await refused(404, driver, 'GET', `/groups/${g}/messages`);
  await ok(hr, 'PUT', `/groups/${g}/members/${asha.id}/admin`, { admin: true });
  await ok(asha, 'GET', '/people');
  await ok(hr, 'POST', `/groups/${g}/leave`);
  await refused(404, hr, 'GET', `/groups/${g}`);
  await ok(asha, 'POST', `/groups/${g}/leave`);
  assert.equal((await ok(binu, 'GET', `/groups/${g}`)).isAdmin, true, 'someone left always runs it');
  await ok(binu, 'DELETE', `/groups/${g}`);
  await refused(404, ceo, 'GET', `/groups/${g}`);
});

test('team group: extra people by hand; team members cannot be removed or leave; an ex-admin keeps no access', async () => {
  await ok(head, 'POST', `/groups/${team}/members`, { userIds: [driver.id] });
  assert.match(await refused(400, head, 'DELETE', `/groups/${team}/members/${binu.id}`), /team/);
  await refused(400, binu, 'POST', `/groups/${team}/leave`);
  await ok(head, 'DELETE', `/groups/${team}/members/${driver.id}`);
  await ok(head, 'PUT', `/groups/${team}/members/${binu.id}/admin`, { admin: true });
  assert.match(await refused(400, binu, 'PUT', `/groups/${team}/members/${head.id}/admin`, { admin: false }), /heads this team/);
  linkedEmp.departmentId = fleet._id;
  await refused(404, binu, 'GET', `/groups/${team}`);
});

test('leadership logins can take part but not run groups', () => {
  for (const [m, p] of [['POST', 'messages'], ['PATCH', 'messages/m'], ['DELETE', 'messages/m'], ['POST', 'read'], ['PUT', 'mute'], ['POST', 'leave'], ['POST', 'attachments']]) {
    assert.equal(ceoVerdict(m, `/api/community/groups/g/${p}`).ok, true, `${m} ${p}`);
  }
  for (const [m, p] of [['POST', ''], ['PATCH', '/g'], ['DELETE', '/g'], ['POST', '/g/members'], ['PUT', '/g/messages/m/pin']]) {
    assert.equal(ceoVerdict(m, `/api/community/groups${p}`).ok, false, `${m} ${p}`);
  }
});
