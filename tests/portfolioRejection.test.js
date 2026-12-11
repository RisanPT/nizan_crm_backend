import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanRejection, cleanNote, checkDecision, resubmitRefusal, rejectionView, reasonsText, hideRejectedFilter, isRejectedPost, isOpenRejection,
  REJECTION_REASONS, MAX_REJECTION_NOTE,
} from '../utils/portfolioRejection.js';

test('a rejection needs a known reason; "Something else" needs a note; the reasons come back in the list\'s order, once', () => {
  assert.equal(cleanRejection({}).ok, false);
  assert.match(cleanRejection({ reasons: [] }).message, /at least one reason/);
  assert.match(cleanRejection({ reasons: ['photos_unclear', 'nope'] }).message, /Not a reason: nope/);
  assert.match(cleanRejection({ reasons: ['other'] }).message, /needs a note/);
  assert.match(cleanRejection({ reasons: ['other'], note: ' x ' }).message, /needs a note/);
  assert.deepEqual(cleanRejection({ reasons: ['other'], note: 'Wrong bride' }).value, { reasons: ['other'], note: 'Wrong bride' });
  assert.deepEqual(cleanRejection({ reasons: ['look_finish', 'photos_unclear', 'look_finish'], note: '  Dark  ' }).value, { reasons: ['photos_unclear', 'look_finish'], note: 'Dark' });
  assert.deepEqual(cleanRejection({ reasons: 'photos_missing' }).value, { reasons: ['photos_missing'], note: '' }, 'one reason as text');
  assert.match(cleanRejection({ reasons: ['photos_unclear'], note: 5 }).message, /must be text/);
  assert.match(cleanRejection({ reasons: ['photos_unclear'], note: 'x'.repeat(MAX_REJECTION_NOTE + 1) }).message, /500 characters/);
  assert.equal(cleanRejection(null).ok, false);
});

test('reject from nothing, from accepted or from "sent again"; never twice while it waits for the artist; accept only an open one', () => {
  assert.equal(checkDecision({ current: null, decision: 'reject' }).ok, true);
  assert.equal(checkDecision({ current: { state: 'accepted' }, decision: 'reject' }).ok, true);
  assert.equal(checkDecision({ current: { state: 'resubmitted' }, decision: 'reject' }).ok, true, 'the next round');
  assert.deepEqual([checkDecision({ current: { state: 'rejected' }, decision: 'reject' }).status], [409]);
  assert.equal(checkDecision({ current: { state: 'rejected' }, decision: 'accept' }).ok, true, 'the head changes their mind');
  assert.equal(checkDecision({ current: { state: 'resubmitted' }, decision: 'accept' }).ok, true);
  assert.equal(checkDecision({ current: { state: 'accepted' }, decision: 'accept' }).status, 409);
  assert.equal(checkDecision({ current: null, decision: 'accept' }).status, 409);
  assert.equal(checkDecision({ current: null, decision: 'approve' }).status, 400);
});

test('she sends it again only when rejected — with new files, or saying what she changed', () => {
  assert.equal(resubmitRefusal({ current: null }).status, 409);
  assert.equal(resubmitRefusal({ current: { state: 'accepted' } }).status, 409);
  assert.match(resubmitRefusal({ current: { state: 'resubmitted' } }).message, /already/);
  assert.match(resubmitRefusal({ current: { state: 'rejected' } }).message, /Add the better photos first/);
  assert.equal(resubmitRefusal({ current: { state: 'rejected' }, note: 'redo' }).status, 400, 'too short to say anything');
  assert.equal(resubmitRefusal({ current: { state: 'rejected' }, note: 'Retook in daylight' }), null);
  assert.equal(resubmitRefusal({ current: { state: 'rejected' }, changedSince: true }), null, 'new photos are enough');
  assert.match(resubmitRefusal({ current: { state: 'rejected' }, changedSince: true, note: 'y'.repeat(501) }).message, /500/);
  assert.equal(cleanNote(undefined).value, '');
  assert.equal(cleanNote(['x']).ok, false);
});

