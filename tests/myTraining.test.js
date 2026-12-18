// My Training (utils/myTraining.js): the notices sent when trainings are assigned, and what the trainee's screen shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MY_TRAINING_LINK,
  courseOutline,
  dayText,
  myTrainingView,
  onTheWork,
  splitMine,
  timeText,
  trainingNotices,
  TRAINING_APPROVAL_LINK,
  isOwnSession,
  isOwnTraining,
  orientationView,
  photosLocked,
  rowForTrainer,
  trainerNote,
  trainingSubmittedNotice,
  TRAINING_CHANGED,
} from '../utils/myTraining.js';

const row = (o = {}) => ({
  _id: o.id ?? 't1',
  courseId: 'c1',
  courseTitle: 'Reels editing',
  trainerId: 'h1',
  trainerName: 'Hasna',
  traineeId: 'n1',
  traineeName: 'Nihala',
  date: new Date('2026-12-20T00:00:00Z'), // the app sends 'YYYY-MM-DD' → UTC midnight = that India day
  time: '10:00',
  status: 'assigned',
  notes: '',
  ...o,
});

test('times and days read the way people say them', () => {
  assert.equal(dayText('2026-12-20'), '20 Dec 2026');
  assert.equal(dayText('2027-01-05'), '5 Jan 2027');
  assert.equal(dayText(''), '');
  assert.equal(timeText('10:00'), '10:00 AM');
  assert.equal(timeText('14:30'), '2:30 PM');
  assert.equal(timeText('0:15'), '12:15 AM');
  assert.equal(timeText('12:00'), '12:00 PM');
  assert.equal(timeText('25:00'), '');
  assert.equal(timeText(''), '');
  assert.equal(MY_TRAINING_LINK, '/hr/my-training');
});

test('one training: the trainee hears what, when, with whom and why; the trainer hears whom and when', () => {
  const notes = 'For the rejected video of Riya Menon (#BK-2425): Editing (colour, cuts, music)';
  const out = trainingNotices([row({ notes })]);
  assert.deepEqual(out, [
    { employeeId: 'n1', who: 'trainee', title: 'New training: Reels editing', body: `20 Dec 2026 at 10:00 AM · Trainer Hasna · ${notes}` },
    { employeeId: 'h1', who: 'trainer', title: 'You are the trainer: Reels editing', body: 'For Nihala · 20 Dec 2026 at 10:00 AM' },
  ]);
});

test('one course for several people: one notice each, and ONE for the trainer naming them', () => {
  const out = trainingNotices([
    row({ id: 'a', traineeId: 'n1', traineeName: 'Nihala' }),
    row({ id: 'b', traineeId: 'a1', traineeName: 'Safa' }),
    row({ id: 'c', traineeId: 'f1', traineeName: 'Fida' }),
    row({ id: 'd', traineeId: 'x1', traineeName: 'Anu' }),
  ]);
  assert.equal(out.filter((n) => n.who === 'trainee').length, 4);
  const trainer = out.filter((n) => n.who === 'trainer');
  assert.equal(trainer.length, 1);
  assert.equal(trainer[0].body, 'For Nihala, Safa, Fida and 1 more · 20 Dec 2026 at 10:00 AM');
});

test('a learning path (several courses on several days): one notice per trainee, from the first day', () => {
  const out = trainingNotices(
    [
      row({ id: 'b', courseTitle: 'Flawless Base', date: new Date('2026-12-21T00:00:00Z') }),
      row({ id: 'a', courseTitle: 'Reels editing', date: new Date('2026-12-20T00:00:00Z') }),
      row({ id: 'c', courseTitle: 'Lighting', date: new Date('2026-12-22T00:00:00Z'), time: '' }),
    ],
    { pathTitle: 'Bridal basics' },
  );
  assert.deepEqual(out[0], {
    employeeId: 'n1',
    who: 'trainee',
    title: '3 trainings assigned: Bridal basics',
    body: 'From 20 Dec 2026 at 10:00 AM · Trainer Hasna · Reels editing, Flawless Base, Lighting',
  });
  assert.equal(out[1].title, 'You are the trainer: Reels editing, Flawless Base and 1 more');
  assert.equal(out[1].body, 'For Nihala · from 20 Dec 2026 at 10:00 AM');
});

