// End-to-end check of the marketing Daily EOD (the Social Media / Production template) and its Competitor watch — against a
// THROWAWAY local MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run against anything else and drops its database first):
//
//   mkdir -p /tmp/lead-e2e && mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/lead-e2e --fork --logpath /tmp/lead-e2e/log
//   node tests/e2e/marketing-daily-eod.e2e.mjs
//
// What it proves: pages by role; the form fills itself from Socials, the Sales enquiry counts and the day's ad figures; a draft counts
// nowhere; a submitted report feeds the EOD day entry (max with the logs, hours from Out − In when nothing is logged) and follows log /
// report edits and deletes; the edit window, closed month and manager reason; credit only for metrics in the activity set; the watch
// lands on the competitor (found by name, blanks filled, never a weekly snapshot, kept when the competitor is removed); blockers tell
// the managers once per text; two members counting one page are warned; team list + "counts as filed from" in Missed EODs.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
// this suite builds the Marketing team by hand: HR's Marketing department is not added to it (tests/e2e/marketing-timebox.e2e.mjs tests that)
process.env.MARKETING_TEAM_FROM_HR = 'off';
// NOTHING leaves this machine: every outbound service's key is blanked before the code under test loads the real .env.
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_KEY', 'TIMEBOX_API_URL', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'META_ACCESS_TOKEN', 'META_APP_SECRET', 'META_AD_ACCOUNTS', 'META_IG_ACCOUNTS', 'DROPBOX_ACCESS_TOKEN', 'DROPBOX_REFRESH_TOKEN', 'DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET']) {
  process.env[k] = '';
}
await mongoose.connect('mongodb://127.0.0.1:27099/marketing_daily_eod_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const User = await imp('models/User.js');
const Employee = await imp('models/Employee.js');
const Notification = await imp('models/Notification.js');
const Report = await imp('models/MarketingDailyReport.js');
const Watch = await imp('models/CompetitorWatch.js');
const Competitor = await imp('models/Competitor.js');
const Snapshot = await imp('models/CompetitorSnapshot.js');
const ContentItem = await imp('models/ContentItem.js');
const EnquiryCount = await imp('models/EnquiryCount.js');
const Campaign = await imp('models/Campaign.js');
const CampaignAd = await imp('models/CampaignAd.js');
const CampaignDailyMetric = await imp('models/CampaignDailyMetric.js');
const CampaignAdDailyMetric = await imp('models/CampaignAdDailyMetric.js');
const MarketingShoot = await imp('models/MarketingShoot.js');
const E = await import(new URL('models/MarketingEod.js', root));
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
const { istDay, addDays } = await import(new URL('utils/marketingTeamStats.js', root));
await import(new URL('utils/asyncErrors.js', root));
await ensureDefaultRoles();

const app = express();
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/marketing/team', await imp('routes/marketingTeamRoutes.js'));
app.use('/api/marketing/eod', await imp('routes/marketingEodRoutes.js'));
app.use('/api/marketing', await imp('routes/marketingRoutes.js'));
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api/marketing`;

const api = async (method, path, token, body) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text };
};

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try {
    await fn();
    pass += 1;
    console.log(`  ✔ ${name}`);
  } catch (e) {
    failures.push(name);
    console.log(`  ✖ ${name}\n      ${String(e.message).split('\n').slice(0, 10).join('\n      ')}`);
  }
};

// ── the team ────────────────────────────────────────────────────────────────
const today = istDay(new Date());
const yesterday = addDays(today, -1);
const longAgo = addDays(today, -10);
const month = today.slice(0, 7);
const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
await E.MarketingCalendarSetting.create({ weeklyOff: (dow + 3) % 7, standardHours: 8, editWindowDays: 2 }); // never today, never yesterday

let n = 0;
const login = async (key, role, extra = {}) => {
  n += 1;
  const emp = await Employee.create({ name: key, department: 'Marketing' });
  const user = await User.create({ name: key, email: `${key}${n}@e2e.test`, password: 'secret123', role, employeeId: emp._id, ...extra });
  return { id: String(user._id), emp: String(emp._id), name: key, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const boss = await login('Boss', 'marketing_admin');
const saeeda = await login('Saeeda', 'crm');
const nima = await login('Nima', 'crm');
const ashique = await login('Ashique', 'crm');
const outsider = await login('outsider', 'crm');

const gPosting = await E.MarketingGroup.create({ name: 'Posting', sortOrder: 1 });
const gProduction = await E.MarketingGroup.create({ name: 'Production', sortOrder: 2 });
const metric = (code, name, groupId) => E.MarketingMetric.create({ groupId, code, name });
const m5 = await metric(5, 'Reels posted', gPosting._id);
const m6 = await metric(6, 'Stories posted', gPosting._id);
const m7 = await metric(7, 'Feed / carousel posts', gPosting._id);
const m8 = await metric(8, 'Collab posts', gPosting._id);
const m18 = await metric(18, 'Posts on other platforms', gPosting._id);
const m2 = await metric(2, 'Reels / videos edited', gProduction._id);
const m19 = await metric(19, 'Videos scheduled to editors', gProduction._id);
const rIntern = await E.MarketingRole.create({ name: 'Marketing Intern' });
const rEditHead = await E.MarketingRole.create({ name: 'Video Editing Head' });
for (const m of [m5, m6, m7, m8, m18]) await E.MarketingRoleMetric.create({ roleId: rIntern._id, metricId: m._id });
await E.MarketingRoleMetric.create({ roleId: rEditHead._id, metricId: m2._id });

const member = async (u, role, metrics, extra = {}) => {
  const mm = await E.MarketingTeamMember.create({ userId: u.id, name: u.name, shortName: u.name, activeFrom: new Date(`${addDays(today, -40)}T00:00:00Z`), ...extra });
  await E.MarketingMemberRole.create({ memberId: mm._id, roleId: role._id, fromMonth: '2026-01' });
  for (const m of metrics) await E.MarketingMemberMetric.create({ memberId: mm._id, metricId: m._id, fromMonth: '2026-01', toMonth: null });
  return { ...u, mid: String(mm._id) };
};
const S = await member(saeeda, rIntern, [m5, m6, m7, m8, m18]);
const N = await member(nima, rIntern, [m5, m6, m7, m8, m18], { reportBrands: ['main'] });
const AQ = await member(ashique, rEditHead, [m2]);

const get = (who, q) => api('GET', `/eod/daily-report?${q}`, who.token);
const put = (who, body) => api('PUT', '/eod/daily-report', who.token, body);
const dayEntry = (who, date = today) => E.MarketingEodEntry.findOne({ memberId: who.mid, entryDate: date }).lean();
const valueOf = (entry, m) => entry?.values?.find((v) => String(v.metricId) === String(m._id))?.value ?? 0;

const socialBody = (extra = {}) => ({
  date: today,
  header: { inTime: '09:30', outTime: '18:30' },
  social: {
    pages: [
      { brand: 'main', posts: 1, reels: 2, trialReels: 1, stories: 4, drafts: 2, collab: 0 },
      { brand: 'kerala', posts: null, reels: 1, stories: 2 },
    ],
    otherPlatforms: { pinterest: 2, youtube: 1 },
    leads: { igMain: 7, whatsapp: 3 },
  },
  alsoDone: ['Replied to DMs', 'Planned tomorrow\'s grid'],
  priorities: ['Post the bridal reel'],
  blockers: 'None',
  ...extra,
});

console.log('\n— pages and what fills itself —');
await check('pages by role: the intern files Social, the editing head Production, an outsider has no report', async () => {
  const s = await get(saeeda, `date=${today}`);
  assert.equal(s.status, 200, s.text);
  assert.deepEqual(s.body.pages, ['social']);
  assert.equal(s.body.pagesSource, 'default');
  assert.equal(s.body.report, null);
  assert.equal(s.body.canEdit, true);
  const a = await get(ashique, `date=${today}`);
  assert.deepEqual(a.body.pages, ['production']);
  assert.equal((await get(outsider, `date=${today}`)).status, 403);
});

await check('nothing to fill in yet: no posted counts, no ad figures (the report will say NOT REPORTED)', async () => {
  const s = await get(saeeda, `date=${today}`);
  assert.equal(s.body.prefill.values.social.ads, undefined);
  assert.equal(s.body.prefill.values.social.pages, undefined);
  assert.equal(s.body.prefill.sources['social.ads'], undefined);
});

const midday = new Date(Date.parse(`${today}T06:30:00Z`)); // 12:00 IST
const campaign = await Campaign.create({ title: 'Bridal December', brand: 'kerala', status: 'active' });
await check('the form fills itself from Socials posts, the Sales enquiry counts and the day\'s ad figures, each labelled', async () => {
  await ContentItem.create([
    { title: 'Reel A', platform: 'instagram', contentType: 'reel', brand: 'main', status: 'published', scheduledDate: midday, publishedDate: midday },
    { title: 'Trial', platform: 'instagram', contentType: 'trial_reel', brand: 'main', status: 'published', scheduledDate: midday, publishedDate: midday },
    { title: 'Story K', platform: 'instagram', contentType: 'story', brand: 'kerala', status: 'published', scheduledDate: midday, publishedDate: midday },
    { title: 'Pin', platform: 'pinterest', contentType: 'image', brand: 'main', status: 'published', scheduledDate: midday, publishedDate: midday },
    { title: 'Not out yet', platform: 'instagram', contentType: 'reel', brand: 'main', status: 'scheduled', scheduledDate: midday },
  ]);
  await EnquiryCount.create({ date: today, channel: 'IG Leads — Main Page', count: 7 });
  await CampaignDailyMetric.create({ campaignId: campaign._id, day: today, spend: 1500, reach: 9000, impressions: 12000, clicks: 140, results: 6, source: 'api' });
  const ad = await CampaignAd.create({ campaignId: campaign._id, name: 'Reel #17' });
  await CampaignAdDailyMetric.create({ adId: ad._id, campaignId: campaign._id, day: today, spend: 900, reach: 5000, impressions: 7000, clicks: 90, results: 5 });
  const s = await get(saeeda, `date=${today}`);
  const v = s.body.prefill.values.social;
  const main = v.pages.find((p) => p.brand === 'main');
  const kerala = v.pages.find((p) => p.brand === 'kerala');
  assert.deepEqual([main.reels, main.trialReels, main.posts, kerala.stories], [1, 1, 0, 1]);
  assert.equal(v.otherPlatforms.pinterest, 1);
  assert.equal(s.body.prefill.sources['social.pages'], 'Socials');
  assert.deepEqual(v.leads, { igMain: 7, igKerala: null, whatsapp: null });
  assert.equal(s.body.prefill.sources['social.leads'], 'Sales enquiry counts');
  assert.deepEqual([v.ads.reported, v.ads.spend, v.ads.reach, v.ads.clicks, v.ads.leads], [true, 1500, 9000, 140, 6]);
  assert.match(v.ads.bestAd, /Bridal December — Reel #17: 5 results/);
  assert.equal(s.body.prefill.sources['social.ads'], 'Meta ads');
});

await check('production fills itself from the Shoot Planner: the next shoot with its props checklist', async () => {
  await MarketingShoot.create({ title: 'Kerala bride shoot', brand: 'kerala', shootDate: addDays(today, 2), startTime: '07:00', location: 'Kochi studio', status: 'planned', logistics: { checklist: [{ text: 'Jewellery', done: true }, { text: 'Saree', done: false }] } });
  const a = await get(ashique, `date=${today}`);
  const shoot = a.body.prefill.values.production.shoot;
  assert.match(shoot.when, /07:00 — Kerala bride shoot/);
  assert.equal(shoot.location, 'Kochi studio');
  assert.equal(shoot.props, 'pending: Saree');
  assert.equal(a.body.prefill.sources['production.shoot'], 'Shoot Planner');
});

console.log('\n— draft, submit and the day entry —');
await check('a saved draft counts nowhere', async () => {
  const r = await put(saeeda, socialBody({ action: 'save' }));
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.report.status, 'draft');
  assert.equal(await dayEntry(S), null);
});

await check('the "from X" labels the form sends (keys with dots) are saved and read back', async () => {
  const sources = { 'social.pages': 'Socials', 'social.leads': 'Sales enquiry counts', 'header.inTime': 'Timebox' };
  const r = await put(saeeda, socialBody({ action: 'save', sources }));
  assert.equal(r.status, 200, r.text); // the draft above is updated
  assert.deepEqual(r.body.report.sources, sources);
  const back = await get(saeeda, `date=${today}`);
  assert.deepEqual(back.body.report.sources, sources);
});

await check('submit needs In and Out', async () => {
  const r = await put(saeeda, socialBody({ action: 'submit', header: { inTime: '09:30' } }));
  assert.equal(r.status, 400);
  assert.equal(r.body.field, 'header.outTime');
});

await check('submitting feeds the day entry: posting counts per metric, hours from Out − In; NOT REPORTED ads stay unreported', async () => {
  const r = await put(saeeda, socialBody({ action: 'submit' }));
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.report.status, 'submitted');
  assert.equal(r.body.report.social.ads.reported, false);
  assert.ok(r.body.warnings.includes('No competitor watch in today\'s report.'));
  const e = await dayEntry(S);
  assert.equal(e.source, 'logs');
  assert.equal(e.hoursWorked, 9);
  assert.deepEqual([valueOf(e, m5), valueOf(e, m6), valueOf(e, m7), valueOf(e, m8), valueOf(e, m18)], [4, 6, 1, 0, 3]);
  assert.match(e.notes, /Daily EOD \(Social Media\)/);
});

await check('the dashboard counts the day as reported', async () => {
  const d = await api('GET', `/eod/dashboard?month=${month}&memberId=${S.mid}`, saeeda.token);
  assert.equal(d.status, 200, d.text);
  assert.match(d.body.summaryTiles.daysReported, /^1 of/);
});

await check('a log of 5 reels on the same day: the entry takes the larger count and the logged hours; deleting the log goes back', async () => {
  const lg = await api('POST', '/team/activities', saeeda.token, { workedOn: 'Posted reels', timeSpentMinutes: 60, status: 'completed', values: [{ metricId: String(m5._id), value: 5 }] });
  assert.equal(lg.status, 201, lg.text);
  let e = await dayEntry(S);
  assert.equal(valueOf(e, m5), 5);
  assert.equal(valueOf(e, m6), 6, 'the report\'s stories stay');
  assert.equal(e.hoursWorked, 1, 'the logged time (so EOD hours = Timesheet)');
  const del = await api('DELETE', `/team/activities/${lg.body.activity.id}`, saeeda.token);
  assert.equal(del.status, 200, del.text);
  e = await dayEntry(S);
  assert.equal(valueOf(e, m5), 4);
  assert.equal(e.hoursWorked, 9);
});

await check('saving a submitted report again keeps it submitted (it is re-submitted)', async () => {
  const r = await put(saeeda, socialBody({ action: 'save', social: { ...socialBody().social, pages: [{ brand: 'main', reels: 3 }] } }));
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.report.status, 'submitted');
  assert.equal(valueOf(await dayEntry(S), m5), 3);
});

console.log('\n— who may change what —');
await check('older than the edit window: the member is refused; the manager needs a reason, and it is audited', async () => {
  const old = await put(saeeda, socialBody({ date: longAgo, action: 'submit' }));
  assert.equal(old.status, 403);
  const noReason = await put(boss, socialBody({ memberId: S.mid, date: longAgo, action: 'submit' }));
  assert.equal(noReason.status, 400);
  assert.equal(noReason.body.reasonRequired, true);
  const ok = await put(boss, socialBody({ memberId: S.mid, date: longAgo, action: 'submit', overrideReason: 'Saeeda was on the road' }));
  assert.equal(ok.status, 201, ok.text);
  const audit = await E.MarketingAuditLog.findOne({ table: 'mkt_daily_report', recordId: ok.body.report.id }).lean();
  assert.equal(audit.reason, 'Saeeda was on the road');
  assert.ok(await dayEntry(S, longAgo));
});

await check('another member cannot write or read someone else\'s report', async () => {
  assert.equal((await put(nima, socialBody({ memberId: S.mid, action: 'save' }))).status, 403);
  assert.equal((await get(nima, `date=${today}&memberId=${S.mid}`)).status, 403);
  assert.equal((await api('GET', `/eod/daily-reports?date=${today}`, nima.token)).status, 403);
});

await check('a closed month is locked for everyone', async () => {
  await E.MarketingDashboardRemark.create({ memberId: N.mid, month, monthStatus: 'closed' });
  const r = await put(nima, socialBody({ action: 'save' }));
  assert.equal(r.status, 403);
  const mgr = await put(boss, socialBody({ memberId: N.mid, action: 'save', overrideReason: 'x' }));
  assert.equal(mgr.status, 403);
  assert.equal((await get(nima, `date=${today}`)).body.canEdit, false);
  await E.MarketingDashboardRemark.deleteMany({ memberId: N.mid });
});

console.log('\n— production credit —');
await check('the production page credits "videos scheduled to editors" only when it is in the member\'s activity set', async () => {
  const body = { date: today, action: 'submit', header: { inTime: '10:00', outTime: '19:00' }, production: { pipeline: { plans: 2, shot: 4, assigned: 3 }, editorLog: [{ video: 'Bride reel', editor: 'Anu', status: 'Assigned', due: addDays(today, 2) }] } };
  let r = await put(ashique, body);
  assert.equal(r.status, 201, r.text);
  assert.deepEqual(r.body.credited, []);
  assert.equal(valueOf(await dayEntry(AQ), m19), 0);
  assert.equal((await dayEntry(AQ)).hoursWorked, 9, 'still a reported day');
  await E.MarketingMemberMetric.create({ memberId: AQ.mid, metricId: m19._id, fromMonth: '2026-01', toMonth: null });
  r = await put(ashique, body);
  assert.deepEqual(r.body.credited.map((c) => `${c.code}:${c.value}`), ['19:3']);
  assert.equal(valueOf(await dayEntry(AQ), m19), 3);
  assert.equal(r.body.report.production.editorLog[0].status, 'Assigned');
});

await check('shoot props and permissions are free text, as typed on the form', async () => {
  const body = { date: today, action: 'submit', header: { inTime: '10:00', outTime: '19:00' }, production: { pipeline: { plans: 2, shot: 4, assigned: 3 }, shoot: { props: 'pending: saree, mirror', permissions: 'venue OK, drone pending' } } };
  const r = await put(ashique, body);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.report.production.shoot.props, 'pending: saree, mirror');
  assert.equal(r.body.report.production.shoot.permissions, 'venue OK, drone pending');
});

console.log('\n— the competitor watch —');
const glam = await Competitor.create({ name: 'Glam Studio', city: 'Kochi' });
const party = await Competitor.create({ name: 'Party Faces', category: 'Party', tier: 'emerging' });
const rankingsBefore = await api('GET', '/rankings', boss.token);
const watchBody = (w) => socialBody({ action: 'submit', competitorWatch: w });
await check('a typed name finds the competitor already in the Tracker (any case) and fills its blank category and type', async () => {
  const r = await put(saeeda, watchBody({ newCompetitor: { name: 'glam studio', instagram: '@glamstudio' }, category: 'Bridal', tier: 'direct', instagram: { followers: 20000, avgLikes: 380, avgComments: 20 }, takeaways: { gap: 'No Kerala bridal trials' } }));
  assert.equal(r.status, 200, r.text);
  assert.equal(await Competitor.countDocuments(), 2, 'no duplicate');
  const c = await Competitor.findById(glam._id).lean();
  assert.deepEqual([c.category, c.tier, c.instagram], ['Bridal', 'direct', '@glamstudio']);
  const w = r.body.report.competitorWatch;
  assert.equal(w.competitorId, String(glam._id));
  assert.equal(w.instagram.engagementRate, 2);
  assert.equal(w.status, 'submitted');
  assert.ok(!r.body.warnings.includes('No competitor watch in today\'s report.'));
});

await check('the Tracker\'s own category and type are never overwritten from a watch', async () => {
  const r = await put(saeeda, watchBody({ competitorId: String(party._id), category: 'Bridal', tier: 'direct' }));
  assert.equal(r.status, 200, r.text);
  const c = await Competitor.findById(party._id).lean();
  assert.deepEqual([c.category, c.tier], ['Party', 'emerging']);
  assert.equal(await Watch.countDocuments(), 1, 'one watch per report');
});

await check('a new name is added to the Tracker on submit — a draft only remembers the name', async () => {
  const draft = await put(nima, socialBody({ action: 'save', competitorWatch: { newCompetitor: { name: 'Fresh Face Studio' }, category: 'Academy' } }));
  assert.equal(draft.status, 201, draft.text);
  assert.equal(await Competitor.countDocuments({ name: 'Fresh Face Studio' }), 0);
  assert.equal(draft.body.report.competitorWatch.newCompetitor.name, 'Fresh Face Studio');
  const sub = await put(nima, socialBody({ action: 'submit', competitorWatch: { newCompetitor: { name: 'Fresh Face Studio' }, category: 'Academy', tier: 'emerging' } }));
  assert.equal(sub.status, 200, sub.text);
  const c = await Competitor.findOne({ name: 'Fresh Face Studio' }).lean();
  assert.deepEqual([c.category, c.tier], ['Academy', 'emerging']);
  assert.equal(sub.body.report.competitorWatch.competitorId, String(c._id));
});

await check('watches never write weekly Growth Score snapshots, so the Rankings do not change', async () => {
  assert.equal(await Snapshot.countDocuments(), 0);
  const after = await api('GET', '/rankings', boss.token);
  assert.equal(after.status, rankingsBefore.status);
  assert.deepEqual(after.body.rankings ?? after.body, rankingsBefore.body.rankings ?? rankingsBefore.body);
});

await check('the Tracker lists each competitor\'s latest watch; the watch history is for team viewers (a member sees their own)', async () => {
  const list = await api('GET', '/competitors', boss.token);
  assert.equal(list.status, 200, list.text);
  const p = list.body.find((c) => c._id === String(party._id));
  assert.equal(p.latestWatch.date, today);
  assert.equal((await api('GET', '/competitors', saeeda.token)).status, 403, 'the Tracker itself stays with the marketing admins');
  const h = await api('GET', `/eod/competitor-watches?competitorId=${party._id}`, boss.token);
  assert.equal(h.body.watches.length, 1);
  assert.equal(h.body.watches[0].authorName, 'Saeeda');
  const mine = await api('GET', '/eod/competitor-watches', nima.token);
  assert.deepEqual(mine.body.watches.map((w) => w.authorName), ['Nima']);
});

await check('removing a competitor keeps the watch (with its name) on the report', async () => {
  const d = await api('DELETE', `/competitors/${party._id}`, boss.token);
  assert.equal(d.status, 200, d.text);
  const w = await Watch.findOne({ competitorName: 'Party Faces' }).lean();
  assert.equal(w.competitor, null);
  const r = await get(saeeda, `date=${today}`);
  assert.equal(r.body.report.competitorWatch.competitorName, 'Party Faces');
});

console.log('\n— blockers, overlaps, the team list —');
const blockerCount = () => Notification.countDocuments({ recipient: boss.id, type: 'marketing_eod_blocker' });
await check('a blocker tells the managers once; again only when the text changes; "None" tells nobody', async () => {
  const before = await blockerCount();
  await put(saeeda, socialBody({ action: 'submit', blockers: 'Waiting for the edited cut' }));
  assert.equal(await blockerCount(), before + 1);
  await put(saeeda, socialBody({ action: 'submit', blockers: 'Waiting for the edited cut' }));
  assert.equal(await blockerCount(), before + 1);
  await put(saeeda, socialBody({ action: 'submit', blockers: 'Need the Kerala page login' }));
  assert.equal(await blockerCount(), before + 2);
  await put(saeeda, socialBody({ action: 'submit', blockers: 'nil' }));
  assert.equal(await blockerCount(), before + 2);
  const note = await Notification.findOne({ recipient: boss.id, type: 'marketing_eod_blocker' }).sort({ createdAt: -1 }).lean();
  assert.equal(note.link, `/marketing/eod?tab=daily&date=${today}&member=${S.mid}`);
});

await check('two members counting posts for the same page are warned', async () => {
  const r = await put(nima, socialBody({ action: 'submit' }));
  assert.equal(r.status, 200, r.text);
  assert.ok(r.body.warnings.some((w) => /Saeeda also counted posts for Team N Makeovers/.test(w)), r.body.warnings.join(' | '));
  assert.ok(!r.body.warnings.some((w) => /Kerala/.test(w)), 'Nima handles only the main page');
});

await check('the team list for the day: who submitted, who has a draft, who has not filed, blockers', async () => {
  await put(saeeda, socialBody({ action: 'submit', blockers: 'Need the Kerala page login' }));
  const t = await api('GET', `/eod/daily-reports?date=${today}`, boss.token);
  assert.equal(t.status, 200, t.text);
  const row = (who) => t.body.rows.find((r) => r.memberId === who.mid);
  assert.equal(row(S).status, 'submitted');
  assert.equal(row(S).blockers, 'Need the Kerala page login');
  assert.equal(row(AQ).status, 'submitted');
  assert.equal(row(S).hours, 9);
  assert.equal(t.body.summary.blockers, 1);
});

console.log('\n— Setup and Missed EODs —');
await check('Setup: pages per member and per role (null = back to the default); members cannot change it', async () => {
  assert.equal((await api('POST', '/eod/report-setup', saeeda.token, { memberId: S.mid, pages: ['production'] })).status, 403);
  let r = await api('POST', '/eod/report-setup', boss.token, { memberId: S.mid, pages: ['social', 'production'] });
  assert.equal(r.status, 200, r.text);
  let g = await get(saeeda, `date=${yesterday}`);
  assert.deepEqual([g.body.pages, g.body.pagesSource], [['social', 'production'], 'member']);
  await api('POST', '/eod/report-setup', boss.token, { memberId: S.mid, pages: null });
  r = await api('POST', '/eod/report-setup', boss.token, { roleId: String(rIntern._id), pages: ['production'] });
  assert.equal(r.status, 200, r.text);
  g = await get(saeeda, `date=${yesterday}`);
  assert.deepEqual([g.body.pages, g.body.pagesSource], [['production'], 'role']);
  await api('POST', '/eod/report-setup', boss.token, { roleId: String(rIntern._id), pages: null });
  g = await get(saeeda, `date=${yesterday}`);
  assert.deepEqual([g.body.pages, g.body.pagesSource], [['social'], 'default']);
  const setup = await api('GET', '/eod/report-setup', boss.token);
  const intern = setup.body.roles.find((x) => x.name === 'Marketing Intern');
  assert.deepEqual([intern.pages, intern.set], [['social'], false]);
  assert.deepEqual(setup.body.members.find((m) => m.id === N.mid).brands, ['main']);
});

const missedFor = async (who, date) => (await api('GET', `/eod/missed?month=${date.slice(0, 7)}`, boss.token)).body.missedList.some((x) => String(x.memberId) === who.mid && x.date === date);
await check('"Daily EOD counts as filed from": a logged day without a submitted report is missed; submitting clears it', async () => {
  await api('POST', '/team/activities', ashique.token, { workedOn: 'Edited reels', entryDate: yesterday, timeSpentMinutes: 240, status: 'completed', values: [{ metricId: String(m2._id), value: 2 }] });
  assert.equal(await missedFor(AQ, yesterday), false, 'logged hours count as filed while the rule is off');
  const r = await api('POST', '/eod/report-setup', boss.token, { dailyReportFrom: yesterday });
  assert.equal(r.status, 200, r.text);
  assert.equal(await missedFor(AQ, yesterday), true, 'from that day, only a submitted Daily EOD counts');
  const sub = await put(ashique, { date: yesterday, action: 'submit', header: { inTime: '10:00', outTime: '18:00' }, production: { pipeline: { shot: 1 } } });
  assert.equal(sub.status, 201, sub.text);
  assert.equal(await missedFor(AQ, yesterday), false);
  await api('POST', '/eod/report-setup', boss.token, { dailyReportFrom: null });
});

console.log('\n— delete —');
await check('deleting the report removes its watch and the day entry (no logs left)', async () => {
  const r = await api('DELETE', `/eod/daily-report?date=${today}`, nima.token);
  assert.equal(r.status, 200, r.text);
  assert.equal(await Report.countDocuments({ memberId: N.mid, entryDate: today }), 0);
  assert.equal(await Watch.countDocuments({ memberId: N.mid }), 0);
  assert.equal(await dayEntry(N), null);
  assert.equal((await api('DELETE', `/eod/daily-report?date=${today}`, nima.token)).status, 404);
});

await check('a manager deleting someone else\'s report needs a reason', async () => {
  const r = await api('DELETE', `/eod/daily-report?date=${today}&memberId=${AQ.mid}`, boss.token);
  assert.equal(r.status, 400);
  const ok = await api('DELETE', `/eod/daily-report?date=${today}&memberId=${AQ.mid}&reason=${encodeURIComponent('Filed twice')}`, boss.token);
  assert.equal(ok.status, 200, ok.text);
  assert.equal(await dayEntry(AQ), null);
});

console.log('\n— a role that files no daily EOD —');
await check('with no pages, the member is told to ask the manager; a manager is pointed to Setup instead', async () => {
  const rNone = await E.MarketingRole.create({ name: 'Marketing Coordinator' });
  const zara = await login('Zara', 'crm');
  const Z = await member(zara, rNone, []);
  const own = await get(zara, `date=${today}`);
  assert.equal(own.status, 200, own.text);
  assert.deepEqual(own.body.pages, []);
  assert.match(own.body.notice, /Ask the Marketing Manager/);
  const seen = await get(boss, `date=${today}&memberId=${Z.mid}`);
  assert.match(seen.body.notice, /No EOD pages are set for Zara\. Turn them on in Setup/);
});

server.close();
await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) {
  console.log(failures.map((f) => `  - ${f}`).join('\n'));
  process.exit(1);
}
