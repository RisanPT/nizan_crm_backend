// HRMS → Artist Training: the pure rules (utils/artistTraining.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  afterTraining,
  artistTrainingList,
  dayOf,
  reasonCounts,
  roleLabelOf,
  suggestCourses,
  trainingSince,
  trainingState,
  trainingNeedNotice,
  nameOnly,
  ARTIST_TRAINING_LINK,
} from '../utils/artistTraining.js';

const at = (iso) => new Date(iso);
const item = (id, { type = 'video', reasons = ['look_finish'], when = '2026-11-20T06:00:00Z', people = ['n1', 'a1'] } = {}) => ({
  _id: id,
  mediaType: type,
  status: 'rejected',
  rejection: { reasons, note: '', at: at(when), byName: 'CD' },
  artistIds: people,
});
const view = (it) => ({ id: it._id, mediaType: it.mediaType });
const peopleBy = new Map([
  ['n1', { id: 'n1', name: 'Nihala', artistRole: 'artist' }],
  ['a1', { id: 'a1', name: 'Anu', artistRole: 'assistant' }],
  ['f1', { id: 'f1', name: 'Fida', artistRole: 'artist' }],
]);
const training = (status, createdAt, extra = {}) => ({ _id: `t-${createdAt}-${status}`, courseTitle: 'Flawless Base', status, date: at(createdAt), createdAt: at(createdAt), ...extra });

test('the IST day of a moment; the role labels', () => {
  assert.equal(dayOf('2026-11-30T20:00:00Z'), '2026-12-01');
  assert.equal(dayOf(null), '');
  assert.equal(roleLabelOf('artist'), 'Artist');
  assert.equal(roleLabelOf('assistant'), 'Assistant');
  assert.equal(roleLabelOf(''), 'Staff');
});

test('a training counts for a rejection only when assigned on or after it: the running one first, else the latest finished', () => {
  const rej = '2026-11-20T06:00:00Z';
  assert.equal(trainingSince([training('approved', '2026-11-10T00:00:00Z')], rej), null, 'before the rejection: not for it');
  const done = training('approved', '2026-11-21T00:00:00Z', { approvedAt: at('2026-11-25T00:00:00Z') });
  const running = training('assigned', '2026-11-26T00:00:00Z');
  assert.equal(trainingSince([done], rej), done);
  assert.equal(trainingSince([done, running], rej), running);
  assert.equal(trainingState(null), 'none');
  assert.equal(trainingState(running), 'open');
  assert.equal(trainingState(done), 'done');
  assert.equal(trainingSince([running], null), null);
});

test('courses for the reasons: the most given reason first, by the words of the title / subject / group, no repeats', () => {
  const courses = [
    { _id: 'c1', title: 'Reels editing' },
    { _id: 'c2', title: 'Flawless Base', subject: 'Makeup' },
    { _id: 'c3', title: 'Accounts basics' },
    { _id: 'c4', title: 'Shoot the look', subject: 'Photo & video' },
  ];
  assert.deepEqual(suggestCourses(['editing', 'look_finish', 'look_finish'], courses).map((c) => [c.id, c.reason]), [['c2', 'look_finish'], ['c4', 'look_finish'], ['c1', 'editing']]);
  assert.deepEqual(suggestCourses(['other'], courses), []);
  assert.equal(suggestCourses(['look_finish', 'quality', 'editing'], courses, 2).length, 2);
});

test('reason counts: once per photo / video, the most first, labelled', () => {
  const r = reasonCounts([item('i1', { reasons: ['editing', 'editing'] }), item('i2', { reasons: ['editing', 'quality'] }), item('i3', { reasons: [] })]);
  assert.deepEqual(r.map((x) => [x.key, x.count]), [['editing', 2], ['quality', 1]]);
  assert.equal(r[0].label, 'Editing (colour, cuts, music)');
});

test('the list: each rejected video with the artist AND the assistant on it, their details and the training since', () => {
  const items = [item('i2', { when: '2026-11-28T06:00:00Z' }), item('i1', { type: 'image', reasons: ['editing'], people: ['f1'] })];
  const trainingsBy = new Map([['a1', [training('assigned', '2026-11-29T00:00:00Z')]], ['f1', [training('approved', '2026-11-21T00:00:00Z')]]]);
  const out = artistTrainingList({ items, peopleBy, trainingsBy, view });
  assert.equal(out.items.length, 2);
  const v = out.items[0];
  assert.equal(v.id, 'i2');
  assert.deepEqual(v.people.map((p) => [p.name, p.roleLabel, p.trainingState]), [['Nihala', 'Artist', 'none'], ['Anu', 'Assistant', 'open']]);
  assert.equal(v.people[1].training.statusLabel, 'Assigned');
  assert.equal(v.untrained, true);
  assert.equal(out.items[1].untrained, false); // Fida was trained after it
  assert.deepEqual(out.totals, { rejected: 2, videos: 1, photos: 1, people: 3, artists: 2, assistants: 1, untrained: 1, trainingOpen: 1, trained: 1 });
  assert.deepEqual(out.people.map((p) => [p.id, p.count, p.trainingState]), [['a1', 1, 'open'], ['f1', 1, 'done'], ['n1', 1, 'none']]);
});

