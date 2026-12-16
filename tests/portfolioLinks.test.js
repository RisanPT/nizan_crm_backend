// Pure unit tests: node --test tests/portfolioLinks.test.js
// The Dropbox links Marketing / the Creative Director paste into the Artist Gallery (utils/portfolioLinks.js), and where a gallery
// work came from (utils/artistPortfolio.js sourceOf).
import test from 'node:test';
import assert from 'node:assert/strict';
import { FOLDER_FILE_UNREAD, MAX_LINKS_PER_ADD, WHOLE_FOLDER, folderFileOf, parseDropboxLinks, parseDropboxMedia, splitLinks } from '../utils/portfolioLinks.js';
import { myPostView, othersPostView, sourceOf } from '../utils/artistPortfolio.js';

test('a photo or video link → the link as pasted and the file itself (raw=1); rlkey kept, dl dropped', () => {
  const p = parseDropboxMedia('https://www.dropbox.com/scl/fi/abc123/Meera%20Bridal.jpg?rlkey=xyz&dl=0');
  assert.deepEqual(p, {
    link: 'https://www.dropbox.com/scl/fi/abc123/Meera%20Bridal.jpg?rlkey=xyz',
    fileUrl: 'https://www.dropbox.com/scl/fi/abc123/Meera%20Bridal.jpg?rlkey=xyz&raw=1',
    fileName: 'Meera Bridal.jpg',
    mediaType: 'image',
  });
  assert.equal(parseDropboxMedia('https://www.dropbox.com/s/q1w2/reel.MOV?dl=1').mediaType, 'video');
  assert.equal(parseDropboxMedia('https://dl.dropboxusercontent.com/s/q1w2/clip.mp4').fileUrl, 'https://dl.dropboxusercontent.com/s/q1w2/clip.mp4');
});

test('refused in plain words: not a link, not Dropbox, http, a folder, a file the gallery cannot show', () => {
  assert.match(parseDropboxMedia('meera bridal').error, /not a link/);
  assert.match(parseDropboxMedia('https://drive.google.com/file/d/1/x.jpg').error, /Only Dropbox/);
  assert.match(parseDropboxMedia('http://www.dropbox.com/s/a/x.jpg').error, /https/);
  assert.match(parseDropboxMedia('https://www.dropbox.com/scl/fo/abc/folder?rlkey=1').error, /folder/);
  assert.match(parseDropboxMedia('https://www.dropbox.com/sh/abc/xyz').error, /folder/);
  assert.match(parseDropboxMedia('https://www.dropbox.com/s/a/brief.pdf').error, /not a photo or a video/);
  assert.match(parseDropboxMedia('https://evil.com.dropbox.com.attacker.io/s/a/x.jpg').error, /Only Dropbox/);
});

test('one file inside a shared folder is taken (its own key and name in the link); a whole folder is not', () => {
  // the link Dropbox gives a photo opened inside a shared folder
  const inFolder = 'https://www.dropbox.com/scl/fo/apq1/ACjw77/Bride%20look%201.JPG?rlkey=r1&st=x9&dl=0';
  const p = parseDropboxMedia(inFolder);
  assert.equal(p.error, undefined);
  assert.equal(p.fileName, 'Bride look 1.JPG');
  assert.equal(p.mediaType, 'image');
  assert.equal(p.link, 'https://www.dropbox.com/scl/fo/apq1/ACjw77/Bride%20look%201.JPG?rlkey=r1&st=x9');
  assert.equal(p.fileUrl, 'https://www.dropbox.com/scl/fo/apq1/ACjw77/Bride%20look%201.JPG?rlkey=r1&st=x9&dl=1');
  assert.deepEqual(p.folderFile, { folderUrl: '', name: 'Bride look 1.JPG', path: '/Bride look 1.JPG', inPath: true });
  assert.equal(parseDropboxMedia('https://www.dropbox.com/sh/abc/AAx1/clip.mov?dl=0').mediaType, 'video');
  // the folder's page opened on a file: only Dropbox can say which file — refused unless the server can ask it
  const prev = parseDropboxMedia('https://www.dropbox.com/scl/fo/apq1/h?rlkey=r1&preview=reel.mp4&dl=0');
  assert.equal(prev.error, FOLDER_FILE_UNREAD);
  assert.deepEqual(prev.folderFile, { folderUrl: 'https://www.dropbox.com/scl/fo/apq1/h?rlkey=r1', name: 'reel.mp4', path: '/reel.mp4', inPath: false });
  // a whole folder; a file that is not a photo / video; tricks
  assert.equal(parseDropboxMedia('https://www.dropbox.com/scl/fo/apq1/h?rlkey=r1&dl=0').error, WHOLE_FOLDER);
  assert.match(parseDropboxMedia('https://www.dropbox.com/scl/fo/apq1/AC1/brief.pdf?rlkey=r1').error, /not a photo or a video/);
  assert.equal(folderFileOf('https://www.dropbox.com/scl/fo/apq1/h?rlkey=r1&preview=..'), null);
  assert.equal(folderFileOf('https://www.dropbox.com/scl/fo/apq1/h?rlkey=r1&preview=a%2Fb.jpg'), null);
  assert.equal(folderFileOf('https://www.dropbox.com/scl/fi/abc/a.jpg?rlkey=1'), null, 'a file link is not a folder');
  const r = parseDropboxLinks([inFolder, 'https://www.dropbox.com/scl/fo/apq1/h?rlkey=r1&preview=reel.mp4']);
  assert.equal(r.items.length, 1);
  assert.equal(r.refused[0].folderFile.name, 'reel.mp4');
});

test('pasted text → its links once each (spaces, new lines, commas); refused ones named; at most 20 at a time', () => {
  assert.deepEqual(splitLinks('a  b\nc, a'), ['a', 'b', 'c']);
  const r = parseDropboxLinks(`https://www.dropbox.com/s/1/a.jpg
https://www.dropbox.com/s/1/a.jpg?dl=0
https://www.dropbox.com/scl/fo/f/x?rlkey=1, https://www.dropbox.com/s/2/b.mp4`);
  assert.deepEqual(r.items.map((i) => i.fileName), ['a.jpg', 'b.mp4']);
  assert.deepEqual(r.refused.map((x) => x.reason), ['The same file twice.', WHOLE_FOLDER]);
  const many = parseDropboxLinks(Array.from({ length: 25 }, (_, i) => `https://www.dropbox.com/s/${i}/p${i}.jpg`).join('\n'));
  assert.equal(many.items.length, MAX_LINKS_PER_ADD);
  assert.equal(many.refused.length, 5);
});

test('a gallery work says where it came from: a Dropbox work, else an Instagram post', () => {
  assert.equal(sourceOf({ source: 'dropbox' }), 'dropbox');
  assert.equal(sourceOf({}), 'instagram');
  assert.equal(myPostView({ _id: 'a', source: 'dropbox', fileName: 'x.jpg', portfolioThumbUrl: 'https://res.cloudinary.com/x.jpg' }).source, 'dropbox');
  const o = othersPostView({ _id: 'b', mediaType: 'video', fileName: 'r.mp4', source: 'dropbox', artistIds: [] });
  assert.equal(o.source, 'dropbox');
  assert.equal('fileName' in o, false, 'never on Other Artists — it may carry the bride\'s name');
  assert.equal(othersPostView({ _id: 'b', mediaType: 'video', fileName: 'r.mp4', source: 'dropbox', artistIds: [] }, new Map(), { withWork: true, clients: new Map() }).fileName, 'r.mp4', 'the gallery');
});
