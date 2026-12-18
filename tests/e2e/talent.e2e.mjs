// End-to-end check of TALENT — everyone in front of the camera (Portfolio automation Phases 4–5, 2026-12-17) against a THROWAWAY local
// MongoDB (needs a mongod on 127.0.0.1:27099; refuses anything else, drops its database first):
//
//   node tests/e2e/talent.e2e.mjs
//
// a bride from her booking (warned, never blocked) → models / celebrities as talent lines, fees as cost lines, privacy → a model's
// release signed on its page (a minor with a guardian) → posting blocked without a release, a manager's override → rights = the
// narrowest of the people in it, "see it first" → expiry → the bride's finals page → ratings → the Talent page → the daily part.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
process.env.MARKETING_TEAM_FROM_HR = 'off';
process.env.PUBLIC_API_URL = '';
const SECRET_KEYS = ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'DROPBOX_ACCESS_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'PORTFOLIO_AUTOMATION'];
for (const k of SECRET_KEYS) process.env[k] = '';
// belt and braces: even a Dropbox key that slipped in would reach only a closed local port, never the company's Dropbox
for (const k of ['DROPBOX_API_URL', 'DROPBOX_CONTENT_URL', 'DROPBOX_TOKEN_URL']) process.env[k] = 'http://127.0.0.1:9';
const assertNoSecrets = (where) => {
  for (const k of SECRET_KEYS) assert.equal(process.env[k], '', `SAFETY (${where}): ${k} was loaded from somewhere — stopping before any call`);
  for (const k of ['DROPBOX_API_URL', 'DROPBOX_CONTENT_URL', 'DROPBOX_TOKEN_URL']) assert.equal(process.env[k], 'http://127.0.0.1:9', `SAFETY (${where}): ${k} changed`);
};
await mongoose.connect('mongodb://127.0.0.1:27099/talent_e2e');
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
const MarketingCelebrity = await imp('models/MarketingCelebrity.js');
const MarketingVendor = await imp('models/MarketingVendor.js');
const TalentRelease = await imp('models/TalentRelease.js');
const ContentItem = await imp('models/ContentItem.js');
const ShootEdit = await imp('models/ShootEdit.js');
const { MarketingTeamMember, MarketingRole, MarketingMemberRole } = await import(new URL('models/MarketingEod.js', root));
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
const { istDay, addDays } = await import(new URL('utils/marketingTeamStats.js', root));
const { runTalentDaily, expireRights } = await import(new URL('services/talent.js', root));
const { _resetPortfolioSettings } = await import(new URL('services/portfolioSettings.js', root));
await import(new URL('utils/asyncErrors.js', root));
assertNoSecrets('models and services');
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/marketing/portfolio', await imp('routes/marketingPortfolioRoutes.js'));
app.use('/api/talent', await imp('routes/talentPublicRoutes.js'));
app.use(errorHandler);
assertNoSecrets('routes');
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const host = `http://127.0.0.1:${server.address().port}`;
const origin = `${host}/api`;
const call = async (method, path, who, body) => {
  const res = await fetch(path.startsWith('http') ? path : `${origin}${path}`, { method, headers: { 'content-type': 'application/json', ...(who ? { authorization: `Bearer ${who.token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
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
for (const name of ['Video Editor', 'Content Creator', 'Creative Director']) roleIds[name] = (await MarketingRole.create({ name })).id;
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

const today = istDay(new Date());
const S = {};
const shootDoc = (id) => MarketingShoot.findById(id).lean();
const LINK = (name) => `https://www.dropbox.com/scl/fi/abc123/${encodeURIComponent(name)}?rlkey=k1&dl=0`;
const approveAll = async (shootId) => {
  const edits = await ShootEdit.find({ shootId, status: { $ne: 'cancelled' } }).sort({ output: 1, n: 1 }).lean();
  for (const e of edits) {
    assert.equal((await pf('POST', `/edits/${e._id}/version`, asha, { url: LINK(`${e.title}.mp4`) })).status, 201);
    const r = await pf('PUT', `/edits/${e._id}/review`, cd, { action: 'approve', version: (e.versions ?? []).length + 1 });
    assert.equal(r.status, 200, r.text);
  }
  return ShootEdit.find({ shootId }).lean();
};
const outputOf = async (assetId, who = preethi) => {
  for (const state of ['ready', 'expired', 'posted', 'skipped']) {
    const g = await pf('GET', `/outputs?state=${state}`, who);
    const it = g.body.items?.find((x) => x.id === String(assetId));
    if (it) return { ...it, listedAs: state, counts: g.body.counts };
  }
  return null;
};

await check('a bridal shoot adds its bride from the booking (warned, never typed); celebrities picked the old way become lines', async () => {
  const at = new Date(`${addDays(today, -2)}T05:00:00Z`);
  const b = await Booking.create({ customerName: 'Meera', service: 'Bridal Makeup', bookingNumber: 'BK-9001', status: 'confirmed', selectedDates: [addDays(today, -2)], bookingDate: at, serviceStart: at, serviceEnd: at, totalPrice: 40000 });
  S.booking = String(b._id);
  const star = await MarketingCelebrity.create({ name: 'Star Actor', kind: 'celebrity', instagram: '@star.actor', managerPhone: '+91 98470 00000', feeMin: 100000 });
  S.star = String(star._id);
  const r = await pf('POST', '/shoots', boss, { title: 'Meera bridal story', shootDate: addDays(today, -2), bookingId: S.booking, planned: { reels: 1 }, celebrityIds: [S.star] });
  assert.equal(r.status, 201, r.text);
  S.bridal = r.body.id;
  const t = await pf('GET', `/shoots/${S.bridal}/talent`, preethi);
  assert.equal(t.status, 200, t.text);
  assert.deepEqual(t.body.items.map((l) => [l.kind, l.name]), [['bride', 'Meera'], ['celebrity', 'Star Actor']]);
  assert.equal(t.body.items[0].consent.state, 'warn');
  assert.match(t.body.items[0].consent.label, /Not asked/);
  assert.equal(t.body.items[1].consent.state, 'missing');
  assert.equal(t.body.items[1].consent.needs, 'agreement');
  assert.equal(t.body.canSeePrivate, false);
  assert.deepEqual((await shootDoc(S.bridal)).celebrityIds.map(String), [S.star]);
});

await check('Talent list: kinds, and fees / phone numbers only for managers, the CD, Finance and admins', async () => {
  await MarketingCelebrity.create({ name: 'Riya Model', kind: 'model', instagram: '@riya.model', isMinor: true, guardianName: 'Latha', managerPhone: '+91 90000 11111', rateCard: '₹8k a day' });
  await MarketingCelebrity.create({ name: 'Insta Ira', kind: 'influencer', instagram: '@ira' });
  const staff = await pf('GET', '/celebrities', preethi);
  assert.equal(staff.status, 200, staff.text);
  assert.deepEqual(staff.body.kinds, { all: 3, model: 1, celebrity: 1, influencer: 1, other: 0 });
  const starRow = staff.body.items.find((x) => x.name === 'Star Actor');
  assert.equal(starRow.managerPhone, '');
  assert.equal(starRow.feeMin, null);
  assert.equal(staff.body.items.find((x) => x.name === 'Riya Model').rateCard, '');
  const models = await pf('GET', '/celebrities?kind=model', boss);
  assert.deepEqual(models.body.items.map((x) => x.name), ['Riya Model']);
  assert.equal(models.body.items[0].managerPhone, '+91 90000 11111');
  assert.equal(models.body.items[0].isMinor, true);
  const fin = await login('Farah', 'finance_head');
  assert.equal((await pf('GET', '/celebrities', boss)).body.canSeePrivate, true);
  S.riya = models.body.items[0].id;
  S.ira = staff.body.items.find((x) => x.name === 'Insta Ira').id;
  // a staff member cannot set a fee on the list — refused with a message, never quietly dropped (audit TL-14)
  const refusedFee = await pf('PUT', `/celebrities/${S.riya}`, preethi, { feeMin: 1, birthday: '1999-12-25', kind: 'model' });
  assert.equal(refusedFee.status, 403, refusedFee.text);
  assert.match(refusedFee.body.message, /changed by a Marketing Manager/);
  // the blanks they were shown, sent back blank, are left alone
  const u = await pf('PUT', `/celebrities/${S.riya}`, preethi, { feeMin: null, managerPhone: '', birthday: '1999-12-25', kind: 'model' });
  assert.equal(u.status, 200, u.text);
  const raw = await MarketingCelebrity.findById(S.riya).lean();
  assert.equal(raw.feeMin ?? null, null);
  assert.equal(raw.managerPhone, '+91 90000 11111');
  assert.equal(raw.birthday, '12-25');
  // "a minor" is taken off only by a manager (audit TL-23)
  assert.equal((await pf('PUT', `/celebrities/${S.riya}`, preethi, { isMinor: false })).status, 403);
  assert.equal((await MarketingCelebrity.findById(S.riya).lean()).isMinor, true);
  void fin;
});

await check('a model shoot: talent lines with fees → cost lines; staff fees ignored; "Do not contact" refused; a clash is shown', async () => {
  const r = await pf('POST', '/shoots', boss, { title: 'Saree editorial', shootDate: addDays(today, -1), planned: { reels: 1 } });
  assert.equal(r.status, 201, r.text);
  S.model = r.body.id;
  const put = await pf('PUT', `/shoots/${S.model}/talent`, boss, { talent: [{ kind: 'model', talentId: S.riya, role: 'Lead model', fee: 8000 }, { kind: 'other', name: 'Groom (friend)' }] });
  assert.equal(put.status, 200, put.text);
  assert.equal(put.body.items[0].fee, 8000);
  assert.equal(put.body.items[0].isMinor, true);
  let s = await shootDoc(S.model);
  assert.deepEqual(s.costLines.map((c) => [c.category, c.label, c.amount, c.talentKey]), [['talent', 'Talent: Riya Model', 8000, 't1']]);
  assert.deepEqual(s.celebrityIds.map(String), [S.riya]);
  // staff: sees no fee — not on the line, not on the cost lines (audit TL-1) — and a fee they type is refused (TL-14)
  const view = await pf('GET', `/shoots/${S.model}/talent`, preethi);
  assert.equal(view.body.items[0].fee, null);
  const staffShoot = await pf('GET', `/shoots/${S.model}`, preethi);
  assert.equal(staffShoot.body.cost.lines.find((l) => l.talentKey === 't1').amount, null);
  assert.equal(staffShoot.body.cost.talentHidden, true);
  assert.equal((await pf('GET', `/shoots/${S.model}`, boss)).body.cost.lines.find((l) => l.talentKey === 't1').amount, 8000);
  const typed = await pf('PUT', `/shoots/${S.model}/talent`, preethi, { talent: [{ key: 't1', kind: 'model', talentId: S.riya, fee: 1 }, { key: 't2', kind: 'other', name: 'Groom (friend)' }] });
  assert.equal(typed.status, 400, typed.text);
  const keep = await pf('PUT', `/shoots/${S.model}/talent`, preethi, { talent: [{ key: 't1', kind: 'model', talentId: S.riya, fee: null }, { key: 't2', kind: 'other', name: 'Groom (friend)' }] });
  assert.equal(keep.status, 200, keep.text);
  s = await shootDoc(S.model);
  assert.equal(s.talent[0].fee, 8000);
  // the cost screen keeps the talent fee's line
  const cost = await pf('PUT', `/shoots/${S.model}/cost`, boss, { costLines: [{ category: 'studio', label: 'Studio', amount: 5000 }, { category: 'talent', label: 'Talent: Riya Model', amount: 8000, talentKey: 't1' }] });
  assert.equal(cost.status, 200, cost.text);
  s = await shootDoc(S.model);
  assert.deepEqual(s.costLines.map((c) => c.amount), [5000, 8000]);
  // the app's cost screen sends the talent line back without its key — a member with the blank amount they were shown: left alone
  const back = await pf('PUT', `/shoots/${S.model}/cost`, preethi, { costLines: [{ category: 'studio', label: 'Studio', amount: 5000 }, { category: 'talent', label: 'Talent: Riya Model', amount: '' }] });
  assert.equal(back.status, 200, back.text);
  assert.equal(back.body.cost.lines.find((l) => l.talentKey === 't1').amount, null, 'hidden from the member');
  s = await shootDoc(S.model);
  assert.deepEqual(s.costLines.map((c) => [c.label, c.amount]), [['Studio', 5000], ['Talent: Riya Model', 8000]]);
  // do not contact
  const dnc = await MarketingCelebrity.create({ name: 'Never Again', kind: 'model', status: 'do_not_contact' });
  const refused = await pf('PUT', `/shoots/${S.model}/talent`, boss, { talent: [{ key: 't1', kind: 'model', talentId: S.riya }, { kind: 'model', talentId: String(dnc._id) }] });
  assert.equal(refused.status, 409);
  assert.match(refused.body.message, /Do not contact/);
  // the same model on another shoot that day
  const other = await pf('POST', '/shoots', boss, { title: 'Jewellery promo', shootDate: addDays(today, -1) });
  await pf('PUT', `/shoots/${other.body.id}/talent`, boss, { talent: [{ kind: 'model', talentId: S.riya }] });
  const c = await pf('GET', `/shoots/${S.model}/talent`, boss);
  assert.deepEqual(c.body.clashes, [{ name: 'Riya Model', day: addDays(today, -1), shoots: ['Jewellery promo'] }]);
});

await check('the release: only the planner / managers send it; signed on its page — a minor needs a guardian; no ID numbers', async () => {
  const no = await pf('POST', `/shoots/${S.model}/talent/t1/release`, preethi, {});
  assert.equal(no.status, 403);
  const bride = await pf('POST', `/shoots/${S.bridal}/talent/t1/release`, boss, {});
  assert.equal(bride.status, 409, 'a bride never gets a release');
  const r = await pf('POST', `/shoots/${S.model}/talent/t1/release`, boss, { platforms: ['instagram', 'website'], until: addDays(today, 200), mayTag: true });
  assert.equal(r.status, 200, r.text);
  assert.match(r.body.url, /\/api\/talent\/release\/[a-f0-9]{48}$/);
  assert.match(r.body.whatsappText, /^Hi Riya Model! .*Saree editorial.*release here: http/);
  S.releaseUrl = r.body.url;
  const again = await pf('POST', `/shoots/${S.model}/talent/t1/release`, boss, {});
  assert.equal(again.body.url, S.releaseUrl, 'the same pending link again');
  const pageRes = await call('GET', S.releaseUrl);
  assert.equal(pageRes.status, 200);
  assert.match(pageRes.text, /Photo &amp; video release/);
  assert.match(pageRes.text, /Instagram, the Team N website/);
  assert.match(pageRes.text, /parent or guardian/);
  assert.doesNotMatch(pageRes.text, /₹|8000|90000 11111|Aadhaar|\bPAN\b|passport/i, 'no fee, no phone, no ID numbers');
  const noGuardian = await call('POST', S.releaseUrl, null, { signedName: 'Riya Model', agree: true });
  assert.equal(noGuardian.status, 400);
  assert.match(noGuardian.body.message, /guardian/);
  const notMe = await call('POST', S.releaseUrl, null, { signedName: 'Some One', agree: true, guardianName: 'Latha', guardianSignedName: 'Latha' });
  assert.equal(notMe.status, 400);
  const ok = await call('POST', S.releaseUrl, null, { signedName: 'Riya Model', agree: true, guardianName: 'Latha Nair', guardianSignedName: 'Latha Nair' });
  assert.equal(ok.status, 200, ok.text);
  assert.match((await call('GET', S.releaseUrl)).text, /Thank you — signed/);
  const t = await pf('GET', `/shoots/${S.model}/talent`, boss);
  assert.equal(t.body.items[0].consent.state, 'ok');
  assert.equal(t.body.items[0].release.status, 'signed');
  assert.equal(t.body.items[0].release.guardianName, 'Latha Nair');
  assert.equal((await pf('GET', `/shoots/${S.model}/talent`, preethi)).body.items[0].release.signedName, undefined, 'staff see only the state');
});

await check('posting is blocked for someone with no release; staff cannot override; a manager posts anyway with a reason', async () => {
  // the "other" line (the groom) has no release → blocked
  const edits = await approveAll(S.model);
  S.modelAsset = String(edits[0].assetId);
  const o = await outputOf(S.modelAsset);
  assert.equal(o.listedAs, 'ready');
  assert.equal(o.check.block, true);
  assert.match(o.check.reasons[0], /Groom \(friend\)/);
  assert.deepEqual(o.rights.platforms, ['instagram', 'website']);
  const blocked = await pf('PUT', `/outputs/${S.modelAsset}/post`, preethi, { action: 'posted', link: 'https://www.instagram.com/reel/MODEL1/' });
  assert.equal(blocked.status, 409);
  assert.deepEqual(blocked.body.reasons, ['No signed release / agreement: Groom (friend).']);
  const staffOverride = await pf('PUT', `/outputs/${S.modelAsset}/post`, preethi, { action: 'posted', link: 'https://www.instagram.com/reel/MODEL1/', override: true, overrideReason: 'He agreed on the phone' });
  assert.equal(staffOverride.status, 403);
  const shortReason = await pf('PUT', `/outputs/${S.modelAsset}/post`, boss, { action: 'posted', link: 'https://www.instagram.com/reel/MODEL1/', override: true, overrideReason: 'ok' });
  assert.equal(shortReason.status, 400);
  const r = await pf('PUT', `/outputs/${S.modelAsset}/post`, boss, { action: 'posted', link: 'https://www.instagram.com/reel/MODEL1/', override: true, overrideReason: 'He agreed on the phone, signing tomorrow' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.post.note, 'Posted anyway: He agreed on the phone, signing tomorrow');
  // the model's release allows tagging → her handle is in the caption; tagging follows the release
  assert.match(r.body.caption, /@riya\.model/);
});

await check('rights = the narrowest of everyone in it; the celebrity asked to see it first → watch link → changes go back to the editor', async () => {
  const ag = await pf('POST', `/talent/${S.star}/agreements`, boss, { title: 'Bridal collab', fee: 150000, platforms: ['instagram', 'youtube'], until: addDays(today, 90), approvalNeeded: true, deliverables: [{ label: 'Collab reel', count: 1 }] });
  assert.equal(ag.status, 201, ag.text);
  assert.equal((await pf('POST', `/talent/${S.star}/agreements`, preethi, { title: 'x' })).status, 403);
  assert.equal((await pf('GET', `/talent/${S.star}/agreements`, preethi)).status, 403, 'agreements are private');
  const signed = await pf('PUT', `/agreements/${ag.body.id}`, boss, { status: 'signed', shootIds: [S.bridal] });
  assert.equal(signed.status, 200, signed.text);
  assert.equal(signed.body.signedOn, today);
  const edits = await approveAll(S.bridal);
  S.bridalEdit = edits[0];
  S.bridalAsset = String(edits[0].assetId);
  const o = await outputOf(S.bridalAsset);
  assert.equal(o.rights.until, addDays(today, 90));
  assert.deepEqual(o.rights.platforms, ['instagram', 'youtube']);
  assert.equal(o.rights.brideWarn, true, 'the bride is warned, not blocked');
  assert.equal(o.talentApproval.state, 'waiting');
  assert.equal(o.check.block, true);
  assert.match(o.check.reasons.join(' '), /Waiting for Star Actor to approve/);
  const w = await pf('POST', `/outputs/${S.bridalAsset}/watch-link`, boss);
  assert.equal(w.status, 200, w.text);
  assert.match(w.body.url, /\/api\/talent\/watch\/[a-f0-9]{48}$/);
  const page1 = await call('GET', w.body.url);
  assert.equal(page1.status, 200);
  assert.match(page1.text, /Please watch it before Team N posts it/);
  const noNote = await call('POST', w.body.url, null, { action: 'changes', note: '' });
  assert.equal(noNote.status, 400);
  const ch = await call('POST', w.body.url, null, { action: 'changes', note: 'Cut the close-up at 0:12' });
  assert.equal(ch.status, 200, ch.text);
  const e = await ShootEdit.findById(S.bridalEdit._id).lean();
  assert.equal(e.status, 'changes');
  assert.match(e.reviews.at(-1).note, /Star Actor asked: Cut the close-up/);
  assert.equal((await MarketingAsset.findById(S.bridalAsset).lean()).isFinal, false, 'out of Ready to post');
  // a new version, approved again → asked again with a new link; approved on the page → may be posted
  assert.equal((await pf('POST', `/edits/${e._id}/version`, asha, { url: LINK('Reel 1 v2.mp4') })).status, 201);
  assert.equal((await pf('PUT', `/edits/${e._id}/review`, cd, { action: 'approve', version: 2 })).status, 200);
  const w2 = await pf('POST', `/outputs/${S.bridalAsset}/watch-link`, boss);
  assert.notEqual(w2.body.url, w.body.url);
  assert.equal((await call('POST', w2.body.url, null, { action: 'approve' })).status, 200);
  const o2 = await outputOf(S.bridalAsset);
  assert.equal(o2.talentApproval.state, 'approved');
  assert.equal(o2.check.block, false);
  assert.equal(o2.check.warn, true, 'still warned about the bride');
  assert.match(o2.caption, /With @star\.actor/);
});

await check('rights ending: one warning at 30 days; ended → out of Ready to post, files kept, a notice once', async () => {
  const reviewers = [boss.id, cd.id];
  await MarketingAsset.updateOne({ _id: S.bridalAsset }, { $set: { 'rights.until': addDays(today, 20) } });
  await runTalentDaily({ today, reviewers });
  await runTalentDaily({ today, reviewers });
  const warn = await Notification.find({ title: /^Rights end in 30 days/, recipient: boss.id }).lean();
  assert.equal(warn.length, 1);
  // a new end day warns again (audit TL-21)
  await MarketingAsset.updateOne({ _id: S.bridalAsset }, { $set: { 'rights.until': addDays(today, 25) } });
  await runTalentDaily({ today, reviewers });
  assert.equal((await Notification.find({ title: /^Rights end in 30 days/, recipient: boss.id }).lean()).length, 2);
  // ended: taken out by the expiry, which runs whatever the reminders switch says (audit TL-12)
  await MarketingAsset.updateOne({ _id: S.bridalAsset }, { $set: { 'rights.until': addDays(today, -1) } });
  assert.equal(await expireRights({ today, reviewers }), 1);
  assert.equal(await expireRights({ today, reviewers }), 0);
  const a = await MarketingAsset.findById(S.bridalAsset).lean();
  assert.equal(a.rights.expired, true);
  assert.equal(a.url.length > 0, true, 'never deleted');
  const o = await outputOf(S.bridalAsset);
  assert.equal(o.listedAs, 'expired');
  assert.equal(o.counts.expired, 1);
  assert.equal((await Notification.find({ title: /^Rights ended/, recipient: cd.id }).lean()).length, 1);
});

await check("the bride's finals page: 30 days, her outputs, no Dropbox link given out; only a booking's shoot", async () => {
  const ready = await Notification.find({ title: 'Ready to send: Meera bridal story', recipient: boss.id }).lean();
  assert.equal(ready.length, 1, 'told once when every output of her shoot was approved');
  assert.equal((await pf('POST', `/shoots/${S.model}/finals-link`, boss)).status, 409, 'no booking');
  assert.equal((await pf('POST', `/shoots/${S.bridal}/finals-link`, preethi)).status, 403);
  const f = await pf('POST', `/shoots/${S.bridal}/finals-link`, boss);
  assert.equal(f.status, 200, f.text);
  assert.match(f.body.url, /\/api\/talent\/finals\/[a-f0-9]{48}$/);
  assert.match(f.body.whatsappText, /^Hi Meera!/);
  assert.equal((await pf('POST', `/shoots/${S.bridal}/finals-link`, boss)).body.url, f.body.url, 'the same link while it lasts');
  const p = await call('GET', f.body.url);
  assert.equal(p.status, 200);
  assert.match(p.text, /Meera bridal story/);
  assert.match(p.text, /Reel 1/);
  assert.equal((await call('GET', `${host}/api/talent/finals/${'0'.repeat(48)}`)).status, 404);
});

await check('ratings after the shoot: a model (punctuality, on camera) and a vendor (its rating = the average); what is left to rate', async () => {
  const v = await MarketingVendor.create({ name: 'Lens House', type: 'photographer' });
  await MarketingShoot.updateOne({ _id: S.model }, { $set: { vendors: [{ vendorId: v._id, service: 'Camera', amount: 4000 }] } });
  const due = await pf('GET', `/shoots/${S.model}/to-rate`, boss);
  assert.deepEqual(due.body.models.map((x) => x.name), ['Riya Model']);
  assert.deepEqual(due.body.vendors.map((x) => x.name), ['Lens House']);
  assert.equal((await pf('POST', `/talent/${S.riya}/rate`, boss, { shootId: S.model, punctuality: 6, onCamera: 4 })).status, 400);
  const r = await pf('POST', `/talent/${S.riya}/rate`, boss, { shootId: S.model, punctuality: 5, onCamera: 4 });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.rating, 4.5);
  const again = await pf('POST', `/talent/${S.riya}/rate`, cd, { shootId: S.model, punctuality: 3, onCamera: 3 });
  assert.equal(again.body.ratingCount, 1, 'one rating a shoot');
  const vr = await pf('POST', `/vendors/${v._id}/rate`, boss, { shootId: S.model, score: 4 });
  assert.equal(vr.status, 200, vr.text);
  assert.equal((await MarketingVendor.findById(v._id).lean()).rating, 4);
  assert.equal((await pf('POST', `/vendors/${v._id}/rate`, boss, { shootId: S.bridal, score: 4 })).status, 409, 'not on that shoot');
  // marked completed (its cost approved by the Finance Head first) → its planner is asked to rate (once)
  await MarketingShoot.updateOne({ _id: S.model }, { $set: { costStatus: 'approved', approvedCost: 20000 } });
  const done = await pf('PUT', `/shoots/${S.model}`, boss, { status: 'completed' });
  assert.equal(done.status, 200, done.text);
  assert.equal((await Notification.find({ title: 'Rate the shoot: Saree editorial', recipient: boss.id }).lean()).length, 1);
  const left = await pf('GET', `/shoots/${S.model}/to-rate`, boss);
  assert.deepEqual([left.body.models.length, left.body.vendors.length], [0, 0]);
});

await check('their Talent page: portfolio from the shoots, tagged posts and client works; results; private parts only for managers', async () => {
  await ContentItem.create({ title: 'Ira tagged', platform: 'instagram', status: 'published', brand: 'main', scheduledDate: new Date(), publishedDate: new Date(), permalink: 'https://www.instagram.com/p/IRA1/', caption: 'Glow with @ira today', metrics: { views: 900 } });
  const ta = await pf('PUT', `/talent/${S.ira}/tag`, preethi, { bookingId: S.booking });
  assert.equal(ta.status, 200, ta.text);
  const staff = await pf('GET', `/celebrities/${S.ira}`, preethi);
  assert.equal(staff.status, 200, staff.text);
  assert.equal(staff.body.instagramPosts.length, 1);
  assert.equal(staff.body.results.views, 900);
  assert.equal(staff.body.results.bookings, 1);
  assert.equal(staff.body.results.revenue, undefined, 'revenue is private');
  assert.equal(staff.body.releases, undefined);
  const mgr = await pf('GET', `/celebrities/${S.ira}`, boss);
  assert.equal(mgr.body.results.revenue, 40000);
  assert.deepEqual(mgr.body.releases, []);
  const riya = await pf('GET', `/celebrities/${S.riya}`, boss);
  assert.equal(riya.body.releases.length, 1);
  assert.equal(riya.body.releases[0].status, 'signed');
  assert.equal(riya.body.results.posts, 1, 'the post she is in');
  assert.equal(riya.body.rating, 3, 'the latest rating of the shoot counts (the CD re-rated it 3 and 3)');
});

await check('the daily part: an unsigned release the day before → the planner; birthdays and follow-ups → reviewers, once; active / past', async () => {
  const r = await pf('POST', '/shoots', boss, { title: 'Tomorrow shoot', shootDate: addDays(today, 1) });
  await pf('PUT', `/shoots/${r.body.id}/talent`, boss, { talent: [{ kind: 'influencer', talentId: S.ira }] });
  await MarketingCelebrity.updateOne({ _id: S.ira }, { $set: { birthday: today.slice(5), followUpOn: today } });
  const old = await MarketingCelebrity.create({ name: 'Old Friend', kind: 'model', status: 'active' });
  await MarketingShoot.create({ title: 'Long ago', shootDate: addDays(today, -400), status: 'completed', talent: [{ key: 't1', kind: 'model', talentId: old._id, name: 'Old Friend' }], celebrityIds: [old._id], createdBy: boss.id });
  const reviewers = [cd.id];
  await runTalentDaily({ today, reviewers });
  await runTalentDaily({ today, reviewers });
  const unsigned = await Notification.find({ title: 'Not signed yet: Tomorrow shoot', recipient: boss.id }).lean();
  assert.equal(unsigned.length, 1, 'once');
  assert.match(unsigned[0].body, /Insta Ira has no signed release/);
  assert.equal((await Notification.find({ title: 'Birthday today: Insta Ira', recipient: cd.id }).lean()).length, 1);
  assert.equal((await Notification.find({ title: 'Follow up: Insta Ira', recipient: cd.id }).lean()).length, 1);
  assert.equal((await MarketingCelebrity.findById(S.ira).lean()).status, 'active');
  assert.equal((await MarketingCelebrity.findById(old._id).lean()).status, 'past');
});

await check('a removed release is never needed again; the shoot form picker and the lines stay in step; leadership only reads', async () => {
  // the picker (celebrityIds) takes Star off the bridal shoot → its line leaves; the bride stays
  const u = await pf('PUT', `/shoots/${S.bridal}`, boss, { celebrityIds: [] });
  assert.equal(u.status, 200, u.text);
  const s = await shootDoc(S.bridal);
  assert.deepEqual(s.talent.map((l) => l.kind), ['bride']);
  const ceo = await login('Chief', 'ceo');
  assert.equal((await pf('PUT', `/shoots/${S.model}/talent`, ceo, { talent: [] })).status, 403);
  assert.equal(await TalentRelease.countDocuments({ status: 'signed' }), 1, 'releases are kept');
});

_resetPortfolioSettings();
server.close();
await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
