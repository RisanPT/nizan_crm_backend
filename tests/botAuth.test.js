// The bot's secret, scopes and token: node --test tests/botAuth.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { BOT_SCOPES, bearerOf, generateSecret, hasScope, readBotToken, signBotToken, tokenTtlSeconds, validateScopes } from '../utils/botAuth.js';

const SECRET = 'a-throwaway-secret-for-tests';

test('secrets are long, random and different every time', () => {
  const a = generateSecret();
  const b = generateSecret();
  assert.notEqual(a, b);
  assert.match(a, /^nzb_[0-9a-f]{64}$/);
});

test('scopes: at least one, each known, no repeats', () => {
  assert.equal(validateScopes([]).ok, false);
  assert.equal(validateScopes(undefined).ok, false);
  assert.equal(validateScopes(['leads:write', 'admin:everything']).ok, false);
  assert.deepEqual(validateScopes(['leads:write', 'leads:write']).scopes, ['leads:write']);
  assert.equal(validateScopes(BOT_SCOPES).ok, true);
  assert.equal(hasScope({ scopes: ['alerts:write'] }, 'alerts:write'), true);
  assert.equal(hasScope({ scopes: ['alerts:write'] }, 'leads:write'), false);
  assert.equal(hasScope(null, 'leads:write'), false);
});

test('a bot token reads back to its client id and carries the type bot', () => {
  const token = signBotToken('64b000000000000000000009', SECRET, 900);
  assert.equal(readBotToken(token, SECRET), '64b000000000000000000009');
  assert.equal(jwt.decode(token).typ, 'bot');
  assert.equal(jwt.decode(token).exp - jwt.decode(token).iat, 900);
});

test('a staff token, a client-app token, a forged token and an expired token are not bot tokens', () => {
  assert.equal(readBotToken(jwt.sign({ id: '64b000000000000000000001' }, SECRET), SECRET), null); // a staff token
  assert.equal(readBotToken(jwt.sign({ id: 'x', typ: 'client' }, SECRET), SECRET), null);
  assert.equal(readBotToken(jwt.sign({ typ: 'bot', cid: 'x' }, 'another-secret'), SECRET), null);
  assert.equal(readBotToken(jwt.sign({ typ: 'bot', cid: 'x' }, SECRET, { expiresIn: -10 }), SECRET), null);
  assert.equal(readBotToken(jwt.sign({ typ: 'bot' }, SECRET), SECRET), null); // no client id
  assert.equal(readBotToken('', SECRET), null);
  assert.equal(readBotToken('not.a.token', SECRET), null);
});

test('the token life is short by default and the setting is kept between a minute and an hour', () => {
  assert.equal(tokenTtlSeconds({}), 900);
  assert.equal(tokenTtlSeconds({ BOT_TOKEN_TTL_SECONDS: '300' }), 300);
  assert.equal(tokenTtlSeconds({ BOT_TOKEN_TTL_SECONDS: '5' }), 900);
  assert.equal(tokenTtlSeconds({ BOT_TOKEN_TTL_SECONDS: '999999' }), 900);
});

test('the bearer token is read from the Authorization header only', () => {
  assert.equal(bearerOf({ headers: { authorization: 'Bearer abc' } }), 'abc');
  assert.equal(bearerOf({ headers: { authorization: 'Basic abc' } }), '');
  assert.equal(bearerOf({ headers: {}, query: { token: 'abc' } }), '');
});
