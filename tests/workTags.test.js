// Pure unit tests: node --test tests/workTags.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { looksOf, workTags } from '../utils/workTags.js';

test('the look from the services and packages, whole words only, any case', () => {
  assert.deepEqual(looksOf(['Bridal Makeup (Muhurtham)', 'Reception Look']), ['bridal', 'reception']);
  assert.deepEqual(looksOf(['HALDI + Mehndi combo']), ['haldi', 'mehendi']);
  assert.deepEqual(looksOf(['Saree Draping', 'Hair Styling']), ['saree draping', 'hairstyle']);
  assert.deepEqual(looksOf(['Hair & Makeup']), ['hairstyle']);
  assert.deepEqual(looksOf(['Baby shower makeup']), ['baby shower']);
  assert.deepEqual(looksOf(['Pre-wedding shoot']), ['photoshoot']);
  assert.deepEqual(looksOf(['Brideshead package']), [], '"bride" inside another word is not a look');
  assert.deepEqual(looksOf([]), []);
  assert.deepEqual(looksOf(undefined), []);
});

test('the tags: looks, district, month and brand, as ordinary keywords', () => {
  assert.deepEqual(workTags({ services: ['Bridal Makeup', 'Engagement'], district: 'Kozhikode', day: '2026-11-21', brand: 'main' }), ['bridal', 'engagement', 'kozhikode', '2026-11', 'main']);
  assert.deepEqual(workTags({ services: ['Party makeup'], day: 'not a day' }), ['party']);
  assert.deepEqual(workTags({}), []);
  assert.deepEqual(workTags({ district: '  Ernakulam  ', brand: 'Kerala' }), ['ernakulam', 'kerala']);
  assert.ok(workTags({ district: 'x'.repeat(90) }).every((t) => t.length <= 40), 'never a keyword too long to save');
});
