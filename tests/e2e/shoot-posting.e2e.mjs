// End-to-end check of READY TO POST → SHOOT OUTPUTS and the Shoot Reports' results (Portfolio automation Phase 3, 2026-12-17) against a
// THROWAWAY local MongoDB (needs a mongod on 127.0.0.1:27099; refuses anything else, drops its database first):
//
//   node tests/e2e/shoot-posting.e2e.mjs
//
// approved edits wait to be posted with a draft caption → posted (its Instagram link becomes the Socials post; the sync's figures then
// count) / not posting / undo → every output answered → the shoot completes → Shoot Reports: views, cost per output, per editor.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
process.env.MARKETING_TEAM_FROM_HR = 'off';
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'DROPBOX_ACCESS_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'PORTFOLIO_AUTOMATION']) process.env[k] = '';
await mongoose.connect('mongodb://127.0.0.1:27099/shoot_posting_e2e');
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


const MarketingCelebrity = await imp('models/MarketingCelebrity.js');
await check('approved edits wait in Shoot outputs with a draft caption (crew handles, the celebrity as collab — never the bride)', async () => {
  await Employee.updateOne({ _id: ravi.employeeId }, { $set: { instagram: 'ravi.shoots' } });
  const star = await MarketingCelebrity.create({ name: 'Star Actor', instagram: '@star.actor' });
  // a celebrity's signed agreement (Phase 4: without one, posting is blocked)
  await (await imp('models/TalentAgreement.js')).create({ talentId: star._id, status: 'signed', platforms: ['instagram'], approvalNeeded: false });
  const r = await pf('POST', '/shoots', boss, { title: 'Star bridal look', shootDate: addDays(today, -3), planned: { reels: 2 }, pillar: 'Trust', crew: [{ memberId: ravi.memberId, role: 'Photographer' }], celebrityIds: [String(star._id)] });
  assert.equal(r.status, 201, r.text);
  S.shoot = r.body.id;
  await MarketingShoot.updateOne({ _id: S.shoot }, { $set: { costLines: [{ category: 'studio', label: 'Studio', amount: 30000 }], costStatus: 'approved', approvedCost: 30000 } });
  const edits = await ShootEdit.find({ shootId: S.shoot }).sort({ n: 1 }).lean();
  for (const [i, e] of edits.entries()) {
    assert.equal((await pf('POST', `/edits/${e._id}/version`, asha, { url: LINK(`Reel ${i + 1}.mp4`) })).status, 201);
    assert.equal((await pf('PUT', `/edits/${e._id}/review`, cd, { action: 'approve', version: 1 })).status, 200);
  }
  const g = await pf('GET', '/outputs', preethi);
  assert.equal(g.status, 200, g.text);
  assert.deepEqual(g.body.counts, { ready: 2, posted: 0, skipped: 0, expired: 0 });
  const it = g.body.items.find((x) => x.title === 'Reel 1');
  assert.equal(it.shoot.title, 'Star bridal look');
  assert.equal(it.editorName, 'Asha');
  assert.match(it.caption, /^✨ Star bridal look ✨/);
  assert.match(it.caption, /With @star\.actor/);
  assert.match(it.caption, /Shot by @ravi\.shoots/);
  assert.equal(it.post, null);
  S.out1 = it.id;
  S.out2 = g.body.items.find((x) => x.title === 'Reel 2').id;
});

await check('an Instagram post of the shoot after the approval is offered as "maybe this one"', async () => {
  await ContentItem.create({ title: 'IG reel', platform: 'instagram', status: 'published', brand: 'main', scheduledDate: new Date(), publishedDate: new Date(), permalink: 'https://www.instagram.com/reel/FOUND123/', caption: 'Look by @star.actor', metrics: { views: 4200 } });
  const g = await pf('GET', '/outputs', preethi);
  const found = g.body.items.filter((x) => x.found);
  assert.equal(found.length, 1, 'one post, offered once');
  assert.equal(found[0].found.permalink, 'https://www.instagram.com/reel/FOUND123/');
  assert.equal(found[0].found.views, 4200);
});

