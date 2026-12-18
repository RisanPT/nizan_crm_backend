// E2E — the Marketing flow audit's Batch A fixes (2026-12-17, MARKETING_FLOW_AUDIT_2026-12-17.md, kept outside git), on the LOCAL
// throwaway MongoDB only (127.0.0.1:27099); Dropbox / Cloudinary / mail keys emptied and checked before anything runs.
//   • a shoot output published from the Socials calendar is checked like Ready to post (TL-2 / CP-9) and marked posted; taken back → to
//     post again
//   • an edit's approved output can't be changed or deleted from the Gallery (CP-3); one approved in the Gallery gets rights (TL-13)
//   • Undo on Ready to post gives a found post back its own shoot (CP-8)
//   • raw footage pasted as an asset counts as "raw arrived" (CP-10)
//   • an agreement for another shoot can't be pinned (TL-6); keys never re-used, a removed person's link stops (TL-4)
//   • the planner sees a release's state and link only (TL-10); opening the Talent tab writes nothing (TL-19); the watch link renews (TL-9)
//   • a team member is matched by login or HR record, a name never grants manager (TM-1); the EOD setup is Marketing's (TM-2)
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
process.env.MARKETING_TEAM_FROM_HR = 'off';
process.env.PUBLIC_API_URL = '';
const SECRET_KEYS = ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'DROPBOX_ACCESS_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'PORTFOLIO_AUTOMATION', 'META_ACCESS_TOKEN', 'META_IG_ACCOUNTS'];
for (const k of SECRET_KEYS) process.env[k] = '';
for (const k of ['DROPBOX_API_URL', 'DROPBOX_CONTENT_URL', 'DROPBOX_TOKEN_URL']) process.env[k] = 'http://127.0.0.1:9';
const assertNoSecrets = (where) => {
  for (const k of SECRET_KEYS) assert.equal(process.env[k], '', `SAFETY (${where}): ${k} was loaded from somewhere — stopping before any call`);
  for (const k of ['DROPBOX_API_URL', 'DROPBOX_CONTENT_URL', 'DROPBOX_TOKEN_URL']) assert.equal(process.env[k], 'http://127.0.0.1:9', `SAFETY (${where}): ${k} changed`);
};
await mongoose.connect('mongodb://127.0.0.1:27099/portfolio_audit_e2e');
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
const MarketingCelebrity = await imp('models/MarketingCelebrity.js');
const TalentRelease = await imp('models/TalentRelease.js');
const TalentAgreement = await imp('models/TalentAgreement.js');
const ContentItem = await imp('models/ContentItem.js');
const ShootEdit = await imp('models/ShootEdit.js');
const { MarketingTeamMember, MarketingRole, MarketingMemberRole } = await import(new URL('models/MarketingEod.js', root));
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
const { istDay, addDays } = await import(new URL('utils/marketingTeamStats.js', root));
const { syncShootProgress } = await import(new URL('services/shootProgress.js', root));
const { isOwnMember, findOwnMember, attachMarketingAccess } = await import(new URL('controllers/marketingEodController.js', root));
await import(new URL('utils/asyncErrors.js', root));
assertNoSecrets('models and services');
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/marketing/portfolio', await imp('routes/marketingPortfolioRoutes.js'));
app.use('/api/marketing/socials', await imp('routes/marketingSocialsRoutes.js'));
app.use('/api/marketing/eod', await imp('routes/marketingEodRoutes.js'));
app.use('/api/content', await imp('routes/contentRoutes.js'));
app.use('/api/talent', await imp('routes/talentPublicRoutes.js'));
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
const pf = (m, p, w, b) => call(m, `/marketing/portfolio${p}`, w, b);

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try { await fn(); pass += 1; console.log(`  ✔ ${name}`); } catch (e) { failures.push(name); console.log(`  ✖ ${name}\n      ${String(e.stack ?? e.message).split('\n').slice(0, 14).join('\n      ')}`); }
};

