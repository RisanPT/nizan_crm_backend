// Pure unit tests: node --test tests/portfolioLinks.test.js
// The Dropbox links Marketing / the Creative Director paste into the Artist Gallery (utils/portfolioLinks.js), and where a gallery
// work came from (utils/artistPortfolio.js sourceOf).
import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_LINKS_PER_ADD, parseDropboxLinks, parseDropboxMedia, splitLinks } from '../utils/portfolioLinks.js';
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

test('pasted text → its links once each (spaces, new lines, commas); refused ones named; at most 20 at a time', () => {
  assert.deepEqual(splitLinks('a  b\nc, a'), ['a', 'b', 'c']);
  const r = parseDropboxLinks(`https://www.dropbox.com/s/1/a.jpg
https://www.dropbox.com/s/1/a.jpg?dl=0
https://www.dropbox.com/scl/fo/f/x?rlkey=1, https://www.dropbox.com/s/2/b.mp4`);
  assert.deepEqual(r.items.map((i) => i.fileName), ['a.jpg', 'b.mp4']);
  assert.deepEqual(r.refused.map((x) => x.reason), ['The same file twice.', 'That is a Dropbox folder — share each photo or video itself.']);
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
  assert.equal(o.fileName, 'r.mp4');
});
