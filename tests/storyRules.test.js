import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_CAPTION, MAX_PROFILE_PHOTO_BYTES, MAX_STORY_PHOTO_BYTES, MAX_STORY_VIDEO_BYTES, MAX_STORY_VIEWS, STORY_MS, cleanCaption, cleanHighlightTitle,
  cleanProfileUpload, cleanRemoval, cleanStoryUpload, isLive, newPhotoToken, posterPathOf, profilePhotoPath, profilePhotoTokenOf, removedNotice, isOwnProfilePhoto,
  ringsOf, signStoryFileToken, storyPath, verifyStoryFileToken, withView, cleanLibraryQuery, istMonthRange,
} from '../utils/storyRules.js';

const EMP = '64b000000000000000000001';

test('what she is about to post: a photo or a video by its name, not empty, under its size', () => {
  assert.deepEqual(cleanStoryUpload({ fileName: 'IMG_1.JPEG', size: 1200 }), { ok: true, value: { mediaType: 'photo', ext: 'jpg', size: 1200 } });
  assert.deepEqual(cleanStoryUpload({ fileName: 'clip.MOV', size: 99 }).value, { mediaType: 'video', ext: 'mov', size: 99 });
  assert.equal(cleanStoryUpload({ fileName: 'a.mp4', size: MAX_STORY_VIDEO_BYTES }).ok, true);
  assert.equal(cleanStoryUpload({ fileName: 'a.mp4', size: MAX_STORY_VIDEO_BYTES + 1 }).ok, false);
  assert.equal(cleanStoryUpload({ fileName: 'a.png', size: MAX_STORY_PHOTO_BYTES + 1 }).ok, false);
  assert.equal(cleanStoryUpload({ fileName: 'a.heic', size: 10 }).ok, false); // browsers and Android cannot show it (the app sends JPEG)
  assert.equal(cleanStoryUpload({ fileName: 'a.mp3', size: 10 }).ok, false);
  assert.equal(cleanStoryUpload({ fileName: 'noext', size: 10 }).ok, false);
  assert.equal(cleanStoryUpload({ fileName: 'a.jpg', size: 0 }).ok, false);
  assert.equal(cleanStoryUpload({ fileName: 'a.jpg', size: 'x' }).ok, false);
  assert.equal(cleanStoryUpload({ fileName: 'a.jpg', size: 1.5 }).ok, false);
});

test('her profile photo: a photo only, under 10 MB', () => {
  assert.deepEqual(cleanProfileUpload({ fileName: 'me.webp', size: 10 }), { ok: true, value: { ext: 'webp', size: 10 } });
  assert.equal(cleanProfileUpload({ fileName: 'me.mp4', size: 10 }).ok, false);
  assert.equal(cleanProfileUpload({ fileName: 'me.jpg', size: MAX_PROFILE_PHOTO_BYTES + 1 }).ok, false);
  assert.equal(cleanProfileUpload({ fileName: 'me.jpg', size: 0 }).ok, false);
});

test('a caption: one tidy line, not too long', () => {
  assert.deepEqual(cleanCaption('  Bridal\n look  today '), { ok: true, value: 'Bridal look today' });
  assert.deepEqual(cleanCaption(undefined), { ok: true, value: '' });
  assert.equal(cleanCaption('x'.repeat(MAX_CAPTION + 1)).ok, false);
});

test('taking a story down needs a reason; "something else" needs words', () => {
  assert.equal(cleanRemoval({}).ok, false);
  assert.equal(cleanRemoval({ reason: 'nope' }).ok, false);
  assert.deepEqual(cleanRemoval({ reason: 'privacy', note: ' bride  face ' }).value, { reason: 'privacy', label: 'Shows the bride or a client without their OK', note: 'bride face' });
  assert.equal(cleanRemoval({ reason: 'other' }).ok, false);
  assert.equal(cleanRemoval({ reason: 'other', note: 'Wrong logo' }).ok, true);
  assert.equal(cleanRemoval({ reason: 'quality', note: 'x'.repeat(301) }).ok, false);
});

test('a Highlight is named', () => {
  assert.deepEqual(cleanHighlightTitle('  Bridal  '), { ok: true, value: 'Bridal' });
  assert.equal(cleanHighlightTitle('').ok, false);
  assert.equal(cleanHighlightTitle('x'.repeat(25)).ok, false);
});