test('a person is "untrained" again when a new rejection comes after her training', () => {
  const items = [item('new', { when: '2026-12-01T06:00:00Z', people: ['n1'] }), item('old', { when: '2026-11-01T06:00:00Z', people: ['n1'] })];
  const trainingsBy = new Map([['n1', [training('approved', '2026-11-05T00:00:00Z')]]]);
  const out = artistTrainingList({ items, peopleBy, trainingsBy, view });
  assert.equal(out.people[0].count, 2);
  assert.equal(out.people[0].trainingState, 'none');
  assert.equal(out.totals.untrained, 1);
  assert.deepEqual(out.items.map((i) => i.untrained), [true, false]);
});

test('the filters narrow the list only; the figures, reasons and people keep the whole period', () => {
  const items = [
    item('v1', { reasons: ['look_finish'], people: ['n1'] }),
    item('p1', { type: 'image', reasons: ['editing'], people: ['a1'] }),
    item('v2', { reasons: ['editing'], people: ['f1'] }),
  ];
  const trainingsBy = new Map([['f1', [training('assigned', '2026-11-25T00:00:00Z')]]]);
  const run = (filter) => artistTrainingList({ items, peopleBy, trainingsBy, view, filter });
  assert.deepEqual(run({ type: 'video' }).items.map((i) => i.id), ['v1', 'v2']);
  assert.deepEqual(run({ type: 'image' }).items.map((i) => i.id), ['p1']);
  assert.deepEqual(run({ reason: 'editing' }).items.map((i) => i.id), ['p1', 'v2']);
  assert.deepEqual(run({ person: 'a1' }).items.map((i) => i.id), ['p1']);
  assert.deepEqual(run({ untrained: true }).items.map((i) => i.id), ['v1', 'p1']);
  const f = run({ type: 'image', reason: 'editing' });
  assert.equal(f.total, 1);
  assert.equal(f.totals.rejected, 3);
  assert.equal(f.reasons.find((r) => r.key === 'editing').count, 2);
  assert.equal(f.people.length, 3);
});

test('the list is capped (the newest first), the total is not; someone no longer on the books still shows by id', () => {
  const items = Array.from({ length: 5 }, (_, i) => item(`i${i}`, { people: ['gone'] }));
  const out = artistTrainingList({ items, peopleBy, trainingsBy: new Map(), view, limit: 3 });
  assert.equal(out.items.length, 3);
  assert.equal(out.total, 5);
  assert.deepEqual(out.items[0].people[0], { id: 'gone', name: '', artistRole: '', roleLabel: 'Staff', training: null, trainingState: 'none' });
});

test('before / after her last finished training: equal days either side, 14 to 90', () => {
  const t = [{ courseTitle: 'Flawless Base', status: 'approved', approvedAt: at('2026-11-01T06:00:00Z'), date: at('2026-10-30T06:00:00Z') }];
  const days = ['2026-09-20', '2026-10-05', '2026-10-20', '2026-10-25', '2026-11-10']; // 20 Sep: more than 30 days before, not counted
  assert.deepEqual(afterTraining({ rejectionDays: days, trainings: t, today: '2026-12-01' }), { state: 'done', course: 'Flawless Base', since: '2026-11-01', days: 30, before: 3, after: 1, verdict: 'better' });
  assert.equal(afterTraining({ rejectionDays: days, trainings: t, today: '2026-11-10' }).state, 'too_early');
  assert.equal(afterTraining({ rejectionDays: [], trainings: t, today: '2026-12-01' }).verdict, 'clean');
  assert.equal(afterTraining({ rejectionDays: ['2026-11-05', '2026-11-06'], trainings: t, today: '2026-12-01' }).verdict, 'worse');
  assert.deepEqual(afterTraining({ rejectionDays: days, trainings: [{ courseTitle: 'Reels', status: 'assigned', date: at('2026-12-10T04:30:00Z') }], today: '2026-12-01' }), { state: 'open', course: 'Reels', status: 'assigned', day: '2026-12-10' });
  assert.equal(afterTraining({ rejectionDays: days, trainings: [], today: '2026-12-01' }), null);
});

