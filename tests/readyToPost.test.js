import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanPosted, cleanSkip, draftCaption, instagramPostLink, postView, postedNotice, topHashtags, MAX_POST_NOTE } from '../utils/readyToPost.js';
import { dropboxWorksIn } from '../utils/postConsent.js';

test('the Instagram link: a post or reel, tidied; anything else refused', () => {
  assert.equal(instagramPostLink('https://www.instagram.com/reel/ABC123xyz/?igsh=MTZ'), 'https://www.instagram.com/reel/ABC123xyz/');
  assert.equal(instagramPostLink('instagram.com/teamn/reels/ABC123xyz'), 'https://www.instagram.com/reel/ABC123xyz/'); // no https://
  assert.equal(instagramPostLink('ftp://instagram.com/reel/ABC123xyz'), '');
  assert.equal(instagramPostLink('https://instagram.com/teamn/reels/ABC123xyz'), 'https://www.instagram.com/reel/ABC123xyz/');
  assert.equal(instagramPostLink('https://www.instagram.com/p/Cq9_-AbCd/'), 'https://www.instagram.com/p/Cq9_-AbCd/');
  assert.equal(instagramPostLink('https://www.instagram.com/teamnmakeovers/'), '');
  assert.equal(instagramPostLink('https://www.dropbox.com/reel/ABC123xyz/'), '');
  assert.equal(instagramPostLink(''), '');
});

test('posted: the link, and the day (today by default, never ahead, at most a year back)', () => {
  const today = '2026-12-10';
  const ok = cleanPosted({ link: 'https://www.instagram.com/reel/ABC123xyz/' }, today);
  assert.equal(ok.ok, true);
  assert.equal(ok.value.shortcode, 'ABC123xyz');
  assert.equal(ok.value.postedAt.toISOString(), '2026-12-10T06:30:00.000Z'); // noon IST
  assert.equal(cleanPosted({ link: 'https://www.instagram.com/reel/ABC123xyz/', day: '2026-12-08' }, today).value.postedAt.toISOString(), '2026-12-08T06:30:00.000Z');
  assert.match(cleanPosted({ link: 'nope' }, today).message, /Instagram link/);
  assert.match(cleanPosted({ link: 'https://www.instagram.com/reel/ABC123xyz/', day: '2026-12-11' }, today).message, /not come/);
  assert.match(cleanPosted({ link: 'https://www.instagram.com/reel/ABC123xyz/', day: '2025-11-01' }, today).message, /last year/);
  assert.match(cleanPosted({ link: 'https://www.instagram.com/reel/ABC123xyz/', day: '10-12-2026' }, today).message, /day/);
});

test('not posting: an optional short note', () => {
  assert.deepEqual(cleanSkip({}).value, { note: '' });
  assert.deepEqual(cleanSkip({ note: '  Too long for a reel ' }).value, { note: 'Too long for a reel' });
  assert.match(cleanSkip({ note: 'x'.repeat(MAX_POST_NOTE + 1) }).message, /under/);
});

test('the hashtags used most on recent posts, the most used first', () => {
  assert.deepEqual(topHashtags([['bridal', '#Kerala'], ['#bridal', 'makeup'], ['BRIDAL', 'kerala', 'bad tag!']], 2), ['#bridal', '#kerala']);
  assert.deepEqual(topHashtags([]), []);
  // one post counts a tag once
  assert.deepEqual(topHashtags([['a', 'a', 'a'], ['b'], ['b']], 1), ['#b']);
});

test('the draft caption: the look, who did which part (handle or name), the hashtags — never the bride', () => {
  const c = draftCaption({
    tags: ['Hindu bridal', 'Kochi', 'extra'],
    people: [
      { name: 'Nihala', handle: 'nihala.mua', part: 'makeup' },
      { name: 'Sana', handle: '', part: 'hair' },
      { name: 'Fida', handle: 'fida_art', part: 'makeup' },
      { name: 'Ann', handle: '', part: '' },
    ],
    hashtags: ['#bridal', '#kerala'],
  });
  assert.equal(c, '✨ Hindu bridal · Kochi ✨\n\nMakeup: @nihala.mua, @fida_art\nHair: Sana\nTeam: Ann\n\n#bridal #kerala');
  assert.equal(draftCaption({ people: [{ name: 'Nihala', handle: 'n', part: 'draping' }] }), 'Saree draping: @n');
  assert.equal(draftCaption({}), '');
});

test('the answer as people see it, with the Instagram figures once known', () => {
  assert.equal(postView(null), null);
  assert.equal(postView({}), null);
  const v = postView({ state: 'posted', permalink: 'https://www.instagram.com/reel/X1234/', postedAt: new Date('2026-12-08T06:30:00Z'), byName: 'Riya' }, { views: 900, likes: 40 });
  assert.equal(v.postedDay, '2026-12-08');
  assert.equal(v.views, 900);
  assert.equal(v.comments, null);
  assert.equal(postView({ state: 'skipped', note: 'Full film' }).note, 'Full film');
});

test('the artists are told their video is on Instagram', () => {
  assert.match(postedNotice({ title: 'Reel', work: { customerName: 'Amina' }, day: '2026-12-09' }).body, /"Reel" of Amina's work \(2026-12-09\) was posted/);
  assert.match(postedNotice().body, /^Your video was posted/);
});

test('a work that already carries the bride\'s answer is not looked up again', () => {
  const body = { items: [{ source: 'dropbox', mediaType: 'video', id: 'a', consent: { state: 'yes' } }, { source: 'dropbox', mediaType: 'video', id: 'b' }] };
  assert.deepEqual(dropboxWorksIn(body).map((w) => w.itemId), ['b']);
});
