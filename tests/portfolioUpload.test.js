import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHUNK_BYTES, MAX_VIDEO_BYTES, MAX_EDITED_PHOTO_BYTES, cleanUploadFile, mediaKindOfBytes, pieceRefusal, finishRefusal, rawVideoName, safeFileName, uploadView,
} from '../utils/portfolioUpload.js';

const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom'), Buffer.alloc(20)]);
const mov = Buffer.concat([Buffer.from([0, 0, 0, 0x14]), Buffer.from('ftypqt  '), Buffer.alloc(20)]);
const heic = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic'), Buffer.alloc(20)]);
const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20)]);
const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(20)]);

test('raw = her videos only; edited = a photo or a film the app plays; sizes have limits', () => {
  assert.deepEqual(cleanUploadFile('raw', { fileName: 'IMG_4410.MOV', size: 1000 }).value, { name: 'IMG_4410.mov', ext: 'mov', mediaType: 'video', size: 1000 });
  assert.equal(cleanUploadFile('raw', { fileName: 'clip.mkv', size: 5 }).value.mediaType, 'video', 'a phone clip is kept, not played');
  assert.match(cleanUploadFile('raw', { fileName: 'IMG_1.jpg', size: 5 }).message, /Only videos go here/);
  assert.equal(cleanUploadFile('raw', { fileName: 'IMG_1.jpg', size: 5 }).status, 415);
  assert.equal(cleanUploadFile('raw', { fileName: 'big.mp4', size: MAX_VIDEO_BYTES + 1 }).status, 413);
  assert.match(cleanUploadFile('raw', { fileName: 'a.mp4', size: 0 }).message, /empty/);
  assert.match(cleanUploadFile('raw', { fileName: 'a.mp4', size: 'x' }).message, /empty/);
  assert.match(cleanUploadFile('raw', { size: 5 }).message, /Choose the file/);
  assert.equal(cleanUploadFile('edited', { fileName: 'Amina final.jpg', size: 5 }).value.mediaType, 'image');
  assert.equal(cleanUploadFile('edited', { fileName: 'Amina reel.mp4', size: 5 }).value.mediaType, 'video');
  assert.equal(cleanUploadFile('edited', { fileName: 'raw.mkv', size: 5 }).status, 415, 'a film the app cannot play');
  assert.equal(cleanUploadFile('edited', { fileName: 'huge.png', size: MAX_EDITED_PHOTO_BYTES + 1 }).status, 413);
  assert.equal(cleanUploadFile('other', { fileName: 'a.mp4', size: 5 }).ok, false);
});

test('what a file is comes from its first bytes — a HEIC photo is not a video though both say "ftyp"', () => {
  assert.equal(mediaKindOfBytes(mp4), 'video');
  assert.equal(mediaKindOfBytes(mov), 'video');
  assert.equal(mediaKindOfBytes(webm), 'video');
  assert.equal(mediaKindOfBytes(heic), 'image');
  assert.equal(mediaKindOfBytes(jpg), 'image');
  assert.equal(mediaKindOfBytes(Buffer.from('hello world, not media')), null);
  assert.equal(mediaKindOfBytes(null), null);
});

test('a piece starts where the last ended; full-size but the last; the first must be what the file says it is', () => {
  const up = { state: 'open', offset: 0, size: CHUNK_BYTES + 10, mediaType: 'video' };
  assert.equal(pieceRefusal(up, { offset: 0, length: CHUNK_BYTES, firstBytes: mp4 }), null);
  assert.deepEqual(pieceRefusal({ ...up, offset: CHUNK_BYTES }, { offset: 0, length: CHUNK_BYTES, firstBytes: mp4 }), { message: 'That piece does not follow the last one.', status: 409, offset: CHUNK_BYTES });
  assert.equal(pieceRefusal(up, { offset: 0, length: 100, firstBytes: mp4 }).status, 400, 'not the last piece: full size');
  assert.equal(pieceRefusal(up, { offset: 0, length: CHUNK_BYTES + 1, firstBytes: mp4 }).status, 413);
  assert.equal(pieceRefusal({ ...up, offset: CHUNK_BYTES }, { offset: CHUNK_BYTES, length: 10 }), null, 'the last piece, any size');
  assert.equal(pieceRefusal({ ...up, offset: CHUNK_BYTES }, { offset: CHUNK_BYTES, length: 11 }).status, 400, 'past the end');
  assert.equal(pieceRefusal(up, { offset: 0, length: 0 }).status, 400);
  assert.equal(pieceRefusal(up, { offset: Number.NaN, length: 5 }).status, 400);
  const notVideo = pieceRefusal(up, { offset: 0, length: CHUNK_BYTES, firstBytes: jpg });
  assert.deepEqual([notVideo.status, notVideo.fatal, notVideo.message], [415, true, 'That file is not a video.']);
  assert.equal(pieceRefusal({ ...up, mediaType: 'image', size: 30 }, { offset: 0, length: 30, firstBytes: mp4 }).message, 'That file is not a photo.');
  assert.equal(pieceRefusal({ ...up, state: 'cancelled' }, { offset: 0, length: 5 }).status, 410);
});

test('finished only with every byte in, once', () => {
  assert.equal(finishRefusal({ state: 'open', offset: 10, size: 10 }), null);
  assert.match(finishRefusal({ state: 'open', offset: 5, size: 10 }).message, /50%/);
  assert.match(finishRefusal({ state: 'done', offset: 10, size: 10 }).message, /in already/);
  assert.equal(finishRefusal({ state: 'finishing', offset: 10, size: 10 }).status, 409);
});

test('names: hers says the day and who; a file name is made safe and keeps its type', () => {
  assert.equal(rawVideoName({ day: '2026-12-05', who: 'Nihala', stamp: '101530', ext: 'mov' }), 'Video 2026-12-05 Nihala 101530.mov');
  assert.equal(safeFileName('../a/b:c*.MP4'), '.. a b c.mp4');
  assert.equal(safeFileName('.mp4', 'Video'), 'Video.mp4');
  assert.equal(safeFileName(`${'x'.repeat(200)}.jpg`).length, 84);
  assert.deepEqual(Object.keys(uploadView({ _id: 'u1', kind: 'raw', fileName: 'a.mp4', mediaType: 'video', size: 9, offset: 0, state: 'open' })), ['id', 'kind', 'fileName', 'mediaType', 'size', 'offset', 'state', 'chunkBytes']);
});