const { default: Role } = await import(new URL('models/Role.js', root));
await Role.updateOne({ key: 'marketing_staff' }, { $setOnInsert: { key: 'marketing_staff', label: 'Marketing staff', permissions: ['marketing'] } }, { upsert: true });
const roleIds = {};
for (const name of ['Video Editor', 'Content Creator', 'Creative Director', 'Marketing Manager']) roleIds[name] = (await MarketingRole.create({ name })).id;
let n = 0;
const login = async (key, role, { team = null, extra = {} } = {}) => {
  n += 1;
  const emp = await Employee.create({ name: key, department: 'Marketing' });
  const user = await User.create({ name: key, email: `${key.toLowerCase().replace(/\s+/g, '')}${n}@e2e.test`, password: 'secret123', role, employeeId: emp._id, ...extra });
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
const outsider = await login('Outsider', 'crm');

const today = istDay(new Date());
const S = {};
const LINK = (name) => `https://www.dropbox.com/scl/fi/abc123/${encodeURIComponent(name)}?rlkey=k1&dl=0`;
const approveAll = async (shootId) => {
  const edits = await ShootEdit.find({ shootId, status: { $ne: 'cancelled' } }).sort({ output: 1, n: 1 }).lean();
  for (const e of edits) {
    assert.equal((await pf('POST', `/edits/${e._id}/version`, asha, { url: LINK(`${e.title}.mp4`) })).status, 201);
    const r = await pf('PUT', `/edits/${e._id}/review`, cd, { action: 'approve', version: (e.versions ?? []).length + 1 });
    assert.equal(r.status, 200, r.text);
  }
  return ShootEdit.find({ shootId, status: 'approved' }).lean();
};

await check('setup: a model shoot (her release not signed) with one approved reel', async () => {
  S.riya = String((await MarketingCelebrity.create({ name: 'Riya Model', kind: 'model', instagram: '@riya.model' }))._id);
  const r = await pf('POST', '/shoots', preethi, { title: 'Saree editorial', shootDate: addDays(today, -1), planned: { reels: 1 } });
  assert.equal(r.status, 201, r.text);
  S.model = r.body.id;
  const t = await pf('PUT', `/shoots/${S.model}/talent`, boss, { talent: [{ kind: 'model', talentId: S.riya, role: 'Lead model' }] });
  assert.equal(t.status, 200, t.text);
  const [e] = await approveAll(S.model);
  S.modelAsset = String(e.assetId);
  const a = await MarketingAsset.findById(S.modelAsset).lean();
  assert.deepEqual(a.rights.missing, ['Riya Model']);
});

await check('Socials calendar: a shoot output is checked before it is published (TL-2); a manager may post it anyway with a reason', async () => {
  const body = { title: 'Saree reel', platform: 'instagram', status: 'published', scheduledDate: today, assetId: S.modelAsset };
  const staff = await call('POST', '/content', preethi, body);
  assert.equal(staff.status, 409, staff.text);
  assert.match(staff.body.message, /No signed release/);
  const staffOverride = await call('POST', '/content', preethi, { ...body, override: true, overrideReason: 'She agreed on the phone today' });
  assert.equal(staffOverride.status, 403);
  // a draft is fine: only publishing is checked
  const draft = await call('POST', '/content', preethi, { ...body, status: 'planned' });
  assert.equal(draft.status, 201, draft.text);
  assert.equal((await call('PUT', `/content/${draft.body._id ?? draft.body.id}`, preethi, { status: 'published' })).status, 409);
  const ok = await call('POST', '/content', boss, { ...body, override: true, overrideReason: 'She agreed on the phone today' });
  assert.equal(ok.status, 201, ok.text);
  S.post = ok.body._id ?? ok.body.id;
  const a = await MarketingAsset.findById(S.modelAsset).lean();
  assert.equal(a.post.state, 'posted', 'the output is marked posted too');
  assert.equal(a.post.via, 'socials');
  assert.match(a.post.note, /Posted anyway: She agreed/);
  // taken back to scheduled → to post again
  assert.equal((await call('PUT', `/content/${S.post}`, boss, { status: 'scheduled' })).status, 200);
  assert.equal((await MarketingAsset.findById(S.modelAsset).lean()).post?.state, undefined);
  assert.equal((await call('DELETE', `/content/${S.post}`, boss)).status, 200);
  assert.equal((await call('DELETE', `/content/${draft.body._id ?? draft.body.id}`, boss)).status, 200);
});

await check('Gallery: an edit\'s approved output is kept by its edit (CP-3); one approved in the Gallery gets the shoot\'s rights (TL-13)', async () => {
  const stage = await call('PUT', `/marketing/socials/assets/${S.modelAsset}`, boss, { stage: 'raw' });
  assert.equal(stage.status, 409, stage.text);
  assert.match(stage.body.message, /reopen the edit/);
  assert.equal((await call('PUT', `/marketing/socials/assets/${S.modelAsset}`, boss, { url: LINK('other.mp4') })).status, 409);
  assert.equal((await call('DELETE', `/marketing/socials/assets/${S.modelAsset}`, boss)).status, 409);
  // its title may still change
  assert.equal((await call('PUT', `/marketing/socials/assets/${S.modelAsset}`, boss, { title: 'Saree reel — final' })).status, 200);
  const g = await call('POST', '/marketing/socials/assets', boss, { title: 'Still from the set', kind: 'still', media: 'image', url: 'https://example.com/still.jpg', shootId: S.model, stage: 'approved', isFinal: true });
  assert.equal(g.status, 201, g.text);
  const a = await MarketingAsset.findById(g.body.id).lean();
  assert.deepEqual(a.rights?.missing, ['Riya Model'], 'rights like an approved edit');
});

await check('Ready to post: Undo gives a found post back the shoot it was on (CP-8)', async () => {
  const other = await pf('POST', '/shoots', boss, { title: 'Brand promo', shootDate: addDays(today, -3), planned: { reels: 1 } });
  const plain = await pf('POST', '/shoots', boss, { title: 'Studio reel', shootDate: addDays(today, -2), planned: { reels: 1 } });
  const [e] = await approveAll(plain.body.id);
  const found = await ContentItem.create({ title: 'From Instagram', platform: 'instagram', status: 'published', scheduledDate: new Date(), publishedDate: new Date(), permalink: 'https://www.instagram.com/reel/AUDIT123/', shootId: other.body.id });
  const posted = await pf('PUT', `/outputs/${e.assetId}/post`, boss, { action: 'posted', link: 'https://www.instagram.com/reel/AUDIT123/' });
  assert.equal(posted.status, 200, posted.text);
  assert.equal(String((await ContentItem.findById(found._id).lean()).shootId), plain.body.id);
  const undo = await pf('PUT', `/outputs/${e.assetId}/post`, boss, { action: 'undo' });
  assert.equal(undo.status, 200, undo.text);
  const back = await ContentItem.findById(found._id).lean();
  assert.equal(String(back.shootId), other.body.id, 'its own shoot again — not counted for the output\'s shoot');
  assert.equal(back.assetId, null);
});

await check('raw footage pasted as an asset (Dropbox off) counts as raw arrived — from the shoot day on (CP-10)', async () => {
  const s = await pf('POST', '/shoots', boss, { title: 'Raw today', shootDate: today, planned: { reels: 1 } });
  const raw = await call('POST', '/marketing/socials/assets', preethi, { title: 'Card A', kind: 'other', media: 'video', url: LINK('A001.mov'), shootId: s.body.id, stage: 'raw' });
  assert.equal(raw.status, 201, raw.text);
  await syncShootProgress(s.body.id);
  const d = await MarketingShoot.findById(s.body.id).lean();
  assert.ok(d.autoDone?.production, 'production done from the pasted raw footage');
});

await check('agreements: one for another shoot can\'t be pinned (TL-6); one term changed keeps the others (TL-8)', async () => {
  const star = await MarketingCelebrity.create({ name: 'Star Actor', kind: 'celebrity' });
  const a = await pf('POST', `/talent/${star._id}/agreements`, boss, { title: 'Promo', shootIds: [S.model], platforms: ['instagram', 'youtube'], until: addDays(today, 90), mayTag: false, status: 'signed' });
  assert.equal(a.status, 201, a.text);
  const b = await pf('POST', '/shoots', boss, { title: 'Another shoot', shootDate: addDays(today, 5), planned: { reels: 1 } });
  const pin = await pf('PUT', `/shoots/${b.body.id}/talent`, boss, { talent: [{ kind: 'celebrity', talentId: String(star._id), agreementId: a.body.id }] });
  assert.equal(pin.status, 409, pin.text);
  assert.match(pin.body.message, /other shoots/);
  const up = await call('PUT', `/marketing/portfolio/agreements/${a.body.id}`, boss, { approvalNeeded: false });
  assert.equal(up.status, 200, up.text);
  assert.deepEqual([up.body.until, up.body.mayTag, up.body.platforms], [addDays(today, 90), false, ['instagram', 'youtube']]);
});

await check('talent keys: never re-used; a removed person\'s link stops; the planner sees state and link only (TL-4 / TL-10)', async () => {
  const s = await pf('POST', '/shoots', preethi, { title: 'Model test', shootDate: addDays(today, 3), planned: { stills: 1 } });
  S.keys = s.body.id;
  await pf('PUT', `/shoots/${S.keys}/talent`, boss, { talent: [{ kind: 'model', talentId: S.riya }] });
  const rel = await pf('POST', `/shoots/${S.keys}/talent/t1/release`, preethi, {});
  assert.equal(rel.status, 200, rel.text);
  const mine = await pf('GET', `/shoots/${S.keys}/talent`, preethi);
  const r = mine.body.items[0].release;
  assert.equal(r.status, 'pending');
  assert.match(r.url, /\/api\/talent\/release\//);
  assert.equal(r.signedName, undefined, 'no signature details for the planner');
  assert.equal(r.guardianName, undefined);
  assert.ok(Array.isArray((await pf('GET', `/shoots/${S.keys}/talent`, boss)).body.items[0].release.platforms), 'the full view for a manager');
  // Riya off, someone new on: a new key, and Riya's unsigned link stops working
  const swap = await pf('PUT', `/shoots/${S.keys}/talent`, boss, { talent: [{ kind: 'model', name: 'Anu' }] });
  assert.equal(swap.status, 200, swap.text);
  assert.equal(swap.body.items[0].key, 't2');
  assert.equal(swap.body.items[0].release, null);
  assert.equal((await TalentRelease.findOne({ shootId: S.keys, talentKey: 't1' }).lean()).status, 'revoked');
  assert.equal((await MarketingShoot.findById(S.keys).lean()).talentSeq, 2);
});

await check('opening the Talent tab writes nothing (TL-19); the watch link is renewed when sent again (TL-9)', async () => {
  const at = new Date(`${addDays(today, 4)}T05:00:00Z`);
  const b = await Booking.create({ customerName: 'Lekha', service: 'Bridal Makeup', bookingNumber: 'BK-7701', status: 'confirmed', selectedDates: [addDays(today, 4)], bookingDate: at, serviceStart: at, serviceEnd: at, totalPrice: 30000 });
  const old = await MarketingShoot.create({ title: 'Old bridal', shootDate: addDays(today, 4), bookingId: b._id, milestones: [] });
  const g = await pf('GET', `/shoots/${old.id}/talent`, preethi);
  assert.equal(g.status, 200, g.text);
  assert.deepEqual(g.body.items.map((x) => x.kind), ['bride']);
  assert.equal(((await MarketingShoot.findById(old.id).lean()).talent ?? []).length, 0, 'read only');
  await MarketingAsset.updateOne({ _id: S.modelAsset }, { $set: { talentApproval: { state: 'waiting', token: 'f'.repeat(48), expiresAt: new Date(Date.now() - 864e5), names: ['Riya Model'] } } });
  const w = await pf('POST', `/outputs/${S.modelAsset}/watch-link`, boss);
  assert.equal(w.status, 200, w.text);
  assert.ok(new Date(w.body.expiresAt) > new Date(), 'open again');
  assert.ok(new Date((await MarketingAsset.findById(S.modelAsset).lean()).talentApproval.expiresAt) > new Date());
});

await check('team identity: by login or HR record; a typed name never makes anyone a Marketing Manager (TM-1)', async () => {
  // a member from HR (another employee) with the same name as a login is not that login
  const otherEmp = await Employee.create({ name: 'Same Name', department: 'Marketing' });
  const myEmp = await Employee.create({ name: 'Same Name', department: 'Sales' });
  await MarketingTeamMember.create({ name: 'Same Name', shortName: 'SN', employeeId: otherEmp._id });
  const sameUser = await User.create({ name: 'Same Name', email: 'same@e2e.test', password: 'secret123', role: 'crm', employeeId: myEmp._id });
  assert.equal(await findOwnMember(sameUser), null);
  assert.equal(isOwnMember(sameUser, { name: 'Same Name', employeeId: otherEmp._id }), false);
  // a hand-made member (no login, no HR record) with the Marketing Manager role, found by name: no manager powers from it
  const solo = await MarketingTeamMember.create({ name: 'Solo Person', shortName: 'SP' });
  await MarketingMemberRole.create({ memberId: solo._id, roleId: roleIds['Marketing Manager'], fromMonth: '2026-01' });
  const soloUser = (await User.create({ name: 'Solo Person', email: 'solo@e2e.test', password: 'secret123', role: 'marketing_staff' })).toObject();
  const found = await findOwnMember(soloUser);
  assert.equal(String(found?._id), String(solo._id));
  const req = { user: { ...soloUser } };
  await attachMarketingAccess(req, {}, () => {});
  assert.equal(req.user.isMarketingManager, false);
  // two hand-made members with that name: neither is picked
  await MarketingTeamMember.create({ name: 'Solo Person', shortName: 'SP2' });
  assert.equal(await findOwnMember(soloUser), null);
});

await check('the EOD setup (every member, their roles) is Marketing\'s, not any login\'s (TM-2)', async () => {
  assert.equal((await call('GET', '/marketing/eod/setup', outsider)).status, 403);
  const s = await call('GET', '/marketing/eod/setup', preethi);
  assert.equal(s.status, 200, s.text);
  assert.ok(Array.isArray(s.body.members));
  assert.equal((await call('GET', '/marketing/eod/setup', boss)).status, 200);
});

assertNoSecrets('the end');
console.log(`\n${pass} passed, ${failures.length} failed`);
await mongoose.connection.dropDatabase();
server.close();
await mongoose.disconnect();
process.exit(failures.length ? 1 : 0);
