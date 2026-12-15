// Pure unit tests: node --test tests/marketingDailyReport.test.js
// The marketing Daily EOD (Social Media / Production template): cleaning, pages, credit, the day merge, the competitor watch.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanDailyReportInput, cleanWatchInput, cleanLink, engagementRate, hoursBetween, resolvePages, resolveBrands, defaultPagesFor,
  creditedValues, mergeDay, dayCheck, isEmptyBlocker, reportNoteOf,
} from '../utils/marketingDailyReport.js';
import { sumLogs } from '../services/marketingRollup.js';

const TODAY = '2026-12-10';
const base = (extra = {}) => ({ date: '2026-12-10', action: 'save', header: { inTime: '09:30', outTime: '18:30' }, ...extra });

test('hours between In and Out; Out must be after In', () => {
  assert.equal(hoursBetween('09:30', '18:00'), 8.5);
  assert.equal(hoursBetween('09:00', '09:00'), null);
  assert.equal(hoursBetween('18:00', '09:00'), null);
  assert.equal(hoursBetween('9:00', '18:00'), null);
  assert.equal(hoursBetween('', '18:00'), null);
});

test('submit needs In and Out, Out after In; a draft does not', () => {
  assert.equal(cleanDailyReportInput(base({ header: {} }), { today: TODAY }).ok, true);
  const noIn = cleanDailyReportInput(base({ action: 'submit', header: { outTime: '18:00' } }), { today: TODAY });
  assert.deepEqual([noIn.ok, noIn.field], [false, 'header.inTime']);
  const backwards = cleanDailyReportInput(base({ action: 'submit', header: { inTime: '18:00', outTime: '09:00' } }), { today: TODAY });
  assert.deepEqual([backwards.ok, backwards.field], [false, 'header.outTime']);
  const draftBackwards = cleanDailyReportInput(base({ header: { inTime: '18:00', outTime: '09:00' } }), { today: TODAY });
  assert.equal(draftBackwards.ok, false);
  assert.equal(cleanDailyReportInput(base({ header: { inTime: '25:00' } }), { today: TODAY }).field, 'header.inTime');
});

test('dates: YYYY-MM-DD and never in the future', () => {
  assert.equal(cleanDailyReportInput(base({ date: '10-12-2026' }), { today: TODAY }).field, 'date');
  assert.equal(cleanDailyReportInput(base({ date: '2026-12-11' }), { today: TODAY }).message, 'You cannot file a report for a future date.');
});

test('only the pages the member files are kept; none at all is refused', () => {
  const body = base({ social: { pages: [{ brand: 'main', reels: 2 }] }, production: { pipeline: { shot: 3 } } });
  const social = cleanDailyReportInput(body, { today: TODAY, pages: ['social'] }).value;
  assert.equal(social.production, null);
  assert.equal(social.social.pages[0].reels, 2);
  const prod = cleanDailyReportInput(body, { today: TODAY, pages: ['production'] }).value;
  assert.equal(prod.social, null);
  assert.equal(prod.production.pipeline.shot, 3);
  assert.equal(cleanDailyReportInput(body, { today: TODAY, pages: [] }).field, 'pages');
});

test('numbers: blank stays null (prints –), whole counts, no negatives; money may have decimals', () => {
  const v = cleanDailyReportInput(base({ social: { pages: [{ brand: 'main', posts: '', reels: '3', stories: 0 }, { brand: 'xx', posts: 9 }], ads: { spend: '1,250.50' } } }), { today: TODAY, pages: ['social'] }).value;
  assert.deepEqual(v.social.pages, [{ brand: 'main', posts: null, reels: 3, stories: 0, trialReels: null, drafts: null, collab: null }]);
  assert.equal(v.social.ads.spend, 1250.5);
  assert.equal(v.social.ads.reported, true);
  const empty = cleanDailyReportInput(base({ social: {} }), { today: TODAY, pages: ['social'] }).value;
  assert.equal(empty.social.ads.reported, false); // NOT REPORTED
  assert.equal(cleanDailyReportInput(base({ social: { pages: [{ brand: 'main', reels: 1.5 }] } }), { today: TODAY, pages: ['social'] }).field, 'social.pages.main.reels');
  assert.equal(cleanDailyReportInput(base({ social: { pages: [{ brand: 'main', reels: -1 }] } }), { today: TODAY, pages: ['social'] }).ok, false);
});

test('lists: empty rows dropped, at most 5 also-done / 3 priorities / 3 ideas', () => {
  const v = cleanDailyReportInput(base({ alsoDone: ['a', '', ' b '], priorities: ['x'] }), { today: TODAY }).value;
  assert.deepEqual(v.alsoDone, ['a', 'b']);
  assert.equal(cleanDailyReportInput(base({ alsoDone: ['1', '2', '3', '4', '5', '6'] }), { today: TODAY }).field, 'alsoDone');
  assert.equal(cleanDailyReportInput(base({ priorities: ['1', '2', '3', '4'] }), { today: TODAY }).field, 'priorities');
  const ideas = [1, 2, 3, 4].map((i) => ({ title: `Idea ${i}` }));
  assert.equal(cleanDailyReportInput(base({ production: { ideation: { ideas } } }), { today: TODAY, pages: ['production'] }).field, 'production.ideation.ideas');
});

