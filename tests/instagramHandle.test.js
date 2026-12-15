// Pure unit tests: node --test tests/instagramHandle.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInstagramHandle, handlesInCaption } from '../utils/instagramHandle.js';

test('a handle however it is typed: @Name, name, a profile link — stored lower case without the @', () => {
  for (const typed of ['@Nihala.Makeover', 'nihala.makeover', '  @@nihala.makeover ', 'https://www.instagram.com/nihala.makeover/', 'instagram.com/Nihala.Makeover?igsh=abc', 'http://m.instagram.com/nihala.makeover/']) {
    assert.deepEqual(parseInstagramHandle(typed), { ok: true, handle: 'nihala.makeover' }, typed);
  }
});

test('clearing it is allowed; nonsense is refused with the reason', () => {
  assert.deepEqual(parseInstagramHandle(''), { ok: true, handle: '' });
  assert.deepEqual(parseInstagramHandle('@'), { ok: true, handle: '' });
  assert.deepEqual(parseInstagramHandle(null), { ok: true, handle: '' });
  for (const bad of ['two words', 'a'.repeat(31), 'name!', '.dot', 'dot.', 'a..b', 'emoji😀']) {
    const r = parseInstagramHandle(bad);
    assert.equal(r.ok, false, bad);
    assert.match(r.message, /Instagram handle/);
  }
  assert.equal(parseInstagramHandle(42).ok, false);
  assert.equal(parseInstagramHandle({ $ne: '' }).ok, false, 'an object is never a handle');
});

test('the handles a caption tags: each once, lower case, in order; e-mail addresses are not tags', () => {
  const caption = 'Bride glow ✨ Makeup: @Nihala.Makeover · Hair: @hair_by_anu. Drape @nihala.makeover again! Mail us at hello@teamn.in #bridal';
  assert.deepEqual(handlesInCaption(caption), ['nihala.makeover', 'hair_by_anu']);
  assert.deepEqual(handlesInCaption('(@a.b)\n@c_d'), ['a.b', 'c_d']);
  assert.deepEqual(handlesInCaption(''), []);
  assert.deepEqual(handlesInCaption(undefined), []);
  assert.deepEqual(handlesInCaption('no tags here'), []);
});
