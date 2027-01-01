// Pure unit tests: node --test tests/clientMedia.test.js — the bride's own photos / videos through a Dropbox upload link.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CLIENT_FOLDER, MAX_CLIENT_FILES, clientFolderPath, countKinds, fileView, filesOf, kindsText, newSince, receivedNotice, uploadPageTitle } from '../utils/clientMedia.js';

const booking = { bookingNumber: 'BK-7', customerName: 'Amina K', service: 'Bridal' };

test('her folder sits inside the work folder (its first day), as "From the client"', () => {
  assert.equal(CLIENT_FOLDER, 'From the client');
  // Artist → Month → Bride (2026-12-28): in the lead artist's folder of the bride
  assert.equal(clientFolderPath('/Team N Works', booking, '2026-12-05', 'Anagha'), '/Team N Works/Anagha/December 2026/Amina K 5 Dec 26/From the client');
  assert.equal(clientFolderPath('/Team N Works/', booking, '2026-12-05', 'Anagha'), '/Team N Works/Anagha/December 2026/Amina K 5 Dec 26/From the client', 'no double slash');
  assert.equal(clientFolderPath('/Team N Works', booking, '2026-12-05'), '/Team N Works/Not assigned/December 2026/Amina K 5 Dec 26/From the client', 'nobody assigned yet');
  assert.equal(clientFolderPath('/Team N Works', booking, '2026-12-05', 'Anagha', { nth: 2 }), '/Team N Works/Anagha/December 2026/Amina K 5 Dec 26 (2)/From the client', 'another Amina K that day');
});

test('the upload page title names her, and is never longer than Dropbox takes', () => {
  assert.equal(uploadPageTitle(booking), "Team N Makeovers · Amina K's photos & videos");
  assert.equal(uploadPageTitle({}), 'Team N Makeovers · your photos & videos');
  assert.ok(uploadPageTitle({ customerName: 'x'.repeat(400) }).length <= 140);
});

test('folder entries → her files: files only, kinds by name, newest first, capped', () => {
  const entries = [
    { '.tag': 'folder', name: 'Sub', path_display: '/a/Sub' },
    { '.tag': 'file', name: 'IMG_1.JPG', path_display: '/a/IMG_1.JPG', size: 2_000_000, server_modified: '2026-12-10T10:00:00Z' },
    { '.tag': 'file', name: 'clip.mov', path_display: '/a/clip.mov', size: 90_000_000, server_modified: '2026-12-10T12:00:00Z' },
    { '.tag': 'file', name: 'notes.pdf', path_display: '/a/notes.pdf', size: 10, client_modified: '2026-12-09T12:00:00Z' },
    { '.tag': 'file', name: '', path_display: '/a/' },
  ];
  const files = filesOf(entries);
  assert.deepEqual(files.map((f) => [f.name, f.kind]), [['clip.mov', 'video'], ['IMG_1.JPG', 'picture'], ['notes.pdf', 'other']]);
  assert.equal(files[0].path, '/a/clip.mov');
  assert.ok(files[0].at instanceof Date);
  assert.deepEqual(filesOf(null), []);
  const many = Array.from({ length: MAX_CLIENT_FILES + 20 }, (_, i) => ({ '.tag': 'file', name: `p${i}.jpg`, path_display: `/a/p${i}.jpg` }));
  assert.equal(filesOf(many).length, MAX_CLIENT_FILES);
});

test('counts and the words for them', () => {
  const files = [{ kind: 'picture' }, { kind: 'picture' }, { kind: 'video' }, { kind: 'other' }];
  assert.deepEqual(countKinds(files), { photos: 2, videos: 1, other: 1 });
  assert.equal(kindsText(countKinds(files)), '2 photos, 1 video and 1 other file');
  assert.equal(kindsText({ photos: 1 }), '1 photo');
  assert.equal(kindsText({ photos: 3, videos: 2 }), '3 photos and 2 videos');
  assert.equal(kindsText({}), 'nothing');
});

test('new files: only those beyond what Marketing was told about; files taken out never tell twice', () => {
  const f = (n) => Array.from({ length: n }, (_, i) => ({ name: `f${i}` }));
  assert.equal(newSince(f(3), 0).length, 3);
  assert.deepEqual(newSince(f(5), 3).map((x) => x.name), ['f0', 'f1'], 'the newest ones (the list is newest first)');
  assert.deepEqual(newSince(f(2), 3), []);
  assert.deepEqual(newSince(f(3), 3), []);
  assert.equal(newSince(f(2), undefined).length, 2);
});

test('the notice to Marketing names her, what came, and her "OK to post"', () => {
  const fresh = [{ kind: 'picture' }, { kind: 'video' }];
  const yes = receivedNotice({ booking, fresh, consent: 'yes' });
  assert.equal(yes.title, 'Photos and videos from a client');
  assert.equal(yes.body, 'Amina K (#BK-7) sent 1 photo and 1 video. She said yes to posting.');
  assert.match(receivedNotice({ booking, fresh, consent: 'no' }).body, /NO to posting/);
  assert.match(receivedNotice({ booking: {}, fresh }).body, /^A client sent .* Nobody has asked her about posting yet\.$/);
});

test('a file as the app sees it: never the Dropbox path; showable only when the app can show or play it', () => {
  const v = fileView({ path: '/secret/x.jpg', name: 'x.jpg', size: 3 * 1024 ** 2, kind: 'picture', at: null });
  assert.equal(v.path, undefined);
  assert.deepEqual([v.name, v.sizeLabel, v.kind, v.showable], ['x.jpg', '3 MB', 'picture', true]);
  assert.equal(fileView({ name: 'raw.HEIC', kind: 'picture' }).showable, false, 'HEIC is downloaded, not shown');
  assert.equal(fileView({ name: 'film.mp4', kind: 'video' }).showable, true);
});
