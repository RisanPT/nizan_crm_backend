import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanSendBack, cleanSubmission, uploadsRefusal, isCreditedOn, mayUploadVersion, versionEntry, nextVersions, sentBackView,
  submittedNotice, sentBackNotice, approvedNotice, MAX_RAW_CLIPS, MAX_VERSIONS_KEPT, SEND_BACK_REASONS,
  cleanPins, pinTime, sendBackGist, waitingDigestNotice, sentBackReminderNotice, MAX_PINS, MAX_PIN_AT, artistMayPlay,
  submissionCredits, lookView,
} from '../utils/portfolioSubmission.js';

const id = (n) => String(n).padStart(24, '0');

test('a send-back needs a kind it knows, at least one known reason, and a note the artist can read', () => {
  assert.match(cleanSendBack({}).message, /at least one reason/);
  assert.match(cleanSendBack({ kind: 'nope', reasons: ['editing'], note: 'Cut the intro' }).message, /Re-edit/);
  assert.match(cleanSendBack({ reasons: ['nope'], note: 'Cut the intro' }).message, /at least one reason/);
  assert.match(cleanSendBack({ reasons: ['editing'] }).message, /Write what to change/);
  assert.match(cleanSendBack({ reasons: ['editing'], note: ' ok  ' }).message, /Write what to change/, 'a word or two is not enough');
  assert.deepEqual(cleanSendBack({ reasons: ['audio', 'editing', 'audio', 'x'], note: '  Music  too   loud ' }).value, {
    kind: 'reedit',
    reasons: ['audio', 'editing'],
    note: 'Music too loud',
  });
  assert.equal(cleanSendBack({ kind: 'resubmit', reasons: ['shots'], note: 'No close-ups at all' }).value.kind, 'resubmit');
  assert.equal(cleanSendBack({ reasons: ['other'], note: 'x'.repeat(900) }).value.note.length, 500);
  assert.equal(cleanSendBack(null).ok, false);
  assert.ok(SEND_BACK_REASONS.some((r) => r.key === 'other'));
});

test('a first video needs the edited film AND a raw clip; a new version needs the edited film only', () => {
  assert.match(cleanSubmission({}).message, /edited video/);
  assert.match(cleanSubmission({ editedUploadId: id(1) }).message, /at least one raw clip/);
  assert.match(cleanSubmission({ editedUploadId: id(1), rawUploadIds: ['bad'] }).message, /not found/);
  assert.match(cleanSubmission({ editedUploadId: id(1), rawUploadIds: [id(1)] }).message, /cannot be a raw clip/);
  const many = Array.from({ length: MAX_RAW_CLIPS + 1 }, (_, i) => id(i + 2));
  assert.match(cleanSubmission({ editedUploadId: id(1), rawUploadIds: many }).message, /Up to/);
  assert.deepEqual(cleanSubmission({ editedUploadId: id(1), rawUploadIds: [id(2), id(2), id(3)], title: '  Reel ', note: ' Final  cut ' }).value, {
    editedUploadId: id(1),
    rawUploadIds: [id(2), id(3)],
    title: 'Reel',
    note: 'Final cut',
    look: 'full',
    part: '',
  });
  assert.equal(cleanSubmission({ editedUploadId: id(1) }, { newVersion: true }).ok, true, 'a new version: raw clips optional');
});

test('what the video shows (the user, 2026-12-16): the full look → the day\'s team; one part → only she, for that part', () => {
  const base = { editedUploadId: id(1), rawUploadIds: [id(2)] };
  assert.equal(cleanSubmission(base).value.look, 'full', 'an older app sends no look: the full look, as before');
  assert.deepEqual(
    (({ look, part }) => ({ look, part }))(cleanSubmission({ ...base, look: 'full', part: 'hair' }).value),
    { look: 'full', part: '' },
    'a full look has no one part',
  );
  assert.equal(cleanSubmission({ ...base, look: 'part', part: 'draping' }).value.part, 'draping');
  assert.match(cleanSubmission({ ...base, look: 'part' }).message, /makeup, hair or saree draping/);
  assert.match(cleanSubmission({ ...base, look: 'part', part: 'nails' }).message, /makeup, hair or saree draping/);
  assert.match(cleanSubmission({ ...base, look: 'team' }).message, /full look, or just your part/);
  assert.equal(cleanSubmission({ editedUploadId: id(1), look: 'part' }, { newVersion: true }).value.look, undefined, 'a new version keeps its own');

  assert.equal(submissionCredits({ look: 'full', me: id(7) }), null, 'the day\'s team, each with her guessed part');
  assert.deepEqual(submissionCredits({ look: 'part', part: 'hair', me: id(7) }), [{ employeeId: id(7), part: 'hair' }]);

  assert.deepEqual(lookView({ look: 'part', credits: [{ employeeId: id(7), part: 'hair' }] }), { look: 'part', parts: ['hair'], label: 'Hair' });
  assert.equal(lookView({ look: 'part', credits: [{ part: 'draping' }] }).label, 'Saree draping');
  assert.deepEqual(lookView({ credits: [{ part: 'makeup' }, { part: 'hair' }, { part: '' }] }), { look: 'full', parts: ['makeup', 'hair'], label: 'Full look' });
});

