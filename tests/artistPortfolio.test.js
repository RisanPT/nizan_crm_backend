// Pure unit tests: node --test tests/artistPortfolio.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { monthDays, isPortfolioWork, myWorkDays, photosDue, artistSafeReview, myPostView, othersPostView, othersFilter, filterFacets } from '../utils/artistPortfolio.js';
import { photoTypeOf } from '../middleware/portfolioPhotoUpload.js';

const booking = (over = {}) => ({
  status: 'confirmed',
  selectedDates: ['2026-11-20', '2026-11-22'],
  assignedStaff: [
    { employeeId: 'me', artistName: 'Nihala', roleType: 'artist' },
    { employeeId: 'drv', artistName: 'Ravi', roleType: 'driver' },
  ],
  ...over,
});

test('a month in days', () => {
  assert.deepEqual(monthDays('2026-02'), { from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual(monthDays('2028-02'), { from: '2028-02-01', to: '2028-02-29' });
  assert.deepEqual(monthDays('2026-11'), { from: '2026-11-01', to: '2026-11-30' });
  for (const bad of ['2026-13', '2026-1', 'nov', '', undefined, { $gt: '' }]) assert.equal(monthDays(bad), null, String(bad));
});

test('her works: days that have come, on a live booking she was an artist on — never as the driver', () => {
  assert.deepEqual(myWorkDays(booking(), 'me', { today: '2026-11-21' }), ['2026-11-20'], 'the 22nd has not come');
  assert.deepEqual(myWorkDays(booking(), 'me', { today: '2026-11-30' }), ['2026-11-20', '2026-11-22']);
  assert.deepEqual(myWorkDays(booking(), 'me', { today: '2026-11-30', from: '2026-11-21', to: '2026-11-30' }), ['2026-11-22']);
  assert.deepEqual(myWorkDays(booking(), 'drv', { today: '2026-11-30' }), [], 'the driver has no portfolio work here');
  assert.deepEqual(myWorkDays(booking(), 'other', { today: '2026-11-30' }), []);
  for (const status of ['cancelled', 'Rejected', 'lost', 'postponed', 'draft']) {
    assert.equal(isPortfolioWork({ status }), false, status);
    assert.deepEqual(myWorkDays(booking({ status }), 'me', { today: '2026-11-30' }), [], status);
  }
  assert.equal(isPortfolioWork({ status: 'completed' }), true);
});

test('photos due: from the day after the work, for 3 days, while nothing is in Dropbox', () => {
  const none = null;
  const handed = { links: [{ url: 'x' }] };
  assert.equal(photosDue({ day: '2026-11-20', today: '2026-11-20', rec: none }), false, 'not on the day itself');
  assert.equal(photosDue({ day: '2026-11-20', today: '2026-11-21', rec: none }), true);
  assert.equal(photosDue({ day: '2026-11-20', today: '2026-11-23', rec: none }), true);
  assert.equal(photosDue({ day: '2026-11-20', today: '2026-11-24', rec: none }), false, 'after 3 days it stops asking');
  assert.equal(photosDue({ day: '2026-11-20', today: '2026-11-21', rec: handed }), false);
  assert.equal(photosDue({ day: '2026-11-20', today: '2026-11-21', rec: { files: [{ name: 'a.jpg' }] } }), false);
});

test('the client\'s review as the artist sees it: no internal flags', () => {
  const v = artistSafeReview({ id: 'r', score: 4, testimonial: 'Loved it', complaint: true, compliment: true, followUpRequired: true, needsAttention: true });
  assert.deepEqual(v, { id: 'r', score: 4, testimonial: 'Loved it' });
  assert.equal(artistSafeReview(null), null);
});

const post = {
  _id: 'p1',
  title: 'Amina\'s wedding glow',
  caption: 'Amina K — Calicut. Makeup @nihala',
  bookingId: 'b1',
  contentType: 'reel',
  mediaType: 'video',
  permalink: 'https://www.instagram.com/reel/abc/',
  igPictureUrl: 'https://cdn/ig.jpg',
  portfolioThumbUrl: 'https://res.cloudinary.com/x/ig_1.jpg',
  publishedDate: '2026-11-21T18:40:00Z',
  metrics: { likes: 120, views: 5000, reach: 4000, comments: 7, saves: 9 },
  workTags: ['bridal', 'kozhikode', '2026-11', 'main'],
  artistIds: ['me', 'asst'],
  creditSource: 'work',
};

test('her own post: everything about her own work, the kept picture first', () => {
  const v = myPostView(post);
  assert.equal(v.picture, 'https://res.cloudinary.com/x/ig_1.jpg');
  assert.equal(v.publishedDay, '2026-11-22', 'the IST day');
  assert.deepEqual([v.likes, v.views, v.title, v.bookingId], [120, 5000, 'Amina\'s wedding glow', 'b1']);
  assert.equal(myPostView({ ...post, portfolioThumbUrl: '', thumbUrl: '' }).picture, 'https://cdn/ig.jpg');
});

test('a colleague\'s post NEVER carries the client: no title, caption, booking — only the look, the artists and the likes', () => {
  const v = othersPostView(post, new Map([['me', 'Nihala'], ['asst', 'Anu']]), { myReviews: [{ artistId: 'asst', overall: 4 }] });
  const text = JSON.stringify(v);
  for (const leak of ['Amina', 'Calicut', 'b1', 'caption', 'title', 'bookingId', 'reach']) assert.equal(text.includes(leak), false, `leaks ${leak}`);
  assert.deepEqual(v.tags, ['bridal', 'kozhikode'], 'no month or brand tag');
  assert.deepEqual(v.artists, [{ id: 'me', name: 'Nihala' }, { id: 'asst', name: 'Anu' }]);
  assert.deepEqual([v.likes, v.views], [120, 5000]);
  assert.deepEqual(v.myReviews, [{ artistId: 'asst', overall: 4 }]);
  assert.deepEqual(othersPostView({ ...post, artistIds: ['gone'] }, new Map()).artists, [], 'an artist no longer there is not named');
  // the bride's name comes ONLY in the Artist Gallery's own view
  const clients = new Map([['b1', 'Amina K']]);
  assert.equal(JSON.stringify(othersPostView(post, new Map(), { clients })).includes('Amina'), false, 'Other Artists: never, even if a name is at hand');
  assert.equal(othersPostView(post, new Map(), { withWork: true, clients }).client, 'Amina K', 'the gallery: whose bride it was');
  assert.equal(othersPostView({ ...post, bookingId: null }, new Map(), { withWork: true, clients }).client, '');
});

test('the Other Artists query: published, credited, not hers; the filters', () => {
  const oid = (v) => `oid(${v})`;
  const monthRange = (m) => `range(${m})`;
  assert.deepEqual(othersFilter({ me: 'me' }, { oid, monthRange }), { $and: [{ status: 'published' }, { 'artistIds.0': { $exists: true } }, { artistIds: { $ne: 'oid(me)' } }] });
  const f = othersFilter({ me: 'me', artist: 'a2', look: 'Bridal', district: ' Kozhikode ', month: '2026-11' }, { oid, monthRange });
  assert.deepEqual(f.$and.slice(3), [{ artistIds: 'oid(a2)' }, { workTags: 'bridal' }, { workTags: 'kozhikode' }, { publishedDate: 'range(2026-11)' }]);
  assert.equal(othersFilter({}, { oid, monthRange }).$and.length, 2, 'a head (no artist of her own) sees everyone');
});

test('a photo is what its bytes say — never its name or the type the phone claims', () => {
  const pad = (b) => Buffer.concat([b, Buffer.alloc(16)]);
  assert.equal(photoTypeOf(pad(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))), 'jpg');
  assert.equal(photoTypeOf(pad(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))), 'png');
  assert.equal(photoTypeOf(pad(Buffer.from('RIFF\u0000\u0000\u0000\u0000WEBP', 'latin1'))), 'webp');
  assert.equal(photoTypeOf(pad(Buffer.from('\u0000\u0000\u0000\u0018ftypheic', 'latin1'))), 'heic');
  assert.equal(photoTypeOf(pad(Buffer.from('\u0000\u0000\u0000\u0018ftypmif1', 'latin1'))), 'heic');
  assert.equal(photoTypeOf(pad(Buffer.from('\u0000\u0000\u0000\u0018ftypisom', 'latin1'))), null, 'an mp4 video is not a photo');
  assert.equal(photoTypeOf(pad(Buffer.from('<html><script>', 'latin1'))), null);
  assert.equal(photoTypeOf(Buffer.from([0xff, 0xd8])), null, 'too short');
  assert.equal(photoTypeOf(null), null);
});

test('the filters offer only what has posts: looks in the usual order, districts by posts, months newest first — never a month or brand tag', () => {
  const f = filterFacets(
    [{ _id: 'kozhikode', n: 3 }, { _id: 'party', n: 1 }, { _id: 'bridal', n: 5 }, { _id: '2026-11', n: 6 }, { _id: 'main', n: 6 }, { _id: 'malappuram', n: 7 }, { _id: '', n: 2 }, { _id: null, n: 1 }],
    [{ _id: '2026-10', n: 2 }, { _id: '2026-11', n: 4 }, { _id: 'nonsense', n: 1 }],
  );
  assert.deepEqual(f.looks, [{ value: 'bridal', posts: 5 }, { value: 'party', posts: 1 }]);
  assert.deepEqual(f.districts, [{ value: 'malappuram', posts: 7 }, { value: 'kozhikode', posts: 3 }]);
  assert.deepEqual(f.months, [{ value: '2026-11', posts: 4 }, { value: '2026-10', posts: 2 }]);
  assert.deepEqual(filterFacets(), { looks: [], districts: [], months: [] });
});