test('editor log: statuses from the list, links cleaned, empty rows dropped', () => {
  const v = cleanDailyReportInput(
    base({ production: { editorLog: [{ video: 'Bride A reel', dropboxLink: 'dropbox.com/s/abc', editor: 'Anu', due: '2026-12-12', status: 'Draft received' }, { video: '' }] } }),
    { today: TODAY, pages: ['production'] },
  ).value;
  assert.equal(v.production.editorLog.length, 1);
  assert.equal(v.production.editorLog[0].dropboxLink, 'https://dropbox.com/s/abc');
  assert.equal(v.production.editorLog[0].status, 'Draft received');
  const badStatus = cleanDailyReportInput(base({ production: { editorLog: [{ video: 'x', status: 'Done' }] } }), { today: TODAY, pages: ['production'] });
  assert.equal(badStatus.field, 'production.editorLog.0.status');
  const badLink = cleanDailyReportInput(base({ production: { editorLog: [{ video: 'x', dropboxLink: 'javascript:alert(1)' }] } }), { today: TODAY, pages: ['production'] });
  assert.equal(badLink.ok, false);
});

test('links: https kept, bare domains get https, spaces and other schemes refused', () => {
  assert.equal(cleanLink('https://www.instagram.com/p/x'), 'https://www.instagram.com/p/x');
  assert.equal(cleanLink('instagram.com/p/x'), 'https://instagram.com/p/x');
  assert.equal(cleanLink(''), '');
  assert.throws(() => cleanLink('not a link'));
  assert.throws(() => cleanLink('ftp://x.com/a'));
});

test('engagement rate = (avg likes + avg comments) / followers × 100', () => {
  assert.equal(engagementRate({ followers: 20000, avgLikes: 380, avgComments: 20 }), 2);
  assert.equal(engagementRate({ followers: 0, avgLikes: 10 }), null);
  assert.equal(engagementRate({ followers: 1000 }), null);
});

test('blockers: "None", "nil", "-" mean nothing is blocked', () => {
  for (const s of ['', 'None', 'nil', ' NA ', 'n/a', '-', '–', 'No blockers']) assert.equal(isEmptyBlocker(s), true, s);
  assert.equal(isEmptyBlocker('Waiting for the edited cut'), false);
});

test('pages: member setting, then role, then worked out from the metrics counted', () => {
  assert.deepEqual(defaultPagesFor([4, 5, 6, 7, 8, 17, 18, 20, 21]), ['social']); // Marketing Intern
  assert.deepEqual(defaultPagesFor([4, 13, 14, 15, 16, 17, 19]), ['production']); // Marketing Executive
  assert.deepEqual(defaultPagesFor([2, 3]), ['production']); // Video Editing Head
  assert.deepEqual(defaultPagesFor([9, 10, 11, 12]), []); // Marketing Manager
  assert.deepEqual(resolvePages({ codes: [5] }), { pages: ['social'], source: 'default' });
  assert.deepEqual(resolvePages({ rolePages: ['production', 'social'], codes: [5] }), { pages: ['social', 'production'], source: 'role' });
  assert.deepEqual(resolvePages({ memberPages: [], rolePages: ['social'], codes: [5] }), { pages: [], source: 'member' });
  assert.deepEqual(resolveBrands(null), ['main', 'kerala']);
  assert.deepEqual(resolveBrands(['kerala', 'x']), ['kerala']);
});

const metric = (id, code, extra = {}) => [code, { _id: id, code, isActive: true, ...extra }];
const byCode = new Map([metric('m5', 5), metric('m6', 6), metric('m7', 7), metric('m8', 8), metric('m18', 18), metric('m19', 19)]);
const report = {
  social: {
    pages: [
      { brand: 'main', posts: 1, reels: 2, trialReels: 1, stories: 4, collab: 0 },
      { brand: 'kerala', posts: 0, reels: 1, trialReels: null, stories: 2, collab: 1 },
    ],
    otherPlatforms: { pinterest: 2, youtube: 1, facebook: null, snapchat: 0 },
  },
  production: { pipeline: { assigned: 3 } },
};

