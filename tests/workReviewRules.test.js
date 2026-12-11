// Pure unit tests: node --test tests/workReviewRules.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanReviewInput, peerReviewRefusal, headReviewRefusal, visibleReviews, areaAverages, REVIEW_KINDS } from '../utils/workReviewRules.js';

const work = {
  selectedDates: ['2026-11-20'],
  assignedStaff: [
    { employeeId: 'me', artistName: 'Nihala', roleType: 'artist' },
    { employeeId: 'drv', artistName: 'Ravi', roleType: 'driver' },
  ],
};

test('an artist does not review her own work: the kinds are the colleagues\' and the head\'s', () => {
  assert.deepEqual(REVIEW_KINDS, ['peer', 'head']);
});

test('a review: overall 1–5 needed, the other areas optional, text kept short', () => {
  const ok = cleanReviewInput({ ratings: { overall: 4, eyes: 5, lips: '3', hair: 0, base: null }, wentWell: '  Clean base ', improve: '' });
  assert.deepEqual(ok, { ok: true, value: { ratings: { overall: 4, eyes: 5, lips: 3 }, wentWell: 'Clean base', improve: '' } });
  assert.match(cleanReviewInput({ ratings: { eyes: 5 } }).message, /overall/);
  assert.match(cleanReviewInput({ ratings: { overall: 6 } }).message, /1 to 5/);
  assert.match(cleanReviewInput({ ratings: { overall: 2.5 } }).message, /1 to 5/);
  assert.match(cleanReviewInput({ ratings: { overall: 4 }, wentWell: 'x'.repeat(1001) }).message, /1000/);
  assert.match(cleanReviewInput({ ratings: { overall: 4 }, improve: { $gt: '' } }).message, /must be text/);
  assert.equal(cleanReviewInput(null).ok, false);
});

test('peer: a colleague\'s published post she is not credited on — never her own', () => {
  const post = { status: 'published', artistIds: ['a1', 'a2'] };
  assert.equal(peerReviewRefusal({ post, employeeId: 'me', artistId: 'a1' }), null);
  assert.equal(peerReviewRefusal({ post: { ...post, artistIds: ['a1', 'me'] }, employeeId: 'me', artistId: 'a1' }).status, 403, 'she is on it');
  assert.equal(peerReviewRefusal({ post: { ...post, artistIds: ['me'] }, employeeId: 'me', artistId: 'me' }).status, 403);
  assert.equal(peerReviewRefusal({ post, employeeId: 'me', artistId: 'x' }).status, 404, 'that artist is not on the post');
  assert.equal(peerReviewRefusal({ post: { ...post, status: 'scheduled' }, employeeId: 'me', artistId: 'a1' }).status, 404);
  assert.equal(peerReviewRefusal({ post: null, employeeId: 'me', artistId: 'a1' }).status, 404);
});

test('head: the Artist Head / Creative Director / management, about an artist on the work — not themselves', () => {
  assert.equal(headReviewRefusal({ user: { role: 'artist_head' }, booking: work, artistId: 'me' }), null);
  assert.equal(headReviewRefusal({ user: { role: 'artist', creativeDirector: true, employeeId: 'cd' }, booking: work, artistId: 'me' }), null);
  assert.equal(headReviewRefusal({ user: { role: 'artist' }, booking: work, artistId: 'me' }).status, 403);
  assert.equal(headReviewRefusal({ user: { role: 'crm' }, booking: work, artistId: 'me' }).status, 403);
  assert.equal(headReviewRefusal({ user: { role: 'admin' }, booking: work, artistId: 'drv' }).status, 404, 'the driver is not reviewed');
  assert.equal(headReviewRefusal({ user: { role: 'artist', artistHead: true, employeeId: 'me' }, booking: work, artistId: 'me' }).status, 403, 'a head on the work does not review herself');
});

test('who sees what: an artist NEVER sees what colleagues wrote of her', () => {
  const reviews = [
    { kind: 'head', artistId: 'me', byEmployee: 'h' },
    { kind: 'peer', artistId: 'me', byEmployee: 'colleague' },
    { kind: 'peer', artistId: 'colleague', byEmployee: 'me' },
  ];
  const mine = visibleReviews(reviews, { viewer: { role: 'artist', employeeId: 'me' }, artistId: 'me' });
  assert.deepEqual(mine.map((r) => `${r.kind}:${r.artistId}:${r.byEmployee}`), ['head:me:h', 'peer:colleague:me']);
  assert.equal(visibleReviews(reviews, { viewer: { role: 'artist_head' }, artistId: 'me' }).length, 3, 'the head sees all');
  assert.equal(visibleReviews(reviews, { viewer: { role: 'artist', creativeDirector: true }, artistId: 'me' }).length, 3);
  assert.deepEqual(visibleReviews(reviews, { viewer: { role: 'artist', employeeId: 'me' }, artistId: 'colleague' }).map((r) => r.kind), ['peer'], 'of a colleague: only what she wrote');
  assert.deepEqual(visibleReviews(reviews, { viewer: { role: 'artist' }, artistId: '' }), [], 'no employee, nothing');
});

test('averages per area', () => {
  const a = areaAverages([{ ratings: { overall: 4, eyes: 5 } }, { ratings: { overall: 5 } }, { ratings: { overall: 3, eyes: 4 } }]);
  assert.deepEqual([a.overall, a.eyes, a.lips], [4, 4.5, null]);
  assert.deepEqual(areaAverages([]).overall, null);
});
