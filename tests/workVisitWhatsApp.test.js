import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import WhatsAppSend from '../models/WhatsAppSend.js';
import { sendWhatsApp } from '../services/workVisit.js';

// What TeamN Chat gets for the two work-day templates (no network: fetch is stubbed).
test('arrival code: body only, a new reference per press; review: first name, artist, link code on the button', async () => {
  const keep = { ...process.env };
  Object.assign(process.env, { TEAMN_CHAT_KEY: 'test', WORK_VISIT_OTP_WHATSAPP: 'true', WORK_VISIT_REVIEW_WHATSAPP: 'true' });
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => (sent.push(JSON.parse(init.body)), { status: 200, json: async () => ({ ok: true }) });
  mock.method(WhatsAppSend, 'create', async () => ({}));
  try {
    const booking = { _id: 'b', phone: '9000000000', customerName: 'Anjali K' };
    const visit = { _id: 'v', leadName: 'Anu' };
    assert.equal((await sendWhatsApp({ kind: 'arrival', booking, visit, otp: '0427', n: 1 })).ok, true);
    await sendWhatsApp({ kind: 'arrival', booking, visit, otp: '0427', n: 2 });
    await sendWhatsApp({ kind: 'review', booking, visit, token: 'abc' });
    assert.equal(sent[0].template, 'artist_arrival_otp');
    assert.deepEqual(sent[0].body_params, ['0427']);
    assert.equal('button_params' in sent[0], false);
    assert.notEqual(sent[0].reference, sent[1].reference);
    assert.equal(sent[2].template, 'instant_review_request');
    assert.deepEqual([sent[2].body_params, sent[2].button_params], [['Anjali', 'Anu'], ['abc']]);
  } finally {
    globalThis.fetch = realFetch;
    process.env = keep;
    mock.restoreAll();
  }
});