test('the uploads sent must be hers, finished, unused, of this work and day, each of its kind', () => {
  const me = id(9);
  const base = { userId: me, state: 'done', usedAt: null, bookingId: id(7), day: '2026-12-05', fileName: 'x.mp4' };
  const edited = { _id: id(1), kind: 'submission', media: { fileUrl: 'https://dl.dropboxusercontent.com/e.mp4' }, ...base };
  const raw = { _id: id(2), kind: 'raw', ...base };
  const ask = (uploads, more = {}) => uploadsRefusal({ uploads, editedId: id(1), rawIds: [id(2)], userId: me, bookingId: id(7), day: '2026-12-05', ...more });
  assert.equal(ask([edited, raw]), null);
  assert.equal(ask([edited]).status, 404, 'a missing one');
  assert.equal(ask([edited, { ...raw, userId: id(8) }]).status, 404, 'someone else\'s is "not found"');
  assert.equal(ask([{ ...edited, kind: 'raw' }, raw]).status, 400, 'the edited one must be sent as the edited video');
  assert.equal(ask([edited, { ...raw, kind: 'submission' }]).status, 400);
  assert.equal(ask([edited, { ...raw, state: 'open' }]).status, 409, 'not in yet');
  assert.equal(ask([edited, { ...raw, usedAt: new Date() }]).status, 409, 'sent already');
  assert.equal(ask([edited, { ...raw, bookingId: id(6) }]).status, 400, 'another work');
  assert.equal(ask([edited, { ...raw, day: '2026-12-06' }]).status, 400, 'another day');
  assert.equal(ask([edited, { ...raw, day: '2026-12-06' }], { day: '' }), null, 'a whole-booking video takes any day');
  assert.equal(ask([{ ...edited, media: undefined }, raw]).status, 409, 'not shared');
});

test('only its credited artists send a new version, and only while it waits or was sent back', () => {
  const item = { status: 'returned', artistIds: [id(1), { _id: id(2) }] };
  assert.equal(isCreditedOn(item, id(2)), true);
  assert.equal(isCreditedOn(item, id(3)), false);
  assert.equal(isCreditedOn(item, ''), false);
  assert.equal(mayUploadVersion(item, id(1)), true);
  assert.equal(mayUploadVersion({ ...item, status: 'submitted' }, id(1)), true);
  assert.equal(mayUploadVersion({ ...item, status: 'published' }, id(1)), false, 'one in Reels must be sent back first');
  assert.equal(mayUploadVersion({ ...item, status: 'rejected' }, id(1)), false);
  assert.equal(mayUploadVersion(item, id(3)), false);
  assert.equal(mayUploadVersion(null, id(1)), false);
});

