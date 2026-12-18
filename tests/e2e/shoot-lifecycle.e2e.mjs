// End-to-end check of a shoot's LIFECYCLE ON AUTOPILOT (Portfolio automation, 2026-12-17) against a THROWAWAY local MongoDB (needs a
// mongod on 127.0.0.1:27099; refuses anything else, drops its database first). Dropbox is off here (tests/e2e/shoot-dropbox.e2e.mjs).
//
//   node tests/e2e/shoot-lifecycle.e2e.mjs
//
// the shoot day → In Production (not while the cost waits) → editing → Post-production → all approved → posted → Completed; the daily
// reminders, each once, and only after their time; the switches; shoot templates; suggested shoots from bookings.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
process.env.MARKETING_TEAM_FROM_HR = 'off';
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'DROPBOX_ACCESS_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'PORTFOLIO_AUTOMATION']) process.env[k] = '';
await mongoose.connect('mongodb://127.0.0.1:27099/shoot_lifecycle_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const User = await imp('models/User.js');
const Employee = await imp('models/Employee.js');
const Booking = await imp('models/Booking.js');
const Notification = await imp('models/Notification.js');
const MarketingAsset = await imp('models/MarketingAsset.js');
const MarketingShoot = await imp('models/MarketingShoot.js');
const ContentItem = await imp('models/ContentItem.js');
const ShootEdit = await imp('models/ShootEdit.js');
const { MarketingTeamMember, MarketingRole, MarketingMemberRole } = await import(new URL('models/MarketingEod.js', root));
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
const { istDay, addDays } = await import(new URL('utils/marketingTeamStats.js', root));
const { runPortfolioAutomation } = await import(new URL('services/portfolioAutomation.js', root));
const { _resetPortfolioSettings } = await import(new URL('services/portfolioSettings.js', root));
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
  try { await fn(); pass += 1; console.log(`  ✔ ${name}`); } catch (e) { failures.push(name); console.log(`  ✖ ${name}\n      ${String(e.stack ?? e.message).split('\n').slice(0, 14).join('\n      ')}`); }
};