test('a trainer training themselves is not told they give it; rows without a person tell no one', () => {
  const out = trainingNotices([row({ trainerId: 'n1', trainerName: 'Nihala' }), row({ id: 'x', traineeId: null, trainerId: null })]);
  assert.deepEqual(out.map((n) => [n.employeeId, n.who]), [['n1', 'trainee']]);
  assert.deepEqual(trainingNotices([]), []);
});

test('a long note is cut short in the notice', () => {
  const [n] = trainingNotices([row({ notes: 'x'.repeat(400) })]);
  assert.ok(n.body.length < 220);
  assert.ok(n.body.endsWith('…'));
});

test('the course outline: modules and whether they have a video — never the links', () => {
  const c = courseOutline({
    _id: 'c1',
    title: 'Reels editing',
    subject: 'Editing',
    description: 'Cut to the beat',
    level: 'Beginner',
    durationText: '2h',
    presentationUrl: 'https://res.cloudinary.com/x/deck.pdf',
    modules: [{ title: 'Colour', duration: '20m', videoUrl: 'https://www.dropbox.com/s/secret/a.mp4' }, { title: 'Cuts' }],
  });
  assert.deepEqual(c.modules, [
    { index: 0, title: 'Colour', duration: '20m', hasVideo: true },
    { index: 1, title: 'Cuts', duration: '', hasVideo: false },
  ]);
  assert.equal(c.hasPresentation, true);
  // A YouTube module (2026-12-17) also gives its public video id, for the thumbnail and player.
  const y = courseOutline({ _id: 'c2', title: 'T', modules: [{ title: 'Base', videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }] });
  assert.deepEqual(y.modules, [{ index: 0, title: 'Base', duration: '', hasVideo: true, youtubeId: 'dQw4w9WgXcQ' }]);
  assert.ok(!JSON.stringify(c).includes('dropbox'), 'no file links');
  assert.ok(!JSON.stringify(c).includes('deck.pdf'), 'no file links');
  assert.equal(courseOutline(null), null);
});

test('a training on the screen: its day against today, its step, its course', () => {
  const v = myTrainingView(row({ status: 'in_training', photos: [{ url: 'p.jpg' }] }), { course: { _id: 'c1', title: 'Reels editing' }, today: '2026-12-08' });
  assert.equal(v.day, '2026-12-20');
  assert.equal(v.when, 'upcoming');
  assert.equal(v.timeText, '10:00 AM');
  assert.equal(v.statusLabel, 'In training');
  assert.equal(v.step, 1);
  assert.deepEqual(v.photos, ['p.jpg']);
  assert.equal(v.course.title, 'Reels editing');
  assert.equal(v.work, null);
  assert.equal(myTrainingView(row(), { today: '2026-12-20' }).when, 'today');
  assert.equal(myTrainingView(row(), { today: '2026-12-21' }).when, 'past');
  assert.equal(myTrainingView(row({ status: 'odd' }), { today: '2026-12-21' }).step, 0);
});

test('still to do: soonest first (a day gone by first); done: latest first', () => {
  const v = (id, day, status = 'assigned', approvedDay = '') => ({ id, day, time: '10:00', status, approvedDay });
  const { open, done } = splitMine([
    v('later', '2026-12-30'),
    v('gone', '2026-12-01', 'in_training'),
    v('soon', '2026-12-10'),
    v('old', '2026-10-01', 'approved', '2026-10-02'),
    v('new', '2026-11-01', 'approved', '2026-11-03'),
  ]);
  assert.deepEqual(open.map((x) => x.id), ['gone', 'soon', 'later']);
  assert.deepEqual(done.map((x) => x.id), ['new', 'old']);
});