test('a new file puts the one now at the head of the history, with the send-back that asked for it; the oldest drop off', () => {
  const at = new Date('2026-12-05T10:00:00Z');
  const item = {
    version: 2, fileUrl: 'f2', link: 'l2', permalink: 'l2', fileName: 'v2.mp4', dropboxPath: '/a/v2.mp4', portfolioThumbUrl: 't2', submittedAt: at,
    submittedBy: { name: 'Nihala' }, sentBack: { kind: 'reedit', reasons: ['audio'], note: 'Too loud', byName: 'CD' },
    versions: [{ version: 1, fileUrl: 'f1' }],
  };
  const e = versionEntry(item);
  assert.deepEqual(e, { version: 2, fileUrl: 'f2', link: 'l2', permalink: 'l2', fileName: 'v2.mp4', dropboxPath: '/a/v2.mp4', portfolioThumbUrl: 't2', at, byName: 'Nihala', sentBack: item.sentBack });
  assert.deepEqual(nextVersions(item).map((v) => v.version), [2, 1]);
  assert.equal(versionEntry({ fileUrl: 'x', addedByName: 'CD', createdAt: at }).version, 1, 'an older video with no version field is v1');
  assert.equal(versionEntry({ fileUrl: 'x', addedByName: 'CD' }).byName, 'CD');
  assert.equal(versionEntry({ fileUrl: 'x' }).sentBack, null);
  assert.equal(versionEntry({ fileUrl: 'x', addedByName: 'CD' }).byArtist, false, 'the CD\'s own file: not an artist\'s (the scorecard leaves it out)');
  assert.equal('byArtist' in e, false, 'an artist\'s file: nothing added');
  const long = { version: 20, fileUrl: 'n', versions: Array.from({ length: MAX_VERSIONS_KEPT }, (_, i) => ({ version: 19 - i })) };
  const next = nextVersions(long);
  assert.equal(next.length, MAX_VERSIONS_KEPT);
  assert.equal(next[0].version, 20);
  assert.equal(next[next.length - 1].version, 11);
});

test('the send-back as the app reads it: reasons with their labels; none → null', () => {
  assert.equal(sentBackView(null), null);
  const v = sentBackView({ kind: 'weird', reasons: ['colour', 'gone'], note: 'Warmer', byName: 'Aisha', at: 'x' });
  assert.equal(v.kind, 'reedit');
  assert.deepEqual(v.reasons, [{ key: 'colour', label: 'Colour' }, { key: 'gone', label: 'gone' }]);
  assert.equal(v.note, 'Warmer');
});

