// Staff "Resend" of a review request through TeamN Chat, with the models and
// TeamN Chat stubbed out: no database, no network.   node --test tests/reviewResend.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import Review from '../models/Review.js';
import Booking from '../models/Booking.js';
import WhatsAppSend from '../models/WhatsAppSend.js';
import {
  RESEND_COOLDOWN_MS,
  resendFailure,
  resendReference,
  resendReviewRequest,
} from '../services/reviewResend.js';

const mongoose = Review.base;
const oid = () => new mongoose.Types.ObjectId();
const NOW = new Date('2026-11-30T06:00:00.000Z');
const USER = { _id: oid(), name: 'Anu' };

const chain = (value) => {
  const q = { select: () => q, lean: () => q, then: (res, rej) => Promise.resolve(value).then(res, rej) };
  return q;
};

const stub = (t, target, name, impl) => {
  const original = target[name];
  target[name] = impl;
  t.after(() => {
    target[name] = original;
  });
};

const withEnv = (t, vars) => {
  const before = {};
  for (const [k, v] of Object.entries(vars)) {
    before[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  t.after(() => {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
};

const review = (over = {}) => ({
  _id: oid(),
  token: 'tok123',
  booking: oid(),
  bookingNumber: 'NB-1234',
  brideName: 'Asha',
  customerPhone: '98470 12345',
  weddingDate: new Date('2026-11-20T00:00:00.000Z'),
  createdAt: new Date('2026-11-20T00:00:00.000Z'),
  status: 'pending',
  manualSentAt: null,
  lastManualSentAt: null,
  manualSendCount: 0,
  autoSendStatus: 'sent',
  autoSentAt: new Date('2026-11-21T04:30:00.000Z'),
  ...over,
});

/// Wires the models to an in-memory review; returns what was written.
const setup = (t, doc, { claim = true } = {}) => {
  withEnv(t, { TEAMN_CHAT_KEY: 'test-key', REVIEW_TEMPLATE_NAME: undefined, REVIEW_TEMPLATE_CHANNEL: undefined });
  const w = { claims: [], updates: [], logs: [] };
  stub(t, Review, 'findById', () => chain(doc));
  stub(t, Booking, 'findById', () => chain({ phone: '', customerName: 'Asha B' }));
  stub(t, Review, 'findOneAndUpdate', async (filter, update) => {
    w.claims.push({ filter, update });
    return claim ? { ...doc, ...update.$set } : null;
  });
  stub(t, Review, 'updateOne', async (filter, update) => {
    w.updates.push({ filter, update });
    return { modifiedCount: 1 };
  });
  stub(t, WhatsAppSend, 'create', async (row) => {
    w.logs.push(row);
    return row;
  });
  return w;
};

const sentOk = (calls) => async (args) => {
  calls.push(args);
  return { status: 200, body: { ok: true, message_id: 987, channel: 'crm' } };
};

test('sends the review_request template on the crm number with a fresh reference', async (t) => {
  const doc = review({ manualSendCount: 1 });
  const w = setup(t, doc);
  const calls = [];
  const r = await resendReviewRequest({ reviewId: doc._id, user: USER, now: NOW, send: sentOk(calls) });

  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.manualSendCount, 2);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].template, 'review_request');
  assert.equal(calls[0].channel, 'crm');
  assert.equal(calls[0].phone, '919847012345');
  assert.equal(calls[0].reference, 'NB-1234-R2'); // not the auto-send's 'NB-1234'
  assert.deepEqual(calls[0].bodyParams, ['Asha', '20 November 2026']);
  assert.deepEqual(calls[0].buttonParams, ['tok123']);
  assert.equal(calls[0].sentBy, 'Anu');

  // claimed with the cooldown in the filter
  assert.equal(w.claims[0].update.$set.lastManualSentAt, NOW);
  assert.equal(w.claims[0].filter.status, 'pending');
  // counted, who sent it; manualSentAt not set because the auto-send already went
  const done = w.updates.at(-1).update;
  assert.deepEqual(done.$inc, { manualSendCount: 1 });
  assert.equal(done.$set.manualSentByName, 'Anu');
  assert.equal(done.$set.manualSentAt, undefined);
  // logged
  assert.equal(w.logs.length, 1);
  assert.equal(w.logs[0].mode, 'template');
  assert.equal(w.logs[0].kind, 'review');
  assert.equal(w.logs[0].ok, true);
  assert.equal(w.logs[0].documentId, '987');
  assert.equal(w.logs[0].reference, 'NB-1234-R2');
});

test('first staff send of a review the auto-send never sent sets manualSentAt', async (t) => {
  const doc = review({ autoSendStatus: '', autoSentAt: null, manualSentAt: null });
  const w = setup(t, doc);
  const r = await resendReviewRequest({ reviewId: doc._id, user: USER, now: NOW, send: sentOk([]) });
  assert.equal(r.status, 200);
  assert.equal(w.updates.at(-1).update.$set.manualSentAt, NOW);
});

test('refuses a submitted review without sending', async (t) => {
  const doc = review({ status: 'submitted' });
  const w = setup(t, doc);
  const calls = [];
  const r = await resendReviewRequest({ reviewId: doc._id, user: USER, now: NOW, send: sentOk(calls) });
  assert.equal(r.status, 400);
  assert.equal(r.body.ok, false);
  assert.match(r.body.error, /already submitted/);
  assert.equal(calls.length, 0);
  assert.equal(w.claims.length, 0);
});

test('refuses within the 10-minute cooldown of the last send', async (t) => {
  const doc = review({ lastManualSentAt: new Date(NOW.getTime() - 3 * 60 * 1000) });
  const w = setup(t, doc);
  const calls = [];
  const r = await resendReviewRequest({ reviewId: doc._id, user: USER, now: NOW, send: sentOk(calls) });
  assert.equal(r.status, 429);
  assert.match(r.body.error, /wait 7 min/);
  assert.equal(calls.length, 0);
  assert.equal(w.claims.length, 0);
});

test('the cooldown also counts the automatic send', async (t) => {
  const doc = review({ autoSentAt: new Date(NOW.getTime() - 60 * 1000) });
  setup(t, doc);
  const calls = [];
  const r = await resendReviewRequest({ reviewId: doc._id, user: USER, now: NOW, send: sentOk(calls) });
  assert.equal(r.status, 429);
  assert.equal(calls.length, 0);
});

test('allowed again once the cooldown has passed', async (t) => {
  const doc = review({ lastManualSentAt: new Date(NOW.getTime() - RESEND_COOLDOWN_MS - 1000), manualSendCount: 2 });
  setup(t, doc);
  const calls = [];
  const r = await resendReviewRequest({ reviewId: doc._id, user: USER, now: NOW, send: sentOk(calls) });
  assert.equal(r.status, 200);
  assert.equal(calls[0].reference, 'NB-1234-R3');
});

test('a second tap that loses the claim does not send', async (t) => {
  const doc = review();
  setup(t, doc, { claim: false });
  const calls = [];
  const r = await resendReviewRequest({ reviewId: doc._id, user: USER, now: NOW, send: sentOk(calls) });
  assert.equal(r.status, 429);
  assert.equal(calls.length, 0);
});

test('a TeamN Chat failure is logged, reported, and releases the claim', async (t) => {
  const prev = new Date('2026-11-25T00:00:00.000Z');
  const doc = review({ lastManualSentAt: prev, manualSendCount: 1 });
  const w = setup(t, doc);
  const r = await resendReviewRequest({
    reviewId: doc._id,
    user: USER,
    now: NOW,
    send: async () => ({ status: 401, body: { ok: false, error: 'Invalid key' } }),
  });
  assert.equal(r.status, 502); // never 401 — the app would think its login expired
  assert.match(r.body.error, /WhatsApp send failed: Invalid key/);
  assert.equal(w.logs[0].ok, false);
  assert.equal(w.logs[0].httpStatus, 401);
  // claim rolled back, nothing counted
  assert.equal(w.updates.length, 1);
  assert.deepEqual(w.updates[0].filter.lastManualSentAt, NOW);
  assert.equal(w.updates[0].update.$set.lastManualSentAt, prev);
  assert.equal(w.updates[0].update.$inc, undefined);
});

test('no key on the server: refused before anything is claimed', async (t) => {
  const doc = review();
  const w = setup(t, doc);
  withEnv(t, { TEAMN_CHAT_KEY: '' });
  const calls = [];
  const r = await resendReviewRequest({ reviewId: doc._id, user: USER, now: NOW, send: sentOk(calls) });
  assert.equal(r.status, 503);
  assert.match(r.body.error, /TEAMN_CHAT_KEY/);
  assert.equal(calls.length, 0);
  assert.equal(w.claims.length, 0);
});

test('no valid phone: refused', async (t) => {
  const doc = review({ customerPhone: '' });
  setup(t, doc); // booking phone is blank too
  const calls = [];
  const r = await resendReviewRequest({ reviewId: doc._id, user: USER, now: NOW, send: sentOk(calls) });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /number/);
  assert.equal(calls.length, 0);
});

test('missing review → 404', async (t) => {
  setup(t, null);
  const r = await resendReviewRequest({ reviewId: oid(), user: USER, now: NOW, send: sentOk([]) });
  assert.equal(r.status, 404);
});

test('resendFailure / resendReference', () => {
  assert.equal(resendFailure({ status: 409, body: { ok: false } }).status, 409);
  assert.match(resendFailure({ status: 409, body: { ok: false } }).error, /opted out/);
  assert.equal(resendFailure({ status: 504, body: { ok: false, error: 'slow' } }).status, 502);
  assert.equal(resendFailure({ status: 503, body: { ok: false, error: 'not connected' } }).status, 503);
  assert.equal(resendReference({ _id: 'abc', bookingNumber: '' }, 1), 'abc-R1');
});

test('WhatsAppSend accepts a review template row', () => {
  const row = new WhatsAppSend({ mode: 'template', kind: 'review', reference: 'NB-1-R1' });
  assert.equal(row.validateSync(), undefined);
});