test('the view: reasons in words, open or not, the history newest first', () => {
  assert.equal(rejectionView(null), null);
  const at = new Date('2026-12-07T05:00:00Z');
  const v = rejectionView({
    state: 'resubmitted',
    reasons: ['photos_unclear', 'other'],
    note: 'Too dark',
    rejectedByName: 'Hasna',
    rejectedAt: at,
    round: 2,
    resubmittedAt: at,
    resubmitNote: 'Retook',
    history: [
      { at, action: 'rejected', byName: 'Hasna', reasons: ['photos_unclear'] },
      { at, action: 'resubmitted', byName: 'Nihala', note: 'Retook' },
    ],
  });
  assert.equal(v.open, true);
  assert.equal(v.label, 'Sent again — waiting for a check');
  assert.deepEqual(v.reasons.map((r) => r.label), ['Photos blurry, dark or badly lit', 'Something else']);
  assert.deepEqual(v.history.map((h) => h.label), ['Sent again', 'Rejected']);
  assert.deepEqual(v.history[1].reasons, ['Photos blurry, dark or badly lit']);
  assert.equal(rejectionView({ state: 'accepted' }).open, false);
  assert.equal(isOpenRejection({ state: 'rejected' }), true);
  assert.equal(isOpenRejection({ state: 'accepted' }), false);
  assert.equal(reasonsText(['photos_missing', 'wrong_files']), 'Not enough photos or angles; Wrong or mixed-up files');
  assert.equal(REJECTION_REASONS.length, 5);
});

test('an open rejection leaves out that artist\'s finished work of that booking — not her other works, not a colleague\'s', () => {
  assert.equal(hideRejectedFilter([]), null);
  assert.equal(hideRejectedFilter(null), null);
  const open = [{ bookingId: 'b1', artistId: 'a1' }, { bookingId: 'b2', artistId: 'a2' }];
  assert.deepEqual(hideRejectedFilter(open), { $nor: [{ bookingId: 'b1', artistIds: 'a1' }, { bookingId: 'b2', artistIds: 'a2' }] });
  assert.equal(isRejectedPost({ bookingId: 'b1', artistIds: ['a1', 'a9'] }, open), true, 'a post she shares with an assistant');
  assert.equal(isRejectedPost({ bookingId: 'b1', artistIds: ['a9'] }, open), false, 'the assistant\'s own post of that work');
  assert.equal(isRejectedPost({ bookingId: 'b3', artistIds: ['a1'] }, open), false, 'her other work');
  assert.equal(isRejectedPost({ bookingId: null, artistIds: ['a1'] }, open), false, 'a studio post on no work');
});

test('one photo / video: Approved (nothing said) or Rejected with its own reasons — for training', async () => {
  const { cleanOutcome, itemRejectionView, itemReasonsText, ITEM_REJECTION_REASONS } = await import('../utils/portfolioRejection.js');
  assert.deepEqual(cleanOutcome({}).value, { rejected: false, reasons: [], note: '' });
  assert.deepEqual(cleanOutcome({ outcome: 'approved', reasons: ['quality'] }).value, { rejected: false, reasons: [], note: '' }, 'reasons only with a rejection');
  assert.match(cleanOutcome({ outcome: 'rejected' }).message, /at least one reason/);
  assert.match(cleanOutcome({ outcome: 'rejected', reasons: ['photos_unclear'] }).message, /Not a reason/, 'a whole work\'s reason is not one of these');
  assert.deepEqual(cleanOutcome({ outcome: 'rejected', reasons: ['editing', 'look_finish'], note: ' Music too loud ' }).value, { rejected: true, reasons: ['look_finish', 'editing'], note: 'Music too loud' });
  assert.match(cleanOutcome({ outcome: 'rejected', reasons: ['other'] }).message, /needs a note/);
  assert.equal(cleanOutcome({ outcome: 'maybe' }).ok, false);
  assert.equal(itemRejectionView({ status: 'published', rejection: { reasons: ['quality'] } }), null);
  const v = itemRejectionView({ status: 'rejected', rejection: { reasons: ['quality', 'angles'], note: 'Dark', byName: 'Cyra', at: new Date('2026-12-07T05:00:00Z') } });
  assert.deepEqual(v.reasons.map((r) => r.label), ['Blurry, dark or badly lit', 'Bad framing or angles']);
  assert.equal(v.byName, 'Cyra');
  assert.equal(itemReasonsText(['editing', 'wrong_file']), 'Editing (colour, cuts, music); Wrong or mixed-up file');
  assert.equal(ITEM_REJECTION_REASONS.at(-1).key, 'other');
});
