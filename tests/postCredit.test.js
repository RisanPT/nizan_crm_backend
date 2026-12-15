// Pure unit tests: node --test tests/postCredit.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { creditOf, manualCredit, creditChanged, workIdOfPost, mediaTypeOf, pictureOf, MAX_CREDITED } from '../utils/postCredit.js';

const work = {
  _id: 'b1',
  service: 'Bridal Makeup',
  district: 'Kozhikode',
  selectedDates: ['2026-11-21'],
  assignedStaff: [
    { employeeId: 'lead', artistName: 'Nihala', roleType: 'artist', role: 'Lead Artist' },
    { employeeId: 'drv', artistName: 'Ravi', roleType: 'driver' },
    { artistName: 'Name only', roleType: 'artist' },
  ],
  bookingItems: [{ service: 'Reception Look', assignedStaff: [{ employeeId: 'asst', artistName: 'Anu', roleType: 'assistant' }] }],
};
const handles = new Map([['nihala.makeover', 'lead'], ['hair_by_anu', 'asst'], ['someone', 'other']]);
const post = (over = {}) => ({ title: 'Bride glow', caption: '', brand: 'main', publishedDate: '2026-11-22T10:00:00Z', creditSource: '', ...over });

test('1. a post on a WORK is credited to that work\'s artists — the booking and its packages, never the driver', () => {
  const c = creditOf(post({ caption: 'Makeup @someone' }), { work, artistsByHandle: handles });
  assert.equal(c.creditSource, 'work');
  assert.equal(c.bookingId, 'b1');
  assert.deepEqual(c.artistIds, ['lead', 'asst'], 'the driver and a name with no employee are left out; the work wins over the caption');
  assert.deepEqual(c.workTags, ['bridal', 'reception', 'kozhikode', '2026-11', 'main'], 'tagged from the work: looks, district, the WORK\'s month, brand');
});

test('2. else the @handles in the caption that are artists\' — unknown handles ignored', () => {
  const c = creditOf(post({ caption: 'Glow ✨ Makeup: @Nihala.Makeover · hair @hair_by_anu · venue @grand_hotel', hashtags: ['#bridal'] }), { artistsByHandle: handles });
  assert.equal(c.creditSource, 'caption');
  assert.equal(c.bookingId, null);
  assert.deepEqual(c.artistIds, ['lead', 'asst']);
  assert.deepEqual(c.workTags, ['bridal', '2026-11', 'main'], 'its own words (title, hashtags), month and brand');
});

test('a work whose artists have no employee record falls back to the caption, keeping the work', () => {
  const nameOnly = { _id: 'b2', service: 'Party', assignedStaff: [{ artistName: 'Guest artist', roleType: 'artist' }] };
  const c = creditOf(post({ caption: '@nihala.makeover' }), { work: nameOnly, artistsByHandle: handles });
  assert.deepEqual([c.creditSource, c.bookingId, c.artistIds], ['caption', 'b2', ['lead']]);
});

test('nobody: no work, no known handle', () => {
  assert.deepEqual(creditOf(post({ caption: '@grand_hotel' }), { artistsByHandle: handles }), { bookingId: null, artistIds: [], credits: [], creditSource: '', workTags: [] });
  assert.deepEqual(creditOf(post(), {}).artistIds, []);
});

test('3. Marketing\'s own credit is NEVER changed by the automatic credit', () => {
  assert.equal(creditOf(post({ creditSource: 'manual', artistIds: ['x'] }), { work, artistsByHandle: handles }), null);
  assert.equal(creditChanged(post({ creditSource: 'manual' }), null), false);
});

test('Marketing picks a work → its artists; picks artists → exactly those', () => {
  assert.deepEqual(manualCredit(post(), { work }).artistIds, ['lead', 'asst']);
  const c = manualCredit(post(), { work, artistIds: ['asst', { _id: 'other' }, 'asst'] });
  assert.deepEqual([c.creditSource, c.bookingId, c.artistIds], ['manual', 'b1', ['asst', 'other']]);
  assert.deepEqual(manualCredit(post(), { artistIds: [] }), { bookingId: null, artistIds: [], credits: [], creditSource: 'manual', workTags: ['bridal', '2026-11', 'main'] }, '"credit nobody" is a choice too');
  assert.equal(manualCredit(post(), { artistIds: Array.from({ length: 20 }, (_, i) => `a${i}`) }).artistIds.length, MAX_CREDITED);
});

