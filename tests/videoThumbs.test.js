// Pure unit tests: node --test tests/videoThumbs.test.js
// A Dropbox video's own picture (services/videoThumbs.js): which addresses ffmpeg may read, how it is asked for one frame, and the
// fallbacks (a clip shorter than a second, an address that will not read).
import test from 'node:test';
import assert from 'node:assert/strict';
import { frameArgs, grabFrame, isDropboxSource, sourcesOf } from '../services/videoThumbs.js';

test('only Dropbox\'s own https addresses are handed to ffmpeg', () => {
  for (const ok of ['https://www.dropbox.com/scl/fi/a/x.mp4?rlkey=k&raw=1', 'https://dl.dropboxusercontent.com/s/a/x.mov', 'https://uc8f.dl.dropboxusercontent.com/cd/0/x']) assert.ok(isDropboxSource(ok), ok);
  for (const bad of ['http://www.dropbox.com/x.mp4', 'file:///etc/passwd', 'https://dropbox.com.evil.test/x.mp4', 'https://evil.test/?dropbox.com', 'concat:a|b', '', null]) assert.ok(!isDropboxSource(bad), String(bad));
});

test('ffmpeg is asked for ONE frame, a second in, at most 720 wide, as a JPEG on stdout — over the web protocols only', () => {
  const a = frameArgs('https://www.dropbox.com/x.mp4?raw=1');
  const after = (k) => a[a.indexOf(k) + 1];
  assert.equal(after('-ss'), '1');
  assert.ok(a.indexOf('-ss') < a.indexOf('-i'), 'seek before the input: only the bytes it needs are read');
  assert.equal(after('-i'), 'https://www.dropbox.com/x.mp4?raw=1');
  assert.equal(after('-frames:v'), '1');
  assert.equal(after('-protocol_whitelist'), 'http,https,tls,tcp');
  assert.equal(a.at(-1), 'pipe:1');
  assert.equal(frameArgs('u', 0)[frameArgs('u', 0).indexOf('-ss') + 1], '0');
});

test('a clip shorter than a second gives no frame at 1 s: the very first frame instead', async () => {
  const asked = [];
  const run = async (bin, args) => {
    asked.push(args[args.indexOf('-ss') + 1]);
    return args[args.indexOf('-ss') + 1] === '1' ? Buffer.alloc(0) : Buffer.from([0xff, 0xd8]);
  };
  const jpg = await grabFrame(['https://www.dropbox.com/a.mov?raw=1'], { run, bin: 'ffmpeg' });
  assert.deepEqual([...jpg], [0xff, 0xd8]);
  assert.deepEqual(asked, ['1', '0']);
});

test('an address that will not read: the next one; none reads → the last reason', async () => {
  const urls = [];
  const run = async (bin, args) => {
    const u = args[args.indexOf('-i') + 1];
    urls.push(u);
    if (u.includes('direct')) throw new Error('403 Forbidden');
    return Buffer.from([1]);
  };
  await grabFrame(['https://dl.dropboxusercontent.com/direct', 'https://www.dropbox.com/shared?raw=1'], { run, bin: 'ffmpeg' });
  assert.deepEqual(urls, ['https://dl.dropboxusercontent.com/direct', 'https://www.dropbox.com/shared?raw=1'], 'a failed address is not asked again at 0 s');
  await assert.rejects(grabFrame(['https://dl.dropboxusercontent.com/direct'], { run, bin: 'ffmpeg' }), /403/);
  await assert.rejects(grabFrame([], { run, bin: 'ffmpeg' }), /No address/);
});

test('where ffmpeg reads a video from: its Dropbox file address (no Dropbox key here → no direct link); never anything else', async () => {
  const prev = process.env.DROPBOX_ACCESS_TOKEN;
  process.env.DROPBOX_ACCESS_TOKEN = '';
  try {
    assert.deepEqual(await sourcesOf({ link: 'https://www.dropbox.com/scl/fi/a/x.mp4?rlkey=k', fileUrl: 'https://www.dropbox.com/scl/fi/a/x.mp4?rlkey=k&raw=1', fileName: 'x.mp4' }), ['https://www.dropbox.com/scl/fi/a/x.mp4?rlkey=k&raw=1']);
    assert.deepEqual(await sourcesOf({ link: 'x', fileUrl: 'file:///etc/passwd', fileName: 'x.mp4' }), []);
  } finally {
    process.env.DROPBOX_ACCESS_TOKEN = prev;
  }
});
