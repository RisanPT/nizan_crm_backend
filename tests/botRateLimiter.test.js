// The bot rate limiter (sliding window, in memory): node --test tests/botRateLimiter.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRateLimiter, rateLimitConfig } from '../utils/botRateLimiter.js';

const clock = (start = 1_000_000) => {
  let t = start;
  return { now: () => t, advance: (ms) => (t += ms) };
};

test('calls up to the limit pass, the next is refused with the seconds to wait', () => {
  const c = clock();
  const rl = createRateLimiter({ limit: 3, windowMs: 60_000, now: c.now });
  assert.deepEqual([rl.hit('a').allowed, rl.hit('a').allowed, rl.hit('a').allowed], [true, true, true]);
  const refused = rl.hit('a');
  assert.equal(refused.allowed, false);
  assert.equal(refused.remaining, 0);
  assert.equal(refused.retryAfterSeconds, 60);
  c.advance(20_000);
  assert.equal(rl.hit('a').retryAfterSeconds, 40);
});

test('the window slides: the oldest call leaving it frees one place', () => {
  const c = clock();
  const rl = createRateLimiter({ limit: 2, windowMs: 10_000, now: c.now });
  rl.hit('a');
  c.advance(6_000);
  rl.hit('a');
  assert.equal(rl.hit('a').allowed, false);
  c.advance(4_001); // the first call is now outside the window, the second is not
  assert.equal(rl.hit('a').allowed, true);
  assert.equal(rl.hit('a').allowed, false);
});

test('each key has its own count, and a refused call is not counted', () => {
  const c = clock();
  const rl = createRateLimiter({ limit: 1, windowMs: 1_000, now: c.now });
  assert.equal(rl.hit('a').allowed, true);
  assert.equal(rl.hit('b').allowed, true);
  assert.equal(rl.hit('a').allowed, false);
  c.advance(1_001);
  assert.equal(rl.hit('a').allowed, true); // refusals did not push the window out
});

test('remaining counts down, reset clears a key and idle keys are forgotten', () => {
  const c = clock();
  const rl = createRateLimiter({ limit: 3, windowMs: 1_000, now: c.now });
  assert.equal(rl.hit('a').remaining, 2);
  assert.equal(rl.hit('a').remaining, 1);
  rl.reset('a');
  assert.equal(rl.hit('a').remaining, 2);
  assert.equal(rl.size(), 1);
  c.advance(2_000);
  assert.equal(rl.size(), 0);
});

test('limits come from the environment, with safe defaults for anything missing or wrong', () => {
  assert.deepEqual(rateLimitConfig({}), { api: { limit: 60, windowMs: 60_000 }, login: { limit: 10, windowMs: 300_000 } });
  const cfg = rateLimitConfig({ BOT_RATE_LIMIT_MAX: '5', BOT_RATE_LIMIT_WINDOW_SECONDS: '30', BOT_LOGIN_MAX: 'x', BOT_LOGIN_WINDOW_SECONDS: '-1' });
  assert.deepEqual(cfg, { api: { limit: 5, windowMs: 30_000 }, login: { limit: 10, windowMs: 300_000 } });
});
