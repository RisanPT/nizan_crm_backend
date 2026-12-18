import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shootCaption, resultsOf, costFigures, editorStats, contentTypeOfAsset } from '../utils/shootPosting.js';

test('caption: title, collab talent tagged, models only when allowed, crew credits, hashtags — never the bride', () => {
  const c = shootCaption({
    title: 'Royal Kerala bride',
    crew: [{ name: 'Ravi', handle: '@ravi.shoots', role: 'Photographer' }, { name: 'Asha', handle: '', role: 'Video Editor' }, { name: 'Meera', handle: 'https://instagram.com/meera.mua/', role: 'Makeup artist' }],
    talent: [{ name: 'Star', handle: '@star', kind: 'celebrity' }, { name: 'Riya', handle: '@riya', kind: 'model', mayTag: true }, { name: 'Nisha', handle: '@nisha', kind: 'model', mayTag: false }, { name: 'Amina', kind: 'bride' }],
    hashtags: ['#bridal', '#kerala'],
  });
  assert.equal(c, '✨ Royal Kerala bride ✨\n\nWith @star\nModel: @riya\nMakeup & styling @meera.mua · Shot by @ravi.shoots · Edited by Asha\n\n#bridal #kerala');
  assert.ok(!c.includes('Amina'));
  assert.ok(!c.includes('nisha'));
  assert.equal(shootCaption({}), '');
});

test('results add up published posts only; cost per output and per 1,000 views', () => {
  const r = resultsOf([{ status: 'published', metrics: { views: 1000, reach: 800, saves: 20 } }, { status: 'published', metrics: { views: 500 } }, { status: 'cancelled', metrics: { views: 9999 } }]);
  assert.deepEqual(r, { posts: 2, views: 1500, reach: 800, saves: 20, likes: 0, comments: 0, shares: 0 });
  assert.deepEqual(costFigures({ cost: 30000, outputs: 6, views: 1500 }), { costPerOutput: 5000, costPer1kViews: 20000 });
  assert.deepEqual(costFigures({ cost: 0, outputs: 6, views: 10 }), { costPerOutput: null, costPer1kViews: null });
});

test('editor stats: on time, first time, versions, days from the shoot', () => {
  const day = (d) => new Date(`${d}T06:00:00Z`);
  const s = editorStats(
    [
      { editorMemberId: 'a', editorName: 'Asha', shootId: 's1', status: 'approved', dueDate: '2026-12-10', approvedAt: day('2026-12-09'), versions: [{}], reviews: [{ action: 'approve' }] },
      { editorMemberId: 'a', editorName: 'Asha', shootId: 's1', status: 'approved', dueDate: '2026-12-10', approvedAt: day('2026-12-12'), versions: [{}, {}, {}], reviews: [{ action: 'send_back' }, { action: 'approve' }] },
      { editorMemberId: 'a', editorName: 'Asha', shootId: 's1', status: 'editing', dueDate: '2026-12-10' },
      { editorMemberId: 'b', editorName: 'Bilal', shootId: 's1', status: 'in_review' },
      { editorMemberId: null, status: 'to_edit' },
    ],
    new Map([['s1', '2026-12-05']]),
  );
  assert.deepEqual(s[0], { memberId: 'a', name: 'Asha', approved: 2, open: 1, onTimePct: 50, firstTimePct: 50, avgVersions: 2, avgDays: 5.5 });
  assert.deepEqual(s[1], { memberId: 'b', name: 'Bilal', approved: 0, open: 1, onTimePct: null, firstTimePct: null, avgVersions: null, avgDays: null });
});

test('a post made from an output takes its format', () => {
  assert.equal(contentTypeOfAsset({ kind: 'reel' }), 'reel');
  assert.equal(contentTypeOfAsset({ kind: 'still', tags: ['story'] }), 'story');
  assert.equal(contentTypeOfAsset({ kind: 'still', media: 'image' }), 'post');
  assert.equal(contentTypeOfAsset({ kind: 'film', media: 'video' }), 'video');
  assert.equal(contentTypeOfAsset({ kind: 'carousel' }), 'carousel');
});