test('the notices say who, which work, and what to do', () => {
  const work = { customerName: 'Ayana', bookingNumber: 'B-12' };
  const s = submittedNotice({ who: 'Nihala', work, day: '2026-12-05', title: 'Reel', note: 'Final' });
  assert.equal(s.title, 'New video from Nihala');
  assert.match(s.body, /Ayana · #B-12 · 2026-12-05 "Reel"\. "Final" Approve it or send it back\./);
  assert.equal(submittedNotice({ who: 'Nihala', work, version: 3 }).title, 'New version (v3) from Nihala');
  assert.match(sentBackNotice({ byName: 'Aisha', note: 'Cut the intro', work }).title, /re-edit it/);
  assert.match(sentBackNotice({ byName: 'Aisha', kind: 'resubmit', note: 'x', work }).title, /send a new one/);
  assert.match(sentBackNotice({ byName: 'Aisha', note: 'Cut the intro', work }).body, /^Aisha: "Cut the intro" — Ayana · #B-12\. It is locked for you/);
  assert.match(approvedNotice({ byName: 'Aisha', work, title: 'Reel' }).body, /Aisha approved it — Ayana · #B-12 "Reel"\./);
});

// ── notes pinned to a moment of the video (2026-12-10) ──

test('a moment reads as the player shows it', () => {
  assert.equal(pinTime(0), '0:00');
  assert.equal(pinTime(20.7), '0:20');
  assert.equal(pinTime(65), '1:05');
  assert.equal(pinTime(3723), '1:02:03');
  assert.equal(pinTime(-4), '0:00');
});

test('pinned notes: a moment the video has, words on each, in time order, the same one once, not too many', () => {
  assert.deepEqual(cleanPins(undefined), { ok: true, value: [] });
  assert.deepEqual(cleanPins([]), { ok: true, value: [] });
  assert.match(cleanPins('0:20').message, /could not be read/);
  assert.match(cleanPins([{ at: -1, note: 'x' }]).message, /moment the video does not have/);
  assert.match(cleanPins([{ at: MAX_PIN_AT + 1, note: 'x' }]).message, /moment the video does not have/);
  assert.match(cleanPins([{ at: 'soon', note: 'x' }]).message, /moment the video does not have/);
  assert.match(cleanPins([{ at: 5, note: '   ' }]).message, /Write something on each pinned note/);
  assert.deepEqual(
    cleanPins([
      { at: 40.04, note: ' Cut  here ' },
      { at: 20.26, note: 'Music too loud' },
      { at: 40, note: 'Cut here' },
    ]).value,
    [
      { at: 20.3, note: 'Music too loud' },
      { at: 40, note: 'Cut here' },
    ],
    'tenths of a second; the same moment and words once',
  );
  assert.equal(cleanPins([{ at: 1, note: 'x'.repeat(300) }]).value[0].note.length, 200, 'a pinned note is short');
  const many = Array.from({ length: MAX_PINS + 1 }, (_, n) => ({ at: n, note: `n${n}` }));
  assert.match(cleanPins(many).message, /Up to 20 pinned notes/);
});

test('a send-back says what to change in a note OR in notes pinned on the video', () => {
  assert.match(cleanSendBack({ reasons: ['audio'], marks: [] }).message, /or pin a note on the video/);
  const pinned = cleanSendBack({ reasons: ['audio'], marks: [{ at: 20, note: 'Music too loud here' }] });
  assert.deepEqual(pinned.value, { kind: 'reedit', reasons: ['audio'], note: '', marks: [{ at: 20, note: 'Music too loud here' }] }, 'pins alone are enough');
  assert.match(cleanSendBack({ reasons: ['audio'], note: 'Cut the intro', marks: [{ at: -2, note: 'x' }] }).message, /moment the video does not have/);
  assert.equal('marks' in cleanSendBack({ reasons: ['audio'], note: 'Cut the intro' }).value, false, 'none kept when there are none');
});

test('the send-back carries its pinned notes to the app; a notice says the note, else the first pinned one', () => {
  const v = sentBackView({ kind: 'reedit', reasons: ['audio'], note: '', marks: [{ at: 20, note: 'Too loud' }], byName: 'Cyra' });
  assert.deepEqual(v.marks, [{ at: 20, note: 'Too loud' }]);
  assert.deepEqual(sentBackView({ kind: 'reedit', reasons: [], note: 'x' }).marks, [], 'older send-backs have none');
  assert.equal(sendBackGist({ note: 'Cut the intro', marks: [] }), 'Cut the intro');
  assert.equal(sendBackGist({ note: 'Cut the intro', marks: [{ at: 1, note: 'a' }, { at: 2, note: 'b' }] }), 'Cut the intro (+2 pinned notes)');
  assert.equal(sendBackGist({ note: '', marks: [{ at: 20, note: 'Too loud' }] }), '0:20 — Too loud');
  assert.equal(sendBackGist({ note: '', marks: [{ at: 20, note: 'Too loud' }, { at: 65, note: 'Cut' }] }), '0:20 — Too loud (+1 more)');
  const n = sentBackNotice({ byName: 'Cyra', note: '', marks: [{ at: 20, note: 'Too loud' }], work: { customerName: 'Amina K', bookingNumber: 'BK-1' }, day: '2026-12-09' });
  assert.match(n.body, /Cyra: "0:20 — Too loud" — Amina K · #BK-1 · 2026-12-09/);
});

test('the stuck-video reminders: the CDs get every video waiting too long in one notice; the artists, what was asked and how long ago', () => {
  const since = new Date('2026-12-07T06:00:00Z');
  const one = waitingDigestNotice({ items: [{ client: 'Amina K', title: 'Reel', since }] });
  assert.equal(one.title, '1 video from artists waiting 2+ days');
  assert.match(one.body, /^Amina K "Reel" \(since Mon, 7 Dec\)\. Approve it or send it back/);
  const items = Array.from({ length: 7 }, (_, n) => ({ client: `C${n}`, title: '', since }));
  const many = waitingDigestNotice({ items, total: 7 });
  assert.equal(many.title, '7 videos from artists waiting 2+ days');
  assert.match(many.body, /C0 \(since .*C4 \(since [^)]*\) and 2 more\. Approve them or send them back/);
  assert.doesNotMatch(many.body, /C5/, 'five named at most');
  const r = sentBackReminderNotice({
    sentBack: { byName: 'Cyra CD', note: 'Music too loud', at: new Date('2026-12-06T10:00:00Z') },
    title: 'Reel',
    work: { customerName: 'Amina K', bookingNumber: 'BK-1' },
    day: '2026-12-05',
    now: new Date('2026-12-10T10:00:00Z'),
  });
  assert.equal(r.title, 'Your video still waits for its new version');
  assert.equal(r.body, 'Cyra CD sent it back 4 days ago: "Music too loud" — Amina K · #BK-1 · 2026-12-05 "Reel". Upload the new version from your Reels.');
});

test('its own artists play it unless it waits for the Creative Director (the user, 2026-12-16: "only play when approved")', () => {
  assert.equal(artistMayPlay({ status: 'submitted' }), false);
  for (const status of ['published', 'returned', 'rejected']) assert.equal(artistMayPlay({ status }), true, status);
});
