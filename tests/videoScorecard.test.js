import { test } from 'node:test';
import assert from 'node:assert/strict';
import { daysBetween, everSentBack, firstSentAt, needsLookFirst, scorecardOf, scorecardsByArtist, videoFacts, EMPTY_CARD } from '../utils/videoScorecard.js';

const at = (day, hh = '10') => new Date(`${day}T${hh}:00:00+05:30`);
const SB = { kind: 'reedit', note: 'Fix the start' };

// approved the first time, sent 2 days after the work
const clean = { artistIds: ['a', 'b'], status: 'published', approvedAt: at('2026-12-06'), version: 1, submittedAt: at('2026-12-03'), workDay: '2026-12-01' };
// sent back once, approved at v2; v1 sent 4 days after the work (late evening IST — still that day)
const redone = { artistIds: ['a'], status: 'published', approvedAt: at('2026-12-09'), version: 2, submittedAt: at('2026-12-08'), versions: [{ version: 1, at: at('2026-12-06', '23'), sentBack: SB }], workDay: '2026-12-02' };
// waiting for the CD, not decided
const waiting = { artistIds: ['a'], status: 'submitted', version: 1, submittedAt: at('2026-12-05'), workDay: '2026-12-05' };
// sent back, with her now
const returned = { artistIds: ['b'], status: 'returned', version: 1, sentBack: SB, submittedAt: at('2026-12-07'), workDay: '2026-12-04' };
// approved, then pulled back out of Reels
const pulled = { artistIds: ['b'], status: 'returned', approvedAt: at('2026-12-03'), version: 1, sentBack: SB, submittedAt: at('2026-12-02'), workDay: '2026-12-01' };
// rejected for training
const rejected = { artistIds: ['c'], status: 'rejected', version: 1, submittedAt: at('2026-12-02'), workDay: '2026-12-01' };

test('when she first sent it, and whether it was ever sent back', () => {
  assert.deepEqual(firstSentAt(redone), at('2026-12-06', '23'));
  assert.deepEqual(firstSentAt(clean), at('2026-12-03'));
  assert.equal(firstSentAt({}), null);
  assert.equal(everSentBack(clean), false);
  assert.equal(everSentBack(redone), true);
  assert.equal(everSentBack(returned), true);
  assert.equal(daysBetween('2026-12-01', '2026-12-03'), 2);
  assert.equal(daysBetween('2026-11-30', '2026-12-01'), 1);
});

test('one video\'s facts', () => {
  assert.deepEqual(videoFacts(clean), { approved: true, sentBack: false, decided: true, firstTime: true, versions: 1, handInDays: 2, waiting: false, withArtist: false });
  const r = videoFacts(redone);
  assert.equal(r.firstTime, false);
  assert.equal(r.versions, 2);
  assert.equal(r.handInDays, 4); // by v1's day, in IST
  assert.equal(videoFacts(waiting).decided, false);
  assert.equal(videoFacts(waiting).handInDays, 0);
  assert.equal(videoFacts(pulled).approved, false); // out of Reels now
  assert.equal(videoFacts(pulled).decided, true);
  assert.equal(videoFacts(rejected).decided, true);
  assert.equal(videoFacts(rejected).firstTime, false);
  assert.equal(videoFacts({ ...clean, workDay: '' }).handInDays, null); // a work without its day: no hand-in figure
});

test('a card: the share approved the first time (of those decided), versions of the approved ones, days to hand in', () => {
  const a = scorecardOf([clean, redone, waiting]);
  assert.deepEqual(a, { sent: 3, decided: 2, approved: 2, firstTime: 1, firstTimePct: 50, avgVersions: 1.5, avgHandInDays: 2, slowest: 4, waiting: 1, withArtist: 0 });
  assert.deepEqual(scorecardOf([]), EMPTY_CARD);
  assert.equal(scorecardOf([waiting]).firstTimePct, null); // nothing decided yet
});

test('every artist credited on a video gets it', () => {
  const cards = scorecardsByArtist([clean, redone, waiting, returned, pulled, rejected]);
  assert.deepEqual([...cards.keys()].sort(), ['a', 'b', 'c']);
  assert.equal(cards.get('a').sent, 3);
  const b = cards.get('b');
  assert.equal(b.sent, 3);
  assert.equal(b.firstTime, 1);
  assert.equal(b.firstTimePct, 33);
  assert.equal(b.withArtist, 2);
  assert.equal(cards.get('c').firstTimePct, 0);
  // only some people
  assert.deepEqual([...scorecardsByArtist([clean, redone], { only: ['b'] }).keys()], ['b']);
  // the same person twice on a video counts it once
  assert.equal(scorecardsByArtist([{ ...clean, artistIds: ['a', 'a'] }]).get('a').sent, 1);
});

test('the ones needing a look come first', () => {
  const rows = [
    { name: 'Good', firstTimePct: 100, avgHandInDays: 1, sent: 3 },
    { name: 'Nothing decided', firstTimePct: null, avgHandInDays: 2, sent: 1 },
    { name: 'Weak', firstTimePct: 20, avgHandInDays: 1, sent: 5 },
    { name: 'Weak but slow', firstTimePct: 20, avgHandInDays: 6, sent: 2 },
  ];
  assert.deepEqual([...rows].sort(needsLookFirst).map((r) => r.name), ['Weak but slow', 'Weak', 'Good', 'Nothing decided']);
});

test('a video the Creative Director added herself, sent back and redone by the artist: only the artist\'s own files count (2026-12-17)', () => {
  const at = (d) => new Date(`${d}T10:00:00Z`);
  const it = {
    artistIds: ['a1'],
    status: 'published',
    approvedAt: at('2026-12-12'),
    version: 2,
    submittedAt: at('2026-12-11'),
    workDay: '2026-12-01',
    versions: [{ version: 1, at: at('2026-12-01'), byArtist: false, sentBack: { note: 'Re-edit the CD cut' } }],
  };
  const f = videoFacts(it);
  assert.deepEqual([f.sentBack, f.firstTime, f.versions, f.handInDays], [false, true, 1, 10]);
  // her own v1 sent back still counts against her
  const hers = { ...it, version: 3, versions: [{ version: 2, at: at('2026-12-08'), sentBack: { note: 'x' } }, ...it.versions] };
  const g = videoFacts(hers);
  assert.deepEqual([g.sentBack, g.firstTime, g.versions, g.handInDays], [true, false, 2, 7]);
});