test('the rejected work is shown only to someone who was on it', () => {
  const it = { status: 'rejected', artistIds: ['n1', 'a1'] };
  assert.equal(onTheWork(it, 'n1'), true);
  assert.equal(onTheWork(it, 'a1'), true);
  assert.equal(onTheWork(it, 'o1'), false);
  assert.equal(onTheWork({ ...it, status: 'removed' }, 'n1'), false);
  assert.equal(onTheWork(null, 'n1'), false);
  assert.equal(onTheWork(it, ''), false);
});

test('the trainer runs her session but it is never hers to approve: isOwnSession', () => {
  assert.equal(isOwnSession({ trainerId: 'e1', traineeId: 'e2' }, 'e1'), true);
  assert.equal(isOwnSession({ trainerId: { _id: 'e1' } }, 'e1'), true, 'a populated trainer');
  assert.equal(isOwnSession({ trainerId: 'e1' }, 'e2'), false);
  assert.equal(isOwnSession({ trainerId: 'e1' }, ''), false, 'a login with no employee record is nobody\'s trainer');
  assert.equal(isOwnSession(null, 'e1'), false);
});

test("HR's notice when a session is submitted: who, the course, by whom, when, how many photos — and where to approve it", () => {
  const n = trainingSubmittedNotice(
    { traineeName: 'Fayiza Irfana', trainerName: 'Fathima Nihala', courseTitle: 'Face Makeup Fundamentals', date: new Date('2026-12-05T06:30:00Z'), time: '12:00', photos: [{ url: 'a' }, { url: 'b' }] },
    { byName: 'Fathima Nihala' },
  );
  assert.equal(n.title, 'Training to approve: Fayiza Irfana');
  assert.equal(n.body, 'Face Makeup Fundamentals — submitted by Fathima Nihala · 5 Dec 2026 at 12:00 PM · 2 result photos · Approve it or send it back in Orientation & Training.');
  const one = trainingSubmittedNotice({ traineeName: '', trainerName: 'Hasna', courseTitle: '', photos: [{ url: 'a' }] });
  assert.equal(one.title, 'Training to approve: a trainee');
  assert.equal(one.body, 'A training — submitted by Hasna · 1 result photo · Approve it or send it back in Orientation & Training.', 'the trainer when nobody is named');
  assert.equal(TRAINING_APPROVAL_LINK, '/hr/lms?tab=assignments');
});

test("a new joiner's orientation, day by day: signed / the current day / an earlier day not signed / upcoming", () => {
  const v = orientationView({
    _id: 'o1',
    roleTitle: 'Makeup Artist',
    department: 'Artist',
    trainerName: 'Fathima Nihala',
    startDate: new Date('2026-12-01T04:00:00Z'),
    currentDay: 3,
    totalDays: 4,
    status: 'On track',
    days: [
      { dayNumber: 2, title: 'Kit & hygiene', signedOff: false, topics: ['Brushes'], sessions: [{ time: '10:00', activity: 'Kit check', facilitator: 'Hasna' }] },
      { dayNumber: 1, title: 'Welcome', signedOff: true, signedOffBy: 'Hema HR', signedOffAt: new Date('2026-12-01T12:00:00Z'), objective: 'Meet the team', notes: 'Good start' },
      { dayNumber: 3, title: 'Base', signedOff: false },
      { dayNumber: 4, title: 'Bridal look', signedOff: false, status: 'Upcoming' },
    ],
  });
  assert.deepEqual([v.id, v.roleTitle, v.trainerName, v.startDay, v.currentDay, v.totalDays, v.signedDays, v.done], ['o1', 'Makeup Artist', 'Fathima Nihala', '2026-12-01', 3, 4, 1, false]);
  assert.deepEqual(v.days.map((d) => [d.dayNumber, d.state]), [[1, 'signed'], [2, 'pending'], [3, 'current'], [4, 'upcoming']], 'in day order');
  assert.deepEqual([v.days[0].signedOffBy, v.days[0].signedOffDay, v.days[0].objective, v.days[0].notes], ['Hema HR', '2026-12-01', 'Meet the team', 'Good start']);
  assert.deepEqual(v.days[1].sessions, [{ time: '10:00', activity: 'Kit check', facilitator: 'Hasna' }]);
  assert.equal(v.days[1].signedOffBy, '', 'not signed → no signer');
  const all = orientationView({ days: [{ dayNumber: 1, title: 'x', signedOff: true }], currentDay: 1 });
  assert.equal(all.done, true);
  assert.equal(orientationView({ days: [] }).done, false, 'an empty plan is not done');
});