await check('posted with its link: the Instagram post found is tied (not a second one); leadership cannot answer; a link twice is refused', async () => {
  const bad = await pf('PUT', `/outputs/${S.out1}/post`, preethi, { action: 'posted', link: 'https://example.com/x' });
  assert.equal(bad.status, 400);
  const r = await pf('PUT', `/outputs/${S.out1}/post`, preethi, { action: 'posted', link: 'instagram.com/reel/FOUND123/?igsh=abc' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.post.state, 'posted');
  assert.equal(r.body.post.permalink, 'https://www.instagram.com/reel/FOUND123/');
  assert.equal(r.body.post.views, 4200);
  const posts = await ContentItem.find({ permalink: /FOUND123/ }).lean();
  assert.equal(posts.length, 1);
  assert.equal(String(posts[0].assetId), S.out1);
  assert.equal(String(posts[0].shootId), S.shoot);
  const twice = await pf('PUT', `/outputs/${S.out2}/post`, preethi, { action: 'posted', link: 'https://www.instagram.com/reel/FOUND123/' });
  assert.equal(twice.status, 409);
  const ceo = await login('Chief', 'ceo');
  assert.equal((await pf('PUT', `/outputs/${S.out2}/post`, ceo, { action: 'skip' })).status, 403);
});

await check('a new link makes its Socials post (the sync fills its figures later); undo takes back only the post it made', async () => {
  const r = await pf('PUT', `/outputs/${S.out2}/post`, preethi, { action: 'posted', link: 'https://www.instagram.com/p/NEWPOST9/', day: addDays(today, -1) });
  assert.equal(r.status, 200, r.text);
  const made = await ContentItem.findOne({ permalink: 'https://www.instagram.com/p/NEWPOST9/' }).lean();
  assert.equal(made.status, 'published');
  assert.equal(made.contentType, 'reel');
  assert.equal(String(made.assetId), S.out2);
  assert.equal(r.body.post.postedDay, addDays(today, -1));
  // both outputs posted → the shoot completed by itself
  const done = await shootDoc(S.shoot);
  assert.equal(done.status, 'completed');
  assert.ok(done.autoLog.some((l) => l.text === 'Completed — every output is posted'));
  const u = await pf('PUT', `/outputs/${S.out2}/post`, preethi, { action: 'undo' });
  assert.equal(u.status, 200, u.text);
  assert.equal(u.body.post, null);
  const after = await ContentItem.findById(made._id).lean();
  assert.equal(after.status, 'cancelled');
  assert.equal(after.assetId, null);
  assert.equal((await ContentItem.findOne({ permalink: /FOUND123/ }).lean()).assetId?.toString(), S.out1, 'the other stays tied');
});

await check('an undone post never reopens a completed shoot (a manager does that by hand); "Not posting" with a note', async () => {
  assert.equal((await shootDoc(S.shoot)).status, 'completed');
  const r = await pf('PUT', `/outputs/${S.out2}/post`, preethi, { action: 'skip', note: 'Same look as Reel 1' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.post.state, 'skipped');
  assert.equal((await shootDoc(S.shoot)).status, 'completed');
  const g = await pf('GET', '/outputs?state=skipped', preethi);
  assert.equal(g.body.items[0].post.note, 'Same look as Reel 1');
  assert.deepEqual(g.body.counts, { ready: 0, posted: 1, skipped: 1, expired: 0 });
});

await check('Shoot Reports: the posts\' views, cost per output and per 1,000 views; each editor\'s record', async () => {
  await ContentItem.updateOne({ permalink: /FOUND123/ }, { $set: { metrics: { views: 6000, reach: 5000, saves: 120 } } });
  const r = await pf('GET', `/reports?from=${addDays(today, -10)}&to=${today}`, boss);
  assert.equal(r.status, 200, r.text);
  const row = r.body.rows.find((x) => x.id === S.shoot);
  assert.equal(row.results.posts, 1);
  assert.equal(row.results.views, 6000);
  assert.equal(row.results.saves, 120);
  assert.equal(row.results.cost, 30000);
  assert.equal(row.results.costPerOutput, 15000);
  assert.equal(row.results.costPer1kViews, 5000);
  assert.equal(r.body.results.views, 6000);
  const asha1 = r.body.editors.find((e) => e.name === 'Asha');
  assert.equal(asha1.approved, 2);
  assert.equal(asha1.firstTimePct, 100);
  assert.equal(asha1.avgVersions, 1);
});

await check('the Weekly Shoot Report is one of the scheduled reports', async () => {
  const { DEFAULT_SCHEDULES } = await import(new URL('utils/marketingReportSchedule.js', root));
  const s = DEFAULT_SCHEDULES.find((x) => x.key === 'shoots.weekly');
  assert.equal(s.module, 'shoots');
  assert.equal(s.enabled, true);
});

_resetPortfolioSettings();
server.close();
await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