test('a story is up while posted and within its 24 hours', () => {
  const now = new Date('2026-12-11T10:00:00Z');
  assert.equal(isLive({ status: 'active', expiresAt: new Date(now.getTime() + 1000) }, now), true);
  assert.equal(isLive({ status: 'active', expiresAt: new Date(now.getTime() - 1000) }, now), false);
  assert.equal(isLive({ status: 'removed', expiresAt: new Date(now.getTime() + 1000) }, now), false);
  assert.equal(isLive({ status: 'uploading', expiresAt: null }, now), false);
});

test('the rings: hers first, then the newest; each ring plays oldest first', () => {
  const t = (m) => new Date(Date.UTC(2026, 11, 11, 9, m));
  const rings = ringsOf(
    [
      { employeeId: 'x', at: t(5), n: 1 },
      { employeeId: 'me', at: t(1), n: 2 },
      { employeeId: 'y', at: t(9), n: 3 },
      { employeeId: 'x', at: t(2), n: 4 },
      { employeeId: '', at: t(3), n: 5 }, // no artist: skipped
    ],
    { me: 'me' },
  );
  assert.deepEqual(rings.map((r) => r.employeeId), ['me', 'y', 'x']);
  assert.deepEqual(rings[2].stories.map((s) => s.n), [4, 1]);
  assert.equal(rings[2].latestAt.getTime(), t(5).getTime());
  assert.deepEqual(ringsOf([{ employeeId: 'a', at: t(1) }, { employeeId: 'b', at: t(2) }], { max: 1 }).map((r) => r.employeeId), ['b']);
});

test('a viewer counts once, up to the cap', () => {
  const v1 = withView([], 'u1');
  assert.equal(v1.length, 1);
  assert.equal(withView(v1, 'u1'), v1);
  assert.equal(withView(v1, '').length, 1);
  const full = Array.from({ length: MAX_STORY_VIEWS }, (_, i) => ({ userId: `u${i + 10}` }));
  assert.equal(withView(full, 'new').length, MAX_STORY_VIEWS);
});

test('her notice says who took it down and why', () => {
  const n = removedNotice({ byName: 'Cyra', label: 'Not about our work', note: 'Personal photo' });
  assert.equal(n.title, 'Your story was taken down');
  assert.equal(n.message, 'Cyra took down your story: Not about our work — "Personal photo".');
  assert.equal(removedNotice({ label: 'Something else' }).message, 'The Creative Director took down your story: Something else.');
});

test('where her files go in Dropbox: a month folder, her first name kept tidy, a video\'s picture next to it', () => {
  const p = storyPath({ root: '/Team N Works', day: '2026-12-11', who: 'Nihala / K: "x"', stamp: '101530', ext: 'mp4' });
  assert.equal(p, '/Team N Works/Stories/2026-12/Story 2026-12-11 Nihala 101530.mp4');
  assert.equal(posterPathOf(p), '/Team N Works/Stories/2026-12/Story 2026-12-11 Nihala 101530 (cover).jpg');
  assert.equal(profilePhotoPath({ root: '/R', day: '2026-12-11', who: '', stamp: '090000', ext: 'jpg' }), '/R/Profile photos/Artist 2026-12-11 090000.jpg');
  assert.equal(STORY_MS, 24 * 3600e3);
});

test('a story\'s address: one viewer, its part, the app or not; tampered or old ones refused; the same all hour', () => {
  const secret = 's3cret';
  const at = Date.UTC(2026, 11, 11, 5, 10);
  const t = signStoryFileToken({ storyId: '64b0000000000000000000ff', part: 'poster', viewer: EMP, app: true }, { secret, now: at });
  assert.deepEqual(verifyStoryFileToken(t, { secret, now: at }), { storyId: '64b0000000000000000000ff', part: 'poster', viewer: EMP, app: true });
  // the same address all the hour (a picture is kept), good 2–3 hours
  assert.equal(signStoryFileToken({ storyId: '64b0000000000000000000ff', part: 'poster', viewer: EMP, app: true }, { secret, now: at + 40 * 60e3 }), t);
  assert.equal(verifyStoryFileToken(t, { secret, now: at + 2.8 * 3600e3 }).storyId, '64b0000000000000000000ff');
  assert.deepEqual(verifyStoryFileToken(t, { secret, now: at + 3 * 3600e3 }), { error: 'expired' });
  assert.deepEqual(verifyStoryFileToken(t, { secret: 'other', now: at }), { error: 'bad' });
  const [payload, sig] = t.split('.');
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url').toString()), v: '64b000000000000000000002' })).toString('base64url');
  assert.deepEqual(verifyStoryFileToken(`${forged}.${sig}`, { secret, now: at }), { error: 'bad' });
  assert.deepEqual(verifyStoryFileToken('x', { secret, now: at }), { error: 'bad' });
  assert.deepEqual(verifyStoryFileToken(t, { secret: '', now: at }), { error: 'bad' });
  const web = signStoryFileToken({ storyId: '64b0000000000000000000ff', viewer: EMP }, { secret, now: at });
  assert.deepEqual(verifyStoryFileToken(web, { secret, now: at }), { storyId: '64b0000000000000000000ff', part: 'file', viewer: EMP, app: false });
  assert.throws(() => signStoryFileToken({ storyId: 'a', viewer: EMP }, { secret: '' }));
});