// ── 2026-12-17 ────────────────────────────────────────────────────────────────

test('nobody approves her own training: isOwnTraining', () => {
  assert.equal(isOwnTraining({ trainerId: 'e1', traineeId: 'e2' }, 'e2'), true);
  assert.equal(isOwnTraining({ traineeId: { _id: 'e2' } }, 'e2'), true, 'a populated trainee');
  assert.equal(isOwnTraining({ traineeId: 'e2' }, 'e1'), false);
  assert.equal(isOwnTraining({ traineeId: 'e2' }, ''), false);
  assert.equal(isOwnTraining(null, 'e2'), false);
  assert.equal(TRAINING_CHANGED, 'This training changed — look again.');
});

test('result photos change only while In training', () => {
  assert.equal(photosLocked('in_training'), '');
  for (const s of ['assigned', 'submitted', 'approved', 'odd']) assert.ok(photosLocked(s).length > 10, s);
  assert.match(photosLocked('assigned'), /Start the training first/);
  assert.match(photosLocked('submitted'), /sent for approval/);
});

test("the trainer reads the note without whose work was rejected — the bride's name and booking number are left out", () => {
  assert.equal(trainerNote('For the rejected video of Riya Menon (#BK-2425): Editing (colour, cuts, music)'), 'For a rejected video: Editing (colour, cuts, music)');
  assert.equal(trainerNote('For the rejected photo of Amina K: Look; Angles'), 'For a rejected photo: Look; Angles');
  assert.equal(trainerNote('For the rejected video of #BK-1'), 'For a rejected video', 'no reasons');
  assert.equal(trainerNote('For a rejected video: Editing'), 'For a rejected video: Editing', 'the new note is already the trainer’s');
  assert.equal(trainerNote('Week 1 practical'), 'Week 1 practical');
  assert.equal(trainerNote(''), '');
  assert.equal(trainerNote(undefined), '');
  const notes = 'For the rejected video of Riya Menon (#BK-2425): Editing (colour, cuts, music)';
  const stored = row({ notes, portfolioItemId: 'p1' });
  const r = rowForTrainer(stored);
  assert.equal(r.notes, 'For a rejected video: Editing (colour, cuts, music)');
  assert.equal('portfolioItemId' in r, false);
  assert.equal(r.traineeName, 'Nihala');
  assert.equal(stored.notes, notes, 'a copy: the row itself is untouched');
  assert.equal(stored.portfolioItemId, 'p1');
  const doc = { toObject: () => ({ ...stored }) };
  assert.equal(rowForTrainer(doc).notes, 'For a rejected video: Editing (colour, cuts, music)', 'a mongoose document');
  // My Training: the one she gives (asTrainer) — the trainee's own card keeps the whole note
  assert.equal(myTrainingView(row({ notes }), { today: '2026-12-08', asTrainer: true }).notes, 'For a rejected video: Editing (colour, cuts, music)');
  assert.equal(myTrainingView(row({ notes }), { today: '2026-12-08' }).notes, notes);
});
