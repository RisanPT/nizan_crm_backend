import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../utils/shootEdits.js';

test('planEdits: the planned counts become numbered rows; extra untouched rows are cancelled, started ones never', () => {
  const p = E.planEdits({ reels: 3, stills: 1 }, []);
  assert.deepEqual(p.create.map((c) => c.title), ['Reel 1', 'Reel 2', 'Reel 3', 'Still 1']);
  const edits = [
    { _id: 'a', output: 'reels', n: 1, status: 'editing' },
    { _id: 'b', output: 'reels', n: 2, status: 'to_edit' },
    { _id: 'c', output: 'reels', n: 3, status: 'to_edit', versions: [{ url: 'x' }] },
    { _id: 'd', output: 'stills', n: 1, status: 'cancelled' },
  ];
  const q = E.planEdits({ reels: 1, stills: 1 }, edits);
  assert.deepEqual(q.cancel, ['b']); // Reel 3 has a version: kept
  assert.deepEqual(q.revive, ['d']); // Still 1 comes back rather than a second row
  assert.deepEqual(q.create, []);
  const r = E.planEdits({ reels: 0 }, [{ _id: 'a', output: 'reels', n: 1, status: 'in_review' }]);
  assert.deepEqual(r.cancel, []);
});

test('planEdits: story frames and decks have their own names; a huge count is capped', () => {
  const p = E.planEdits({ storyFrames: 2, decks: 1, stills: 500 }, []);
  assert.ok(p.create.some((c) => c.title === 'Story 2'));
  assert.ok(p.create.some((c) => c.title === 'Deck 1'));
  assert.equal(p.create.filter((c) => c.output === 'stills').length, E.MAX_EDITS_PER_OUTPUT);
});

test('pickEditor: the crew editor first, else the least-loaded editor, else nobody', () => {
  const members = [
    { id: 'm1', name: 'Asha', roleName: 'Video Editor' },
    { id: 'm2', name: 'Bilal', roleName: 'Editor' },
    { id: 'm3', name: 'Chitra', roleName: 'Content Creator' },
  ];
  assert.deepEqual(E.pickEditor({ crew: [{ memberId: 'm3', role: 'Reel editor' }], members }), { memberId: 'm3', name: 'Chitra' });
  assert.equal(E.pickEditor({ members, openCounts: new Map([['m1', 4], ['m2', 1]]) }).name, 'Bilal');
  assert.equal(E.pickEditor({ members, openCounts: new Map() }).name, 'Asha'); // a tie → by name
  assert.equal(E.pickEditor({ members: [members[2]] }), null);
  // a crew editor who left the team is skipped
  assert.equal(E.pickEditor({ crew: [{ memberId: 'gone', role: 'Editor' }], members }).name, 'Asha');
});

test('dueFor: the post-production day, else the shoot day + 3; late = open and past it', () => {
  assert.equal(E.dueFor({ shootDate: '2026-12-20', milestones: [{ key: 'post_production', date: '2026-12-22' }] }), '2026-12-22');
  assert.equal(E.dueFor({ shootDate: '2026-12-20', milestones: [] }), '2026-12-23');
  assert.equal(E.dueFor({ shootDate: '2026-12-20', milestones: [{ key: 'post_production', date: '2026-12-01' }] }), '2026-12-23');
  assert.equal(E.isLate({ status: 'editing', dueDate: '2026-12-16' }, '2026-12-17'), true);
  assert.equal(E.isLate({ status: 'approved', dueDate: '2026-12-16' }, '2026-12-17'), false);
});

test('nextStatus: the editor works it, a reviewer decides, never on their own edit', () => {
  const edit = { status: 'to_edit', editorMemberId: 'ed' };
  const editor = { memberId: 'ed', reviewer: false };
  const cd = { memberId: 'cd', reviewer: true };
  const other = { memberId: 'x', reviewer: false };
  assert.equal(E.nextStatus(edit, 'start', editor).status, 'editing');
  assert.equal(E.nextStatus(edit, 'start', other).code, 403);
  assert.equal(E.nextStatus({ ...edit, status: 'editing' }, 'version', editor).status, 'in_review');
  assert.equal(E.nextStatus({ ...edit, status: 'in_review' }, 'approve', editor).code, 403);
  assert.equal(E.nextStatus({ ...edit, status: 'in_review' }, 'approve', cd).status, 'approved');
  assert.equal(E.nextStatus({ ...edit, status: 'in_review' }, 'send_back', cd).status, 'changes');
  // a reviewer who is also its editor
  assert.equal(E.nextStatus({ ...edit, status: 'in_review', editorMemberId: 'cd' }, 'approve', cd).code, 403);
  assert.equal(E.nextStatus({ ...edit, status: 'editing' }, 'approve', cd).ok, false);
  assert.equal(E.nextStatus({ ...edit, status: 'approved' }, 'version', editor).ok, false);
  assert.equal(E.nextStatus({ ...edit, status: 'approved' }, 'reopen', cd).status, 'changes');
  assert.equal(E.nextStatus({ ...edit, status: 'cancelled' }, 'start', cd).ok, false);
});

