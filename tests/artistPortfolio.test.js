// Pure unit tests: node --test tests/artistPortfolio.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { monthDays, isPortfolioWork, myWorkDays, photosDue, artistSafeReview, myPostView, othersPostView, othersFilter, filterFacets, withoutDropboxLinks } from '../utils/artistPortfolio.js';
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

test('a colleague\'s post carries its artists\' profile photos for the player\'s avatar — only theirs, only ones that exist', () => {
  const names = new Map([['me', 'Nihala'], ['asst', 'Anu']]);
  const photos = new Map([['me', 'https://api/api/artist-portfolio/photos/abc'], ['asst', ''], ['other', 'https://x/y.jpg']]);
  assert.deepEqual(othersPostView(post, names, { photos }).photos, { me: 'https://api/api/artist-portfolio/photos/abc' }, 'no empty photo, nobody else');
  assert.deepEqual(othersPostView(post, names).photos, {}, 'none given: none');
  assert.deepEqual(othersPostView(post, new Map([['asst', 'Anu']]), { photos }).photos, {}, 'an artist no longer there: no photo either');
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
  assert.deepEqual(filterFacets(), { looks: [], districts: [], months: [], skills: [] });
  // the skills: the parts with works credited, in order ('' = part not set is not one)
  assert.deepEqual(filterFacets([], [], [{ _id: 'draping', n: 2 }, { _id: '', n: 9 }, { _id: 'makeup', n: 5 }]).skills, [
    { value: 'makeup', label: 'Makeup', posts: 5 },
    { value: 'draping', label: 'Saree draping', posts: 2 },
  ]);
});

test('who did which part: a post names each person and her part; her own view says her part; the filter finds her hair works', () => {
  const A = 'a'.repeat(24);
  const B = 'b'.repeat(24);
  const post = { _id: 'p1', artistIds: [A, B], credits: [{ employeeId: A, part: 'makeup' }, { employeeId: B, part: '' }] };
  const names = new Map([[A, 'Nihala'], [B, 'Sana']]);
  assert.deepEqual(othersPostView(post, names).credits, [{ id: A, name: 'Nihala', part: 'makeup' }, { id: B, name: 'Sana', part: '' }]);
  assert.deepEqual(othersPostView(post, names, { skills: new Map([[B, ['hair']]]) }).credits[1].part, 'hair', 'a part not set: her one skill');
  assert.deepEqual(myPostView(post, { me: A }).myParts, ['makeup']);
  assert.deepEqual(myPostView(post, { me: B }).myParts, [], 'part not set: no chip');
  assert.deepEqual(myPostView(post).myParts, []);
  const oid = (x) => `oid(${x})`;
  const f = othersFilter({ artist: B, part: 'hair' }, { oid, monthRange: () => null });
  assert.deepEqual(f.$and.at(-1), { credits: { $elemMatch: { employeeId: `oid(${B})`, part: 'hair' } } });
  assert.deepEqual(othersFilter({ part: 'draping' }, { oid, monthRange: () => null }).$and.at(-1), { 'credits.part': 'draping' });
  assert.equal(othersFilter({ part: 'nails' }, { oid, monthRange: () => null }).$and.length, 2, 'not a part: ignored');
});

test('protected viewers: every Dropbox work goes out without its link, however deep; Instagram\'s stay; nothing else changes', () => {
  const when = new Date('2026-12-09T00:00:00Z');
  const body = {
    page: 1,
    posts: [
      { id: 'd1', source: 'dropbox', permalink: 'https://www.dropbox.com/scl/fi/a/x.mp4?rlkey=k', fileName: 'x.mp4' },
      { id: 'i1', source: 'instagram', permalink: 'https://www.instagram.com/reel/i1/' },
    ],
    stream: '/marketing/media/stream/t',
    item: { id: 'd2', source: 'dropbox', link: 'https://www.dropbox.com/scl/fi/b/y.mp4?rlkey=k', work: { day: '2026-12-01' } },
    taking: [{ work: { id: 'd3', source: 'dropbox', link: 'https://www.dropbox.com/x', permalink: 'https://www.dropbox.com/x' } }],
    at: when,
  };
  const out = withoutDropboxLinks(body);
  assert.deepEqual([out.posts[0].permalink, out.posts[0].fileName, out.posts[1].permalink], ['', 'x.mp4', 'https://www.instagram.com/reel/i1/']);
  assert.deepEqual([out.item.link, out.item.work.day, out.taking[0].work.link, out.taking[0].work.permalink], ['', '2026-12-01', '', '']);
  assert.equal(out.stream, '/marketing/media/stream/t', 'the play address stays');
  assert.equal(out.at, when, 'a date as it is');
  assert.equal(body.posts[0].permalink, 'https://www.dropbox.com/scl/fi/a/x.mp4?rlkey=k', 'the input is not changed');
  assert.deepEqual([withoutDropboxLinks(null), withoutDropboxLinks('x'), withoutDropboxLinks(3)], [null, 'x', 3]);
  assert.equal('link' in withoutDropboxLinks({ source: 'dropbox', permalink: 'p' }), false, 'no field added');
});


test('a colleague\'s work: its file name (it may carry the bride\'s) goes only to the gallery\'s own view; a Dropbox picture is never handed to a protected viewer', () => {
  const names = new Map([['e1', 'Nihala']]);
  const p = { _id: 'p1', source: 'dropbox', mediaType: 'image', fileName: 'Anjali_bridal_0412.jpg', title: 'Reel', bookingId: 'b1', artistIds: ['e1'], workTags: [] };
  assert.equal('fileName' in othersPostView(p, names), false, 'Other Artists');
  assert.equal(othersPostView(p, names, { withWork: true, clients: new Map() }).fileName, 'Anjali_bridal_0412.jpg', 'the Creative Director\'s gallery');
  const raw = 'https://www.dropbox.com/scl/fi/a/Anjali.jpg?rlkey=k&raw=1';
  const out = withoutDropboxLinks({ posts: [{ source: 'dropbox', picture: raw }, { source: 'dropbox', picture: 'https://res.cloudinary.com/x/t.jpg' }, { source: 'instagram', picture: 'https://scontent.cdninstagram.com/p.jpg' }] });
  assert.deepEqual(out.posts.map((x) => x.picture), ['', 'https://res.cloudinary.com/x/t.jpg', 'https://scontent.cdninstagram.com/p.jpg']);
});

test('the work day\'s shared Dropbox folder link (it also holds the videos waiting for the Creative Director) never reaches a protected viewer; her own pasted link and the 4-hour file links stay', () => {
  const body = {
    links: [
      { url: 'https://www.dropbox.com/scl/fo/abc/folder?rlkey=k&dl=0', source: 'dropbox', label: 'Dropbox folder' },
      { url: 'https://drive.google.com/drive/folders/x', source: 'artist', label: 'My clips' },
    ],
    files: [{ name: 'clip.mp4', url: 'https://dl.dropboxusercontent.com/apitl/1/x' }],
  };
  const out = withoutDropboxLinks(body);
  assert.deepEqual(out.links.map((l) => l.url), ['', 'https://drive.google.com/drive/folders/x']);
  assert.equal(out.files[0].url, 'https://dl.dropboxusercontent.com/apitl/1/x', 'not a source: dropbox object');
  assert.equal(body.links[0].url.startsWith('https://www.dropbox.com/'), true, 'the input is not changed');
});