test('the work behind a post: its asset\'s booking, that asset\'s shoot, else the post\'s own shoot', () => {
  const assets = new Map([['a1', { bookingId: 'b1' }], ['a2', { shootId: 's1' }], ['a3', {}]]);
  const shoots = new Map([['s1', 'b7'], ['s2', 'b8']]);
  assert.equal(workIdOfPost({ assetId: 'a1', shootId: 's2' }, { assets, shoots }), 'b1');
  assert.equal(workIdOfPost({ assetId: 'a2' }, { assets, shoots }), 'b7');
  assert.equal(workIdOfPost({ assetId: 'a3', shootId: 's2' }, { assets, shoots }), 'b8');
  assert.equal(workIdOfPost({ shootId: 's9' }, { assets, shoots }), '');
  assert.equal(workIdOfPost({}, {}), '');
});

test('creditChanged: only a real change is written', () => {
  const now = { bookingId: 'b1', artistIds: ['lead'], creditSource: 'work', workTags: ['bridal'] };
  assert.equal(creditChanged({ ...now, artistIds: [{ toString: () => 'lead' }] }, now), false);
  assert.equal(creditChanged({ ...now, artistIds: [] }, now), true);
  assert.equal(creditChanged({ ...now, creditSource: '' }, now), true);
  assert.equal(creditChanged({ ...now, bookingId: null }, now), true);
  assert.equal(creditChanged({ ...now, workTags: [] }, now), true);
});

test('Instagram\'s picture and kind: a video\'s cover, else the image; only https', () => {
  assert.equal(pictureOf({ media_type: 'VIDEO', thumbnail_url: 'https://cdn/x.jpg', media_url: 'https://cdn/x.mp4' }), 'https://cdn/x.jpg');
  assert.equal(pictureOf({ media_type: 'VIDEO', media_url: 'https://cdn/x.mp4' }), '', 'never the video file');
  assert.equal(pictureOf({ media_type: 'IMAGE', media_url: 'https://cdn/y.jpg' }), 'https://cdn/y.jpg');
  assert.equal(pictureOf({ media_type: 'CAROUSEL_ALBUM', media_url: 'https://cdn/z.jpg' }), 'https://cdn/z.jpg');
  assert.equal(pictureOf({ media_type: 'IMAGE', media_url: 'http://cdn/y.jpg' }), '');
  assert.equal(pictureOf({}), '');
  assert.deepEqual(['IMAGE', 'VIDEO', 'CAROUSEL_ALBUM', 'X', undefined].map((t) => mediaTypeOf({ media_type: t })), ['image', 'video', 'carousel', '', '']);
});

test('who did which part: the work team\'s guessed parts; a tagged artist "" until her skill says; picked credits decide the artists', () => {
  const A = 'a'.repeat(24);
  const B = 'b'.repeat(24);
  const work = { _id: 'w'.repeat(24), assignedStaff: [{ employeeId: A, artistName: 'Nihala', roleType: 'lead' }, { employeeId: B, artistName: 'Sana', roleType: 'assistant', role: 'Hair' }] };
  assert.deepEqual(creditOf(post(), { work }).credits, [{ employeeId: A, part: 'makeup' }, { employeeId: B, part: 'hair' }]);
  const tagged = creditOf(post({ caption: 'Bride by @sana' }), { artistsByHandle: new Map([['sana', B]]), skillsById: new Map([[B, ['draping']]]) });
  assert.deepEqual(tagged.credits, [{ employeeId: B, part: 'draping' }]);
  const picked = manualCredit(post(), { work, credits: [{ employeeId: B, part: 'draping' }] });
  assert.deepEqual([picked.artistIds, picked.credits], [[B], [{ employeeId: B, part: 'draping' }]]);
  assert.deepEqual(manualCredit(post(), { work, artistIds: [B] }).credits, [{ employeeId: B, part: 'hair' }], 'artists picked: their guessed parts');
  // a part changing is a change to write
  assert.equal(creditChanged({ artistIds: [A], creditSource: 'work', workTags: [], credits: [{ employeeId: A, part: '' }] }, { bookingId: null, artistIds: [A], creditSource: 'work', workTags: [], credits: [{ employeeId: A, part: 'makeup' }] }), true);
});