test('the photo she set herself is known by its address; HR\'s is not', () => {
  const token = newPhotoToken();
  assert.match(token, /^[a-f0-9]{32}$/);
  assert.notEqual(newPhotoToken(), token);
  assert.equal(profilePhotoTokenOf(`https://api.example.com/api/artist-portfolio/photos/${token}`), token);
  assert.equal(profilePhotoTokenOf(`http://127.0.0.1:5001/api/artist-portfolio/photos/${token}?v=2`), token);
  assert.equal(profilePhotoTokenOf('https://res.cloudinary.com/demo/image/upload/v1/team_n_crm/abc.jpg'), ''); // HR's
  assert.equal(profilePhotoTokenOf('/api/artist-portfolio/photos/xyz'), '');
  assert.equal(profilePhotoTokenOf(''), '');
});

test('the Stories tab filters: an artist id, a month, photo / video, a page — anything else ignored', () => {
  assert.deepEqual(cleanLibraryQuery({}), { artist: '', month: '', type: '', page: 1 });
  assert.deepEqual(cleanLibraryQuery({ artist: EMP, month: '2026-12', type: 'video', page: '3' }), { artist: EMP, month: '2026-12', type: 'video', page: 3 });
  assert.deepEqual(cleanLibraryQuery({ artist: 'abc', month: '2026-13', type: 'reel', page: '-2' }), { artist: '', month: '', type: '', page: 1 });
  assert.deepEqual(cleanLibraryQuery({ artist: { $ne: null }, month: ['2026-12'], page: 'x' }), { artist: '', month: '', type: '', page: 1 });
  assert.equal(cleanLibraryQuery({ page: 99999 }).page, 1000);
  assert.equal(cleanLibraryQuery({ page: '2.7' }).page, 2);
});

test('a month in India time: from its first midnight to the next month\'s', () => {
  const dec = istMonthRange('2026-12');
  assert.equal(dec.from.toISOString(), '2026-11-30T18:30:00.000Z');
  assert.equal(dec.to.toISOString(), '2026-12-31T18:30:00.000Z');
  assert.equal(istMonthRange('2027-01').to.toISOString(), '2027-01-31T18:30:00.000Z');
});

test('a photo she set herself (so she may take it off): her Cloudinary one, or her older one at our address — never HR\'s', () => {
  const own = 'https://res.cloudinary.com/demo/image/upload/v1734700000/team_n_profile_photos/artist_64b000000000000000000001_20261221101500_a1b2c3.jpg';
  assert.equal(isOwnProfilePhoto(own), true);
  assert.equal(isOwnProfilePhoto(own.replace('/v1734700000', '/c_limit,w_800/v1734700000')), true); // with a transformation
  assert.equal(isOwnProfilePhoto(`https://api.example.com/api/artist-portfolio/photos/${'a1'.repeat(16)}`), true);
  assert.equal(isOwnProfilePhoto('https://res.cloudinary.com/demo/image/upload/v1/team_n_crm/abc.jpg'), false); // HR's
  assert.equal(isOwnProfilePhoto('http://res.cloudinary.com/demo/image/upload/v1/team_n_profile_photos/a.jpg'), false); // not https
  assert.equal(isOwnProfilePhoto('https://evil.example.com/team_n_profile_photos/a.jpg'), false);
  assert.equal(isOwnProfilePhoto('https://res.cloudinary.com/demo/image/upload/v1/team_n_profile_photos/a.jpg?x=1'), false);
  assert.equal(isOwnProfilePhoto(''), false);
  assert.equal(isOwnProfilePhoto(null), false);
});