test('HR notice on a rejection: who, what, of which work, why — one per add', () => {
  const rej = (over = {}) => ({ status: 'rejected', mediaType: 'video', workDay: '2026-12-05', rejection: { reasons: ['editing'], note: 'Colour too warm', byName: 'Cyra' }, ...over });
  const work = { bookingNumber: 'BK-2425', customerName: ' Riya Menon ' };
  const people = [{ name: 'Nihala P T', artistRole: 'artist' }, { name: 'Safa', artistRole: 'assistant' }];
  assert.equal(ARTIST_TRAINING_LINK, '/hr/artist-training');
  assert.deepEqual(trainingNeedNotice({ items: [rej()], work, people }), {
    title: 'Training needed: Nihala P T and Safa (assistant)',
    body: 'A video of Riya Menon · #BK-2425 · 5 Dec 2026 was rejected by Cyra: Editing (colour, cuts, music) — "Colour too warm". Assign a training from Artist Training.',
  });
  // several files of one add: counted, "were"
  const two = trainingNeedNotice({ items: [rej(), rej({ mediaType: 'image' })], work, people: people.slice(0, 1) });
  assert.equal(two.title, 'Training needed: Nihala P T');
  assert.match(two.body, /^2 photos \/ videos of Riya Menon · #BK-2425 · 5 Dec 2026 were rejected by Cyra/);
  assert.match(trainingNeedNotice({ items: [rej({ mediaType: 'image' }), rej({ mediaType: 'image' })], work }).body, /^2 photos of/);
  assert.match(trainingNeedNotice({ items: [rej(), rej()], work }).body, /^2 videos of/);
  // one put on the whole booking (no day of its own): the work's date it carries
  const whole = trainingNeedNotice({ items: [rej({ workDay: '', publishedDate: new Date('2026-12-05T06:30:00Z') })], work });
  assert.match(whole.body, /^A video of Riya Menon · #BK-2425 · 5 Dec 2026 was rejected/);
  // nobody known on it; no work, no note, no reasons — still a clear sentence
  const bare = trainingNeedNotice({ items: [rej({ mediaType: 'image', workDay: '', rejection: { reasons: [], note: '', byName: '' } })] });
  assert.deepEqual(bare, { title: 'Training needed: a photo rejected', body: 'A photo was rejected. Assign a training from Artist Training.' });
  // many people: 3 names and "N more"; nameless ones dropped
  const many = ['A', 'B', 'C', 'D', 'E', ''].map((name) => ({ name, artistRole: 'artist' }));
  assert.equal(trainingNeedNotice({ items: [rej()], work, people: many }).title, 'Training needed: A, B, C and 2 more');
  // a long note is clipped
  const long = trainingNeedNotice({ items: [rej({ rejection: { reasons: ['other'], note: 'x'.repeat(400), byName: 'Cyra' } })], work });
  assert.ok(long.body.includes(`"${'x'.repeat(159)}…"`));
  // only rejected ones count: nothing rejected → no notice
  assert.equal(trainingNeedNotice({ items: [rej({ status: 'published' })], work, people }), null);
  assert.equal(trainingNeedNotice({ items: [], work, people }), null);
  assert.equal(trainingNeedNotice(), null);
});

// 2026-12-17: editing a rejection's reasons moved rejection.at past the training given for it — the work showed "no training" again
test('a training assigned FROM the rejected work counts for it whatever its date; otherwise the date rule', () => {
  const rej = '2026-11-20T06:00:00Z';
  const linked = training('assigned', '2026-11-18T00:00:00Z', { portfolioItemId: 'i1' }); // before the (edited) rejection moment
  assert.equal(trainingSince([linked], rej, 'i1'), linked);
  assert.equal(trainingSince([linked], rej, 'i2'), null, 'given for another work, before this one: not for it');
  assert.equal(trainingSince([linked], rej), null, 'no work named: the date rule');
  assert.equal(trainingSince([linked], null, 'i1'), linked, 'even with no rejection moment');
  // the one given for it wins over any other since
  const other = training('assigned', '2026-11-25T00:00:00Z');
  assert.equal(trainingSince([linked, other], rej, 'i1'), linked);
  // the linked finished one, when it is the only one for it
  const done = training('approved', '2026-11-10T00:00:00Z', { portfolioItemId: { _id: 'i1' }, approvedAt: at('2026-11-12T00:00:00Z') });
  assert.equal(trainingSince([done, other], rej, 'i1'), done);
  // in the list: the item's own id is used
  const items = [item('i1', { people: ['n1'] })];
  const out = artistTrainingList({ items, peopleBy, trainingsBy: new Map([['n1', [linked]]]), view });
  assert.equal(out.items[0].people[0].trainingState, 'open');
  assert.equal(out.items[0].untrained, false);
});

test('someone the viewer may not manage: her name and part on the work only — no code, department, phone, photo', () => {
  const p = { id: 'x1', name: 'Zara', artistRole: 'assistant', roleLabel: 'Assistant', employeeCode: 'NZ-0009', department: 'Sales', phone: '9000000009', photo: 'p.jpg', joined: '2026-01-01', active: true };
  assert.deepEqual(nameOnly(p), { id: 'x1', name: 'Zara', artistRole: 'assistant', roleLabel: 'Assistant', limited: true });
});
