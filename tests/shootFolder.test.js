import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as F from '../utils/shootFolder.js';

test('shoot numbers and folders: own shoots under Shoots/, booking shoots inside the work folder', () => {
  assert.equal(F.shootCode(42), 'SH-0042');
  assert.equal(F.shootCode(12345), 'SH-12345');
  const own = F.shootFolderPath('/Team N Works/', { code: 'SH-0042', title: 'Model lookbook: Dec/Jan', shootDate: '2026-12-20' });
  assert.equal(own, '/Team N Works/Shoots/2026-12/2026-12-20 · SH-0042 · Model lookbook- Dec-Jan');
  // a shoot linked to a booking: in the LEAD artist's folder of the bride (Artist → Month → Bride)
  const shoot = { code: 'SH-0043', title: 'Hindu bride', shootDate: '2026-12-21' };
  const booking = { bookingNumber: 'BK-1234', customerName: 'Amina', service: 'Bridal Makeup' };
  const booked = F.shootFolderPath('/Team N Works', shoot, booking, { lead: 'Anagha', days: ['2026-12-21'] });
  assert.equal(booked, '/Team N Works/Anagha/December 2026/Amina 21 Dec 26/Shoot · SH-0043 · Hindu bride');
  // nobody assigned yet; a 2-day bride: beside her Raw / Edited / Client uploads, never in a day's folder (2027-01-01)
  assert.equal(F.shootFolderPath('/Team N Works', shoot, booking), '/Team N Works/Not assigned/December 2026/Amina 21 Dec 26/Shoot · SH-0043 · Hindu bride');
  assert.equal(
    F.shootFolderPath('/Team N Works', shoot, booking, { lead: 'Anagha', days: ['2026-12-20', '2026-12-21'] }),
    '/Team N Works/Anagha/December 2026/Amina 20 Dec 26/Shoot · SH-0043 · Hindu bride',
  );
  assert.equal(F.subPath(own, 'raw'), `${own}/01 Raw`);
  assert.equal(F.subPath(own, 'final'), `${own}/03 Final`);
});

test('file names: edit versions, finals, talent documents', () => {
  assert.equal(F.editFileName({ title: 'Reel 1', version: 2, editor: 'Asha', day: '2026-12-21', ext: 'mp4' }), 'Reel 1 v2 · Asha · 2026-12-21.mp4');
  assert.equal(F.finalFileName({ title: 'Reel 1', shootTitle: 'Model lookbook', ext: 'mov' }), 'Reel 1 · Model lookbook.mov');
  assert.equal(F.talentDocPath({ root: '/Team N Works', kind: 'model', name: 'Riya K', label: 'Release', code: 'SH-0042', day: '2026-12-18' }), '/Team N Works/Talent Docs/Models/Riya K/Release · SH-0042 · 2026-12-18.pdf');
  assert.equal(F.talentDocPath({ root: '/x', kind: 'weird', name: '', label: 'Agreement' }), '/x/Talent Docs/Others/Unnamed/Agreement.pdf');
  assert.equal(F.extOf('a.MP4'), 'mp4');
  assert.equal(F.extOf('noext'), '');
});

test('a desktop file finds its edit by name — Reel 1 is never Reel 10', () => {
  const edits = [{ id: 'r1', title: 'Reel 1' }, { id: 'r10', title: 'Reel 10' }, { id: 's1', title: 'Still 1' }, { id: 'st2', title: 'Story 2' }];
  const m = (n) => F.matchEditByName(n, edits)?.id ?? null;
  assert.equal(m('Reel 1 v2 · Asha.mp4'), 'r1');
  assert.equal(m('reel1_final.mov'), 'r1');
  assert.equal(m('REEL 1.mp4'), 'r1');
  assert.equal(m('Reel 10 v1.mp4'), 'r10');
  assert.equal(m('reel-10.mp4'), 'r10');
  assert.equal(m('Reel 11.mp4'), null);
  assert.equal(m('Still 1.jpg'), 's1');
  assert.equal(m('Story 2 v3.jpg'), 'st2');
  assert.equal(m('IMG_2231.mov'), null);
  assert.equal(m('my Reel 1.mp4'), null); // the title must start the name
});

test('camera / computer junk is not footage', () => {
  for (const n of ['.DS_Store', 'Thumbs.db', 'desktop.ini', '._C0001.MP4', '.dropbox', '']) assert.equal(F.isFootageFile(n), false, n);
  for (const n of ['C0001.MP4', 'IMG_1.HEIC', 'Reel 1.mp4']) assert.equal(F.isFootageFile(n), true, n);
});

test('a Dropbox link becomes a direct download for Dropbox to fetch; other links stay', () => {
  assert.equal(F.directDownloadUrl('https://www.dropbox.com/scl/fi/abc/v.mp4?rlkey=k&dl=0'), 'https://www.dropbox.com/scl/fi/abc/v.mp4?rlkey=k&dl=1');
  assert.equal(F.directDownloadUrl('https://www.dropbox.com/s/abc/v.mp4?raw=1'), 'https://www.dropbox.com/s/abc/v.mp4?dl=1');
  assert.equal(F.directDownloadUrl('https://drive.google.com/file/d/x/view'), 'https://drive.google.com/file/d/x/view');
  assert.equal(F.directDownloadUrl('not a link'), '');
});
