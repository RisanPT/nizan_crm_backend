// "Training assigned" WhatsApp with the models and TeamN Chat stubbed: no database, no network.
//   node --test tests/trainingWhatsApp.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import Employee from '../models/Employee.js';
import TrainingAssignment from '../models/TrainingAssignment.js';
import WhatsAppSend from '../models/WhatsAppSend.js';
import {
  formatTrainingWhen,
  trainingBodyParams,
  usablePhone,
  classifyTrainingResult,
  sendOneTrainingWhatsApp,
  sendTrainingsAssignedWhatsApp,
  resendTrainingWhatsApp,
  sendTrainersAssignedWhatsApp,
  resendTrainerWhatsApp,
  trainerGroups,
  trainerBodyParams,
  traineeNames,
} from '../services/trainingWhatsApp.js';

const mongoose = Employee.base;
const oid = () => new mongoose.Types.ObjectId();
const NOW = new Date('2026-12-17T06:00:00.000Z');

const stub = (t, target, name, impl) => {
  const original = target[name];
  target[name] = impl;
  t.after(() => { target[name] = original; });
};
const withEnv = (t, vars) => {
  const before = {};
  for (const [k, v] of Object.entries(vars)) {
    before[k] = process.env[k];
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  t.after(() => { for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
};
const chain = (value) => { const q = { select: () => q, lean: () => q, then: (a, b) => Promise.resolve(value).then(a, b) }; return q; };

const row = (extra = {}) => ({
  _id: oid(), traineeId: oid(), traineeName: 'Anjana  Nair', courseTitle: 'Bridal Hairstyling\nBasics', trainerName: 'Priya',
  date: new Date('2026-12-22T00:00:00+05:30'), time: '10:30', whatsapp: {}, status: 'assigned', ...extra,
});

const harness = (t, { emps = [], sendResult = { status: 200, body: { ok: true, message_id: 7 } } } = {}) => {
  withEnv(t, { TEAMN_CHAT_KEY: 'k', TRAINING_WHATSAPP_ENABLED: 'true', TRAINING_TRAINER_WHATSAPP_ENABLED: 'true', TRAINING_TRAINER_WHATSAPP_TEMPLATE: undefined, TRAINING_WHATSAPP_TEMPLATE: undefined, TRAINING_WHATSAPP_CHANNEL: undefined });
  const updates = [];
  const logs = [];
  const calls = [];
  stub(t, TrainingAssignment, 'updateMany', async (q, u) => { updates.push({ ...u, ids: q._id.$in }); return {}; });
  stub(t, WhatsAppSend, 'create', async (r) => { logs.push(r); return r; });
  stub(t, Employee, 'find', () => chain(emps));
  stub(t, Employee, 'findById', (id) => chain(emps.find((e) => String(e._id) === String(id)) ?? null));
  const send = async (args) => { calls.push(args); return typeof sendResult === 'function' ? sendResult(args) : sendResult; };
  return { updates, logs, calls, send };
};
const statusOf = (updates) => updates.map((u) => u.$set?.['whatsapp.status']).filter(Boolean).pop();

test('date and time read like the template sample', () => {
  assert.equal(formatTrainingWhen(new Date('2026-12-22T00:00:00+05:30'), '10:30'), 'Tue, 22 Dec 2026, 10:30 AM');
  assert.equal(formatTrainingWhen(new Date('2026-12-22T00:00:00+05:30'), '15:05'), 'Tue, 22 Dec 2026, 3:05 PM');
  assert.equal(formatTrainingWhen(new Date('2026-12-22T00:00:00+05:30'), '00:00'), 'Tue, 22 Dec 2026, 12:00 AM');
  assert.equal(formatTrainingWhen(new Date('2026-12-22T00:00:00+05:30'), ''), 'Tue, 22 Dec 2026');
  assert.equal(formatTrainingWhen('nonsense', ''), '-');
});

test('body values: first name, no line breaks, never empty', () => {
  assert.deepEqual(trainingBodyParams(row()), ['Anjana', 'Bridal Hairstyling Basics', 'Priya', 'Tue, 22 Dec 2026, 10:30 AM']);
  const bare = trainingBodyParams(row({ traineeName: '', courseTitle: '', trainerName: '  ' }));
  assert.deepEqual(bare.slice(0, 3), ['there', '-', '-']);
});

test('phone clean-up', () => {
  assert.equal(usablePhone('98765 43210'), '919876543210');
  assert.equal(usablePhone('+91-98765-43210'), '919876543210');
  assert.equal(usablePhone('09876543210'), '919876543210');
  assert.equal(usablePhone('919876543210'), '919876543210');
  assert.equal(usablePhone('12345'), '');
  assert.equal(usablePhone('abc'), '');
  assert.equal(usablePhone(''), '');
  assert.equal(usablePhone('1234567890123456'), '');
});

test('classification: sent / failed / unknown (timeout)', () => {
  assert.equal(classifyTrainingResult({ status: 200, body: { ok: true } }).status, 'sent');
  assert.equal(classifyTrainingResult({ status: 200, body: { ok: true, duplicate: true } }).status, 'sent');
  assert.equal(classifyTrainingResult({ status: 400, body: { ok: false, error: 'not on whatsapp' } }).status, 'failed');
  assert.equal(classifyTrainingResult({ status: 504, body: { ok: false, error: 'TeamN Chat did not answer in time.' } }).status, 'unknown');
  assert.equal(classifyTrainingResult({ status: 504, body: { ok: false, error: 'Could not reach TeamN Chat (x).' } }).status, 'failed');
});

test('valid number → template sent with the right values, logged, recorded', async (t) => {
  const h = harness(t);
  const r = row();
  const out = await sendOneTrainingWhatsApp(r, { phone: '98765 43210', send: h.send, now: NOW });
  assert.equal(out.status, 'sent');
  assert.equal(h.calls.length, 1);
  const c = h.calls[0];
  assert.equal(c.template, 'training_assigned');
  assert.equal(c.channel, 'crm');
  assert.equal(c.phone, '919876543210');
  assert.equal(c.reference, String(r._id));
  assert.deepEqual(c.bodyParams, ['Anjana', 'Bridal Hairstyling Basics', 'Priya', 'Tue, 22 Dec 2026, 10:30 AM']);
  assert.deepEqual(c.buttonParams, []);
  assert.equal(h.logs.length, 1);
  assert.equal(h.logs[0].kind, 'training');
  assert.equal(h.logs[0].ok, true);
  assert.equal(statusOf(h.updates), 'sent');
});

test('no number → TeamN Chat is not called, training says why', async (t) => {
  const h = harness(t);
  for (const phone of ['', '   ', undefined, null]) {
    const out = await sendOneTrainingWhatsApp(row(), { phone, send: h.send });
    assert.equal(out.status, 'no_number');
  }
  assert.equal(h.calls.length, 0);
  assert.equal(h.logs.length, 0);
});

test('invalid number → not called', async (t) => {
  const h = harness(t);
  const out = await sendOneTrainingWhatsApp(row(), { phone: 'call me', send: h.send });
  assert.equal(out.status, 'invalid_number');
  assert.equal(h.calls.length, 0);
});

test('TeamN Chat key missing → failed, not called', async (t) => {
  const h = harness(t);
  delete process.env.TEAMN_CHAT_KEY;
  const out = await sendOneTrainingWhatsApp(row(), { phone: '9876543210', send: h.send });
  assert.equal(out.status, 'failed');
  assert.match(out.error, /TEAMN_CHAT_KEY/);
  assert.equal(h.calls.length, 0);
});

test('not on WhatsApp / template not approved → failed with their error', async (t) => {
  const h = harness(t, { sendResult: { status: 400, body: { ok: false, error: 'Number is not on WhatsApp' } } });
  const out = await sendOneTrainingWhatsApp(row(), { phone: '9876543210', send: h.send });
  assert.equal(out.status, 'failed');
  assert.match(out.error, /not on WhatsApp/);
  assert.equal(h.logs[0].ok, false);
});

test('timeout → unknown, and the retry reuses the same reference', async (t) => {
  const h = harness(t, { sendResult: { status: 504, body: { ok: false, error: 'TeamN Chat did not answer in time. Check TeamN Chat.' } } });
  const r = row();
  const first = await sendOneTrainingWhatsApp(r, { phone: '9876543210', send: h.send });
  assert.equal(first.status, 'unknown');
  const retry = row({ _id: r._id, whatsapp: { status: 'unknown', attempts: 1, reference: String(r._id) } });
  await sendOneTrainingWhatsApp(retry, { phone: '9876543210', send: h.send });
  assert.equal(h.calls[1].reference, String(r._id));
});

test('resend after a delivered/failed one gets a fresh reference', async (t) => {
  const h = harness(t);
  const r = row({ whatsapp: { status: 'failed', attempts: 1, reference: 'x' } });
  await sendOneTrainingWhatsApp(r, { phone: '9876543210', send: h.send });
  assert.equal(h.calls[0].reference, `${r._id}-R2`);
});

test('fixing a missing number then resending uses the plain reference (nothing was sent before)', async (t) => {
  const h = harness(t);
  const r = row({ whatsapp: { status: 'no_number', attempts: 0 } });
  await sendOneTrainingWhatsApp(r, { phone: '9876543210', send: h.send });
  assert.equal(h.calls[0].reference, String(r._id));
});

test('switched off → nothing sent, nothing recorded', async (t) => {
  const h = harness(t);
  delete process.env.TRAINING_WHATSAPP_ENABLED;
  const out = await sendTrainingsAssignedWhatsApp([row()], { send: h.send, gapMs: 0 });
  assert.match(out.stopped, /TRAINING_WHATSAPP_ENABLED/);
  assert.equal(h.calls.length, 0);
  assert.equal(h.updates.length, 0);
});

test('bulk: each trainee on their own number; one without a number is skipped; two sharing a number both get theirs', async (t) => {
  const a = oid(), b = oid(), c = oid(), d = oid();
  const h = harness(t, {
    emps: [
      { _id: a, phone: '9876543210' },
      { _id: b, phone: '' },
      { _id: c, phone: '9876543210' }, // shares a's number
      { _id: d, phone: 'bad' },
    ],
  });
  const rows = [a, b, c, d].map((id) => row({ traineeId: id }));
  const out = await sendTrainingsAssignedWhatsApp(rows, { send: h.send, gapMs: 0 });
  assert.deepEqual(out, { sent: 2, skipped: 2, failed: 0, stopped: '' });
  assert.equal(h.calls.length, 2);
  assert.notEqual(h.calls[0].reference, h.calls[1].reference);
});

test('bulk: one failing send never stops the rest', async (t) => {
  const a = oid(), b = oid();
  let n = 0;
  const h = harness(t, {
    emps: [{ _id: a, phone: '9876543210' }, { _id: b, phone: '9876543211' }],
    sendResult: () => (++n === 1 ? { status: 400, body: { ok: false, error: 'nope' } } : { status: 200, body: { ok: true } }),
  });
  const out = await sendTrainingsAssignedWhatsApp([row({ traineeId: a }), row({ traineeId: b })], { send: h.send, gapMs: 0 });
  assert.equal(out.sent, 1);
  assert.equal(out.failed, 1);
});

test('resend: refused while off, when approved, and inside the cool-down; works after the number is fixed', async (t) => {
  const emp = { _id: oid(), phone: '9876543210' };
  const h = harness(t, { emps: [emp] });
  const r = row({ traineeId: emp._id });

  delete process.env.TRAINING_WHATSAPP_ENABLED;
  assert.equal((await resendTrainingWhatsApp({ row: r, send: h.send, now: NOW })).status, 503);
  process.env.TRAINING_WHATSAPP_ENABLED = 'true';

  assert.equal((await resendTrainingWhatsApp({ row: { ...r, status: 'approved' }, send: h.send, now: NOW })).status, 400);

  const recent = row({ traineeId: emp._id, whatsapp: { status: 'sent', sentAt: new Date(NOW.getTime() - 60000), attempts: 1 } });
  assert.equal((await resendTrainingWhatsApp({ row: recent, send: h.send, now: NOW })).status, 429);
  assert.equal(h.calls.length, 0);

  const fixed = await resendTrainingWhatsApp({ row: row({ traineeId: emp._id, whatsapp: { status: 'no_number', attempts: 0 } }), send: h.send, now: NOW });
  assert.equal(fixed.status, 200);
  assert.equal(h.calls.length, 1);
});

test('resend with the number still missing → 400 with the reason', async (t) => {
  const emp = { _id: oid(), phone: '' };
  const h = harness(t, { emps: [emp] });
  const out = await resendTrainingWhatsApp({ row: row({ traineeId: emp._id }), send: h.send, now: NOW });
  assert.equal(out.status, 400);
  assert.match(out.body.error, /number/i);
});

// ── Trainer message (2026-12-17) ────────────────────────────────────────────

const slot = { courseId: oid(), date: new Date('2026-12-22T00:00:00+05:30'), time: '10:30' };
const trow = (trainerId, name, extra = {}) => row({ ...slot, trainerId, trainerName: 'Priya Menon', traineeName: name, ...extra });

test('trainer text: first name, course, trainee names (capped), date and time', () => {
  const tid = oid();
  const rows = ['Anjana Nair', 'Meera K'].map((n) => trow(tid, n));
  assert.deepEqual(trainerBodyParams(rows), ['Priya', 'Bridal Hairstyling Basics', 'Anjana Nair, Meera K', 'Tue, 22 Dec 2026, 10:30 AM']);
  const many = Array.from({ length: 8 }, (_, i) => trow(tid, `Trainee ${i + 1}`));
  assert.equal(traineeNames(many), 'Trainee 1, Trainee 2, Trainee 3, Trainee 4, Trainee 5 +3 more');
  assert.equal(traineeNames([]), '-');
});

test('trainer groups: one per trainer + course + slot; the trainer is never told about their own training', () => {
  const t1 = oid(), t2 = oid();
  const a = trow(t1, 'A'), b = trow(t1, 'B'), c = trow(t2, 'C'), d = trow(t1, 'D', { time: '14:00' });
  const self = trow(t1, 'Priya', { traineeId: t1 });
  const groups = trainerGroups([a, b, c, d, self]);
  assert.equal(groups.length, 3);
  assert.equal(groups.find((g) => g.includes(a)).length, 2);
});

test('assigning 3 trainees to one trainer → ONE trainer message listing all, recorded on all 3', async (t) => {
  const tid = oid();
  const h = harness(t, { emps: [{ _id: tid, phone: '98765 43210' }] });
  const rows = ['Anjana', 'Meera', 'Divya'].map((n) => trow(tid, n));
  const out = await sendTrainersAssignedWhatsApp(rows, { send: h.send, gapMs: 0 });
  assert.deepEqual(out, { sent: 1, skipped: 0, failed: 0, stopped: '' });
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].template, 'training_trainer_assigned');
  assert.equal(h.calls[0].phone, '919876543210');
  assert.equal(h.calls[0].bodyParams[2], 'Anjana, Meera, Divya');
  assert.match(h.calls[0].reference, /-T$/);
  const status = h.updates.find((u) => u.$set?.['whatsappTrainer.status'] === 'sent');
  assert.equal(status.ids.length, 3);
});

test('trainer message has its own switch: off by default even when the trainee one is on', async (t) => {
  const h = harness(t);
  delete process.env.TRAINING_TRAINER_WHATSAPP_ENABLED;
  const out = await sendTrainersAssignedWhatsApp([trow(oid(), 'A')], { send: h.send, gapMs: 0 });
  assert.match(out.stopped, /TRAINING_TRAINER_WHATSAPP_ENABLED/);
  assert.equal(h.calls.length, 0);
  assert.equal(h.updates.length, 0);
});

test('trainer with no / bad number → not called, recorded', async (t) => {
  const t1 = oid(), t2 = oid();
  const h = harness(t, { emps: [{ _id: t1, phone: '' }, { _id: t2, phone: 'xx' }] });
  const out = await sendTrainersAssignedWhatsApp([trow(t1, 'A'), trow(t2, 'B')], { send: h.send, gapMs: 0 });
  assert.deepEqual(out, { sent: 0, skipped: 2, failed: 0, stopped: '' });
  assert.equal(h.calls.length, 0);
  const seen = h.updates.map((u) => u.$set?.['whatsappTrainer.status']).filter(Boolean);
  assert.deepEqual(seen.sort(), ['invalid_number', 'no_number']);
});

test('trainer failure does not stop the next trainer', async (t) => {
  const t1 = oid(), t2 = oid();
  let n = 0;
  const h = harness(t, {
    emps: [{ _id: t1, phone: '9876543210' }, { _id: t2, phone: '9876543211' }],
    sendResult: () => (++n === 1 ? { status: 400, body: { ok: false, error: 'nope' } } : { status: 200, body: { ok: true } }),
  });
  const out = await sendTrainersAssignedWhatsApp([trow(t1, 'A'), trow(t2, 'B')], { send: h.send, gapMs: 0 });
  assert.equal(out.sent, 1);
  assert.equal(out.failed, 1);
});

test('trainer resend: names every trainee of that slot, refuses while off / approved / just sent', async (t) => {
  const tid = oid();
  const h = harness(t, { emps: [{ _id: tid, phone: '9876543210' }] });
  const a = trow(tid, 'Anjana'), b = trow(tid, 'Meera');
  stub(t, TrainingAssignment, 'find', () => chain([a, b]));

  const r = await resendTrainerWhatsApp({ row: a, send: h.send, now: NOW });
  assert.equal(r.status, 200);
  assert.equal(h.calls[0].bodyParams[2], 'Anjana, Meera');

  delete process.env.TRAINING_TRAINER_WHATSAPP_ENABLED;
  assert.equal((await resendTrainerWhatsApp({ row: a, send: h.send, now: NOW })).status, 503);
  process.env.TRAINING_TRAINER_WHATSAPP_ENABLED = 'true';
  assert.equal((await resendTrainerWhatsApp({ row: { ...a, status: 'approved' }, send: h.send, now: NOW })).status, 400);
  const recent = { ...a, whatsappTrainer: { status: 'sent', sentAt: new Date(NOW.getTime() - 60000), attempts: 1 } };
  assert.equal((await resendTrainerWhatsApp({ row: recent, send: h.send, now: NOW })).status, 429);
  assert.equal(h.calls.length, 1);
});