test('cleanSendBack needs a reason and a note; cleanVersionLink takes Dropbox / Drive only', () => {
  assert.equal(E.cleanSendBack({ reasons: [], note: 'cut the intro' }).ok, false);
  assert.equal(E.cleanSendBack({ reasons: ['editing'], note: 'no' }).ok, false);
  assert.deepEqual(E.cleanSendBack({ reasons: ['editing', 'nope', 'editing'], note: 'Cut the intro shorter' }).value.reasons, ['editing']);
  assert.equal(E.cleanVersionLink({ url: 'https://www.dropbox.com/scl/fi/abc/Reel%201.mp4?rlkey=x&dl=0' }).value.fileName, 'Reel 1.mp4');
  assert.equal(E.cleanVersionLink({ url: 'https://drive.google.com/file/d/1/view' }).ok, true);
  assert.equal(E.cleanVersionLink({ url: 'https://example.com/a.mp4' }).ok, false);
  assert.equal(E.cleanVersionLink({ url: 'http://www.dropbox.com/a' }).ok, false);
  assert.equal(E.cleanVersionLink({ url: 'not a link' }).ok, false);
});

test('cleanEditPatch: only what is sent; the brief is trimmed', () => {
  assert.deepEqual(E.cleanEditPatch({ dueDate: '2026-12-30' }).value, { dueDate: '2026-12-30' });
  assert.equal(E.cleanEditPatch({ dueDate: '30-12-2026' }).ok, false);
  const b = E.cleanEditPatch({ brief: { notes: ' tight cut ', frameKeys: ['a', 'a', ''] } }).value.brief;
  assert.equal(b.notes, 'tight cut');
  assert.deepEqual(b.frameKeys, ['a']);
});

test('editsSummary and assetForEdit', () => {
  const s = E.editsSummary(
    [
      { status: 'approved' },
      { status: 'in_review', dueDate: '2026-12-01' },
      { status: 'to_edit' },
      { status: 'cancelled' },
    ],
    '2026-12-17',
  );
  assert.deepEqual(s, { total: 3, approved: 1, inReview: 1, open: 2, late: 1, started: 2 });
  const a = E.assetForEdit({ output: 'storyFrames', title: 'Story 1' }, { _id: 'sh', title: 'Bride', brand: 'kerala' }, { url: 'https://x' });
  assert.equal(a.kind, 'still');
  assert.deepEqual(a.tags, ['story']);
  assert.equal(a.brand, 'kerala');
  assert.equal(a.stage, 'approved');
  assert.equal(a.isFinal, true);
});

// ── audit fixes 2026-12-17 (CP-1 / CP-2 / CP-5) ─────────────────────────────────────────────────────────────────────────────
test('planEdits: outputs already delivered without an edit are not made again; makeNew=false only tidies (CP-1 / CP-2)', () => {
  const p = E.planEdits({ reels: 3 }, [], { delivered: { reels: 2 } });
  assert.deepEqual(p.create.map((c) => c.title), ['Reel 3']);
  const q = E.planEdits({ reels: 3 }, [], { makeNew: false });
  assert.equal(q.create.length, 0);
});

test('nextStatus: nobody approves the version they sent; a reviewer cancels an edit (CP-5)', () => {
  const edit = { status: 'in_review', editorMemberId: 'm1', versions: [{ url: 'https://x', by: 'u1' }] };
  const own = E.nextStatus(edit, 'approve', { memberId: 'm9', userId: 'u1', reviewer: true });
  assert.equal(own.ok, false);
  assert.equal(own.code, 403);
  assert.equal(E.nextStatus(edit, 'approve', { memberId: 'm9', userId: 'u2', reviewer: true }).ok, true);
  assert.equal(E.nextStatus({ status: 'to_edit', versions: [] }, 'cancel', { userId: 'u2', reviewer: true }).status, 'cancelled');
  assert.equal(E.nextStatus({ status: 'to_edit', versions: [] }, 'cancel', { userId: 'u2', reviewer: false }).ok, false);
  assert.equal(E.nextStatus({ status: 'approved', versions: [] }, 'cancel', { userId: 'u2', reviewer: true }).ok, false);
});