const { default: Role } = await import(new URL('models/Role.js', root));
await Role.updateOne({ key: 'marketing_staff' }, { $setOnInsert: { key: 'marketing_staff', label: 'Marketing staff', permissions: ['marketing'] } }, { upsert: true });
const roleIds = {};
for (const name of ['Video Editor', 'Content Creator', 'Creative Director', 'Photographer']) roleIds[name] = (await MarketingRole.create({ name })).id;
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
  return { id: String(user._id), name: key, employeeId: String(emp._id), memberId: member ? String(member._id) : null, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const boss = await login('Boss', 'marketing_admin');
const cd = await login('Celine', 'marketing_staff', { team: 'Creative Director', extra: { creativeDirector: true } });
const asha = await login('Asha', 'marketing_staff', { team: 'Video Editor' });
const preethi = await login('Preethi', 'marketing_staff', { team: 'Content Creator' });
const ravi = await login('Ravi', 'marketing_staff', { team: 'Photographer' });
const fin = await login('Farah', 'finance_head');

const today = istDay(new Date());
// a time on [day] in IST (minutes after midnight)
const istAt = (day, min) => new Date(Date.parse(`${day}T00:00:00Z`) + (min - 330) * 60000);
const S = {};
const shootDoc = (id) => MarketingShoot.findById(id).lean();
const notes = (type, who) => Notification.find({ type, recipient: who.id }).sort({ createdAt: 1 }).lean();
const LINK = (name) => `https://www.dropbox.com/scl/fi/abc123/${encodeURIComponent(name)}?rlkey=k1&dl=0`;

await check('settings: defaults; only a manager changes them; numbers and switches checked', async () => {
  const g = await pf('GET', '/automation', preethi);
  assert.equal(g.status, 200, g.text);
  assert.equal(g.body.editDays, 3);
  assert.equal(g.body.reminderAt, '09:30');
  assert.equal(g.body.canChange, false);
  assert.equal(g.body.switches.find((s) => s.key === 'keepCompanyCopies').on, false);
  assert.ok(g.body.switches.filter((s) => s.key !== 'keepCompanyCopies').every((s) => s.on));
  assert.equal((await pf('PUT', '/automation', preethi, { editDays: 4 })).status, 403);
  assert.equal((await pf('PUT', '/automation', boss, { editDays: 99 })).status, 400);
  assert.equal((await pf('PUT', '/automation', boss, { switches: { nope: true } })).status, 400);
  const p = await pf('PUT', '/automation', boss, { editDays: 4, reminderAt: '08:00' });
  assert.equal(p.status, 200, p.text);
  assert.equal(p.body.editDays, 4);
  assert.equal(p.body.reminderAt, '08:00');
});

await check('a new shoot\'s edits are due its post-production day; with auto-assign off nobody is given them (managers told)', async () => {
  const r = await pf('POST', '/shoots', preethi, { title: 'Model lookbook', shootDate: addDays(today, -1), planned: { reels: 1, stills: 1 }, crew: [{ memberId: ravi.memberId, role: 'Photographer' }] });
  assert.equal(r.status, 201, r.text);
  S.lookbook = r.body.id;
  const e = await ShootEdit.find({ shootId: S.lookbook }).sort({ output: 1 }).lean();
  // the post-production milestone (shoot day + 2 by default) is the due day; the set days only count when the shoot has none
  assert.ok(e.every((x) => x.dueDate === addDays(today, 1)), e.map((x) => x.dueDate).join());
  assert.ok(e.every((x) => x.editorName === 'Asha'));
  assert.equal((await pf('PUT', '/automation', boss, { switches: { autoAssignEditors: false } })).status, 200);
  const r2 = await pf('POST', '/shoots', boss, { title: 'No auto editor', shootDate: addDays(today, 9), planned: { reels: 1 } });
  assert.equal((await ShootEdit.findOne({ shootId: r2.body.id }).lean()).editorMemberId, null);
  assert.ok((await notes('shoot_edit_assigned', cd)).some((x) => /no editor yet/.test(x.body)), 'the reviewers are asked to choose (not the one who planned it)');
  assert.equal((await pf('PUT', '/automation', boss, { switches: { autoAssignEditors: true } })).status, 200);
});

await check('the run: a shoot whose day has come moves to In Production by itself (its header says so); one whose cost waits stays', async () => {
  const held = await pf('POST', '/shoots', boss, { title: 'Costly shoot', shootDate: addDays(today, -1), planned: { reels: 1 } });
  S.costly = held.body.id;
  await MarketingShoot.updateOne({ _id: S.costly }, { $set: { costLines: [{ category: 'studio', label: 'Studio', amount: 20000 }], costStatus: 'pending', costRequested: 20000 } });
  await runPortfolioAutomation({ now: new Date() });
  const s = await shootDoc(S.lookbook);
  assert.equal(s.status, 'in_production');
  const d = await pf('GET', `/shoots/${S.lookbook}`, preethi);
  assert.equal(d.body.autoLog[0].text, 'Moved to In Production — the shoot day');
  assert.equal((await shootDoc(S.costly)).status, 'planned', 'the Finance Head\'s gate holds');
});

await check('editing started → Post-production; every edit approved → its milestone done', async () => {
  const [reel, still] = await ShootEdit.find({ shootId: S.lookbook }).sort({ output: 1 }).lean();
  assert.equal((await pf('POST', `/edits/${reel._id}/version`, asha, { url: LINK('Reel 1.mp4') })).status, 201);
  assert.equal((await shootDoc(S.lookbook)).status, 'post_production');
  assert.equal((await pf('POST', `/edits/${still._id}/version`, asha, { url: LINK('Still 1.jpg') })).status, 201);
  assert.equal((await pf('PUT', `/edits/${reel._id}/review`, cd, { action: 'approve', version: 1 })).status, 200);
  let s = await shootDoc(S.lookbook);
  assert.equal(s.milestones.find((m) => m.key === 'post_production').doneAt, null, 'one still open');
  assert.equal((await pf('PUT', `/edits/${still._id}/review`, cd, { action: 'approve', version: 1 })).status, 200);
  s = await shootDoc(S.lookbook);
  assert.ok(s.milestones.find((m) => m.key === 'post_production').doneAt);
  assert.ok(s.autoDone.post_production);
  assert.equal(s.status, 'post_production');
  S.reel = String(reel._id);
  S.still = String(still._id);
});

await check('reopened → its milestone is open again; approved again → done', async () => {
  assert.equal((await pf('PUT', `/edits/${S.still}/review`, cd, { action: 'reopen', version: 1, reasons: ['editing'], note: 'Colour is off on the skin' })).status, 200);
  assert.equal((await shootDoc(S.lookbook)).autoDone.post_production, null);
  assert.equal((await pf('POST', `/edits/${S.still}/version`, asha, { url: LINK('Still 1 v2.jpg') })).status, 201);
  assert.equal((await pf('PUT', `/edits/${S.still}/review`, cd, { action: 'approve', version: 2 })).status, 200);
  assert.ok((await shootDoc(S.lookbook)).autoDone.post_production);
});

await check('every approved output posted → the run completes the shoot (distribution done, said in its header)', async () => {
  const assets = await MarketingAsset.find({ shootId: S.lookbook, isFinal: true }).lean();
  assert.equal(assets.length, 2);
  await ContentItem.create({ title: 'Reel post', status: 'published', assetId: assets[0]._id, brand: 'main', scheduledDate: new Date() });
  await runPortfolioAutomation({ now: new Date() });
  assert.equal((await shootDoc(S.lookbook)).status, 'post_production', 'one output still to post');
  await ContentItem.create({ title: 'Still post', status: 'published', assetId: assets[1]._id, brand: 'main', scheduledDate: new Date() });
  await runPortfolioAutomation({ now: new Date() });
  const s = await shootDoc(S.lookbook);
  assert.equal(s.status, 'completed');
  assert.ok(s.milestones.find((m) => m.key === 'distribution').doneAt);
  assert.ok(s.autoLog.some((l) => l.text === 'Completed — every output is posted'));
});

await check('the status switch off: the run leaves shoots as they are', async () => {
  const r = await pf('POST', '/shoots', boss, { title: 'Manual only', shootDate: addDays(today, -2), planned: { reels: 1 } });
  assert.equal((await pf('PUT', '/automation', boss, { switches: { autoStatus: false } })).status, 200);
  await runPortfolioAutomation({ now: new Date() });
  assert.equal((await shootDoc(r.body.id)).status, 'planned');
  assert.equal((await pf('PUT', '/automation', boss, { switches: { autoStatus: true } })).status, 200);
  await runPortfolioAutomation({ now: new Date() });
  assert.equal((await shootDoc(r.body.id)).status, 'in_production');
});

await check('the daily reminders wait for their time, then go once: shoot tomorrow → crew; cost waiting → creator + Finance Head', async () => {
  const tomorrow = await pf('POST', '/shoots', preethi, { title: 'Celebrity shoot', shootDate: addDays(today, 1), location: 'Kochi studio', crew: [{ memberId: ravi.memberId, role: 'Photographer' }, { employeeId: asha.employeeId, name: 'Asha', role: 'Editor' }] });
  assert.equal(tomorrow.status, 201, tomorrow.text);
  S.tomorrow = tomorrow.body.id;
  await MarketingShoot.updateOne({ _id: S.tomorrow }, { $set: { logistics: { callTime: '06:45', checklist: [{ text: 'Agreement signed', done: false }, { text: 'Lights', done: false }] } } });
  // the earlier runs (real clock) already sent today's other reminders: these count only the new ones
  const eveOf = async (who) => (await notes('shoot_reminder', who)).filter((x) => /^Tomorrow:/.test(x.title));
  const soon = await pf('POST', '/shoots', preethi, { title: 'Brand shoot', shootDate: addDays(today, 2) });
  await MarketingShoot.updateOne({ _id: soon.body.id }, { $set: { costLines: [{ category: 'props', label: 'Props', amount: 8000 }], costStatus: 'pending', costRequested: 8000 } });
  // 07:00 IST, before the 08:00 set above: nothing yet
  let out = await runPortfolioAutomation({ now: istAt(today, 7 * 60) });
  assert.equal(out.reminders, 0);
  assert.equal((await eveOf(ravi)).length, 0);
  // the day was already claimed by the real-clock runs: a new day's claim is what lets them go — force stands for today's first run
  out = await runPortfolioAutomation({ now: istAt(today, 8 * 60 + 10), force: true });
  assert.ok(out.reminders >= 2, JSON.stringify(out));
  const eve = await eveOf(ravi);
  assert.equal(eve.length, 1);
  assert.equal(eve[0].title, 'Tomorrow: Celebrity shoot');
  assert.equal(eve[0].body, 'Call 06:45 · Kochi studio · 2 checklist items still open');
  assert.equal(eve[0].link, `/marketing/portfolio?tab=planner&shoot=${S.tomorrow}`);
  assert.equal((await eveOf(asha)).length, 1, 'the crew artist by her employee record');
  assert.ok((await notes('shoot_reminder', fin)).some((x) => /Cost not approved: Brand shoot/.test(x.title)));
  assert.ok((await notes('shoot_reminder', preethi)).some((x) => /Cost not approved: Brand shoot/.test(x.title)), 'its creator');
  // the same day again: nothing more
  out = await runPortfolioAutomation({ now: istAt(today, 9 * 60) });
  assert.equal(out.reminders, 0, 'the day is claimed');
  out = await runPortfolioAutomation({ now: istAt(today, 9 * 60), force: true });
  assert.equal(out.reminders, 0, 'each reminder once');
  assert.equal((await eveOf(ravi)).length, 1);
});

await check('next day: no raw footage → crew + managers; edits late → their editor; managers get one late digest; each once', async () => {
  const next = addDays(today, 1);
  // an edit due yesterday-of-next, still open
  const r = await pf('POST', '/shoots', boss, { title: 'Late edits shoot', shootDate: addDays(today, -6), planned: { reels: 2 } });
  await ShootEdit.updateMany({ shootId: r.body.id }, { $set: { dueDate: addDays(today, -1) } });
  const out = await runPortfolioAutomation({ now: istAt(next, 8 * 60 + 5) });
  assert.ok(out.reminders >= 3, JSON.stringify(out));
  const late = (await notes('shoot_edit_due', asha)).filter((x) => /^Late: Reel \d · Late edits shoot/.test(x.title));
  assert.equal(late.length, 2);
  const digest = (await notes('shoot_edit_due', cd)).filter((x) => /late edit/.test(x.title));
  assert.equal(digest.length, 1);
  assert.match(digest[0].body, /Asha: .*Reel 1 \(Late edits shoot\), Reel 2 \(Late edits shoot\)/);
  assert.ok((await notes('shoot_reminder', cd)).some((x) => /No raw footage yet: Late edits shoot/.test(x.title)), 'raw missing → managers');
  // forced again the same day: the keys hold
  await runPortfolioAutomation({ now: istAt(next, 9 * 60), force: true });
  assert.equal((await notes('shoot_edit_due', asha)).filter((x) => /^Late: Reel \d · Late edits shoot/.test(x.title)).length, 2);
  assert.equal((await notes('shoot_edit_due', cd)).filter((x) => /late edit/.test(x.title)).length, 1);
});

await check('waiting for review 2+ days → reviewers; approved but not posted 5+ days → Marketing; the reminders switch off → nothing', async () => {
  const r = await pf('POST', '/shoots', boss, { title: 'Waiting shoot', shootDate: addDays(today, -8), planned: { reels: 2 } });
  const [a, b] = await ShootEdit.find({ shootId: r.body.id }).sort({ n: 1 }).lean();
  assert.equal((await pf('POST', `/edits/${a._id}/version`, asha, { url: LINK('w1.mp4') })).status, 201);
  assert.equal((await pf('POST', `/edits/${b._id}/version`, asha, { url: LINK('w2.mp4') })).status, 201);
  await ShootEdit.updateOne({ _id: a._id }, { $set: { statusAt: new Date(Date.now() - 3 * 864e5) } });
  assert.equal((await pf('PUT', `/edits/${b._id}/review`, cd, { action: 'approve', version: 1 })).status, 200);
  const asset = await MarketingAsset.findOne({ shootId: r.body.id, isFinal: true }).lean();
  await MarketingAsset.updateOne({ _id: asset._id }, { $set: { approvedAt: new Date(Date.now() - 6 * 864e5) } });
  const day3 = addDays(today, 2);
  assert.equal((await pf('PUT', '/automation', boss, { switches: { reminders: false } })).status, 200);
  assert.equal((await runPortfolioAutomation({ now: istAt(day3, 8 * 60 + 1) })).reminders, 0);
  assert.equal((await pf('PUT', '/automation', boss, { switches: { reminders: true } })).status, 200);
  await runPortfolioAutomation({ now: istAt(day3, 8 * 60 + 2), force: true });
  assert.ok((await notes('shoot_edit_review', cd)).some((x) => /^Waiting for review: Reel 1 · Waiting shoot/.test(x.title)));
  assert.ok((await notes('shoot_reminder', boss)).some((x) => /^Not posted yet: /.test(x.title)));
});

await check('templates: the five starters appear the first time; managers add, change and archive; a shoot saved as one keeps its plan', async () => {
  const g = await pf('GET', '/templates', preethi);
  assert.equal(g.status, 200, g.text);
  assert.deepEqual(g.body.items.map((t) => t.name).sort(), ['Brand / product', 'Bridal (client)', 'Celebrity shoot', 'Influencer collab', 'Model shoot']);
  assert.equal(g.body.canChange, false);
  assert.equal((await pf('POST', '/templates', preethi, { name: 'Mine' })).status, 403);
  assert.equal((await pf('POST', '/templates', boss, { name: '' })).status, 400);
  const c = await pf('POST', '/templates', boss, { name: 'Saree draping reel', kind: 'model', planned: { reels: 3 }, checklist: ['Sarees ironed'], isDefault: true });
  assert.equal(c.status, 201, c.text);
  const u = await pf('PUT', `/templates/${c.body.id}`, boss, { name: 'Saree draping reels', kind: 'model', planned: { reels: 4 } });
  assert.equal(u.body.planned.reels, 4);
  const s = await pf('POST', `/shoots/${S.tomorrow}/template`, boss, { name: 'Celebrity (ours)' });
  assert.equal(s.status, 201, s.text);
  assert.deepEqual(s.body.checklist, ['Agreement signed', 'Lights']);
  assert.deepEqual(s.body.crewRoles, ['Photographer', 'Editor']);
  assert.equal((await pf('DELETE', `/templates/${c.body.id}`, boss)).status, 200);
  const after = (await pf('GET', '/templates', boss)).body.items.map((t) => t.name);
  assert.ok(!after.includes('Saree draping reels'));
  assert.ok(after.includes('Celebrity (ours)'));
});

await check('suggested shoots: works marked "content creation" in the next 30 days without a shoot, filled in; gone once planned', async () => {
  const mk = (num, day, extra = {}) => {
    const at = new Date(`${day}T06:30:00Z`);
    return Booking.create({ customerName: `Bride ${num}`, service: 'Bridal Makeup', bookingNumber: num, status: 'confirmed', selectedDates: [day], bookingDate: at, serviceStart: at, serviceEnd: at, totalPrice: 30000, contentCreationRequired: true, address: '12 Rose Villa, Edappally', district: 'Ernakulam', venueGeo: { area: 'Edappally', district: 'Ernakulam' }, assignedStaff: [{ employeeId: asha.employeeId, artistName: 'Asha', role: 'Lead artist' }], ...extra });
  };
  const b1 = await mk('BK-8001', addDays(today, 10));
  await mk('BK-8002', addDays(today, 40));
  await mk('BK-8003', addDays(today, 5), { contentCreationRequired: false });
  await mk('BK-8004', addDays(today, 6), { status: 'cancelled' });
  const g = await pf('GET', '/suggested-shoots', preethi);
  assert.equal(g.status, 200, g.text);
  assert.deepEqual(g.body.items.map((x) => x.bookingNumber), ['BK-8001']);
  const p = g.body.items[0].prefill;
  assert.equal(p.shootDate, addDays(today, 10));
  // the locality and district — never the street address (audit CP-16)
  assert.equal(p.location, 'Edappally, Ernakulam');
  assert.equal(p.mapUrl, '');
  assert.deepEqual(p.crew, [{ employeeId: asha.employeeId, name: 'Asha', role: 'Lead artist' }]);
  assert.equal(p.templateKind, 'bridal');
  assert.equal((await pf('POST', '/shoots', preethi, { title: p.title, shootDate: p.shootDate, bookingId: String(b1._id) })).status, 201);
  assert.equal((await pf('GET', '/suggested-shoots', preethi)).body.items.length, 0);
});

_resetPortfolioSettings();
server.close();
await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