test('credit: per metric code, only metrics in the activity set and active, only the pages handled', () => {
  const all = new Set(['m5', 'm6', 'm7', 'm8', 'm18', 'm19']);
  const got = creditedValues({ report, brands: null, metricByCode: byCode, allowedIds: all });
  assert.deepEqual(got, [
    { metricId: 'm7', code: 7, value: 1 },
    { metricId: 'm5', code: 5, value: 4 },
    { metricId: 'm6', code: 6, value: 6 },
    { metricId: 'm8', code: 8, value: 1 },
    { metricId: 'm18', code: 18, value: 3 },
    { metricId: 'm19', code: 19, value: 3 },
  ]);
  const keralaOnly = creditedValues({ report, brands: ['kerala'], metricByCode: byCode, allowedIds: all });
  assert.equal(keralaOnly.find((c) => c.code === 5).value, 1);
  assert.equal(keralaOnly.find((c) => c.code === 7), undefined); // no Kerala posts
  const notInSet = creditedValues({ report, metricByCode: byCode, allowedIds: new Set(['m5']) });
  assert.deepEqual(notInSet.map((c) => c.code), [5]);
  const inactive = creditedValues({ report, metricByCode: new Map([metric('m5', 5, { isActive: false })]), allowedIds: new Set(['m5']) });
  assert.deepEqual(inactive, []);
  assert.deepEqual(creditedValues({ report: { social: null, production: null }, metricByCode: byCode, allowedIds: all }), []);
});

test('merge: per metric the larger of logs and report; hours from logs, else Out − In', () => {
  const sum = { hours: 2, values: [{ metricId: 'm5', value: 2 }, { metricId: 'x', value: 1 }], notes: 'Edited reel' };
  const day = mergeDay({ sum, credited: [{ metricId: 'm5', value: 4 }, { metricId: 'm6', value: 3 }], reportHours: 8.5, reportNote: 'Daily EOD' });
  assert.deepEqual(day.values, [{ metricId: 'm5', value: 4 }, { metricId: 'x', value: 1 }, { metricId: 'm6', value: 3 }]);
  assert.equal(day.hours, 2); // the logged time, so EOD hours = Timesheet
  assert.equal(day.notes, 'Edited reel\nDaily EOD');
  assert.equal(day.checkStatus, 'OK');
  const bigLogs = mergeDay({ sum: { hours: 1, values: [{ metricId: 'm5', value: 9 }] }, credited: [{ metricId: 'm5', value: 4 }] });
  assert.equal(bigLogs.values[0].value, 9);
  const reportOnly = mergeDay({ sum: { hours: 0, values: [], notes: '' }, credited: [{ metricId: 'm6', value: 3 }], reportHours: 9 });
  assert.equal(reportOnly.hours, 9);
  assert.equal(reportOnly.checkStatus, 'OK');
  const noHours = mergeDay({ sum: { hours: 0, values: [] }, credited: [{ metricId: 'm6', value: 3 }], reportHours: null });
  assert.equal(noHours.checkStatus, 'WARNING');
});

test('the day check is the same one the logs use', () => {
  assert.deepEqual(dayCheck(0, true).checkStatus, 'WARNING');
  assert.deepEqual(dayCheck(25, true).checkStatus, 'WARNING');
  assert.deepEqual(dayCheck(8, false), { checkStatus: 'OK', checkMessage: 'OK' });
  const s = sumLogs([{ timeSpentMinutes: 0, values: [{ metricId: 'a', value: 1 }] }]);
  assert.equal(s.checkMessage, 'Hours missing: counts were logged but no time was.');
});

test('the report note names its pages', () => {
  assert.equal(reportNoteOf({ pages: ['social', 'production'], alsoDone: ['Called vendor'] }), 'Daily EOD (Social Media + Production) — Called vendor');
});

test('competitor watch: nothing picked → null; engagement rate worked out; category / type from the lists', () => {
  assert.deepEqual(cleanWatchInput(null), { ok: true, value: null });
  assert.deepEqual(cleanWatchInput({ instagram: { followers: 10 } }), { ok: true, value: null });
  const v = cleanWatchInput(
    { newCompetitor: { name: 'Glam Studio', instagram: '@glam' }, category: 'bridal', tier: 'Direct', instagram: { followers: '10,000', avgLikes: 150, avgComments: 50 }, paidAds: { runningSince: '2026-12-01' }, onlinePresence: { googleRating: '4.6', replies: 'yes' }, feedback: { sentiment: 'Mixed' }, hashtagsAudio: { trendingAudio: 'no' } },
    { date: '2026-12-10' },
  ).value;
  assert.equal(v.competitorId, null);
  assert.equal(v.newCompetitor.name, 'Glam Studio');
  assert.equal(v.category, 'Bridal');
  assert.equal(v.tier, 'direct');
  assert.equal(v.instagram.engagementRate, 2);
  assert.equal(v.paidAds.daysLive, 9);
  assert.equal(v.onlinePresence.googleRating, 4.6);
  assert.equal(v.onlinePresence.replies, true);
  assert.equal(v.feedback.sentiment, 'mixed');
  assert.equal(v.hashtagsAudio.trendingAudio, false);
  const badRating = cleanWatchInput({ competitorId: 'a'.repeat(24), onlinePresence: { googleRating: 7 } });
  assert.equal(badRating.field, 'watch.onlinePresence.googleRating');
  const picked = cleanWatchInput({ competitorId: 'b'.repeat(24), category: 'Editorial', tier: 'big' }).value;
  assert.deepEqual([picked.competitorId, picked.newCompetitor, picked.category, picked.tier], ['b'.repeat(24), null, '', '']);
});
