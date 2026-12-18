import Employee from '../models/Employee.js';
import TrainingAssignment from '../models/TrainingAssignment.js';
import WhatsAppSend from '../models/WhatsAppSend.js';
import { isTeamnChatConfigured, sendTeamnChatTemplate, toWhatsAppPhone } from '../utils/teamnChat.js';

// "Training assigned" WhatsApp (2026-12-17). Two messages, each with its own approved template and its own switch:
//   • the TRAINEE  — `training_assigned`          (TRAINING_WHATSAPP_ENABLED=true)         recorded on training.whatsapp
//   • the TRAINER  — `training_trainer_assigned`  (TRAINING_TRAINER_WHATSAPP_ENABLED=true)  recorded on training.whatsappTrainer
// both through TeamN Chat (same key as the review request), to the number saved on the person's staff profile.
//
// • OFF unless the switch is true — nothing is sent (and nothing recorded) until the template is approved.
// • Best-effort: it runs after the assignment is saved and never undoes or blocks it; the dashboard notice is separate.
// • No number / invalid number: TeamN Chat is not called; the training shows why, so HR can fix the profile and Resend.
// • The trainer gets ONE message per course + date + time, listing all the trainees (not one per trainee).
// • Reference = the training id (trainer: `<id>-T`); a resend adds `-R<n>`; a timed-out one is retried with the SAME
//   reference, so TeamN Chat's own duplicate guard keeps it from going out twice.
// • Every call to TeamN Chat is logged in WhatsAppSend (mode template, kind training).

export const RESEND_COOLDOWN_MS = 5 * 60 * 1000;
const GAP_MS = 1500; // between people of one bulk assignment
const MAX_NAMES = 5; // trainees named in the trainer's message; the rest are "+N more"

const flag = (name) => String(process.env[name] || '').trim().toLowerCase() === 'true';

export const trainingWhatsAppConfig = () => ({
  enabled: flag('TRAINING_WHATSAPP_ENABLED'),
  template: String(process.env.TRAINING_WHATSAPP_TEMPLATE || '').trim() || 'training_assigned',
  channel: String(process.env.TRAINING_WHATSAPP_CHANNEL || '').trim() || 'crm',
});

export const trainerWhatsAppConfig = () => ({
  enabled: flag('TRAINING_TRAINER_WHATSAPP_ENABLED'),
  template: String(process.env.TRAINING_TRAINER_WHATSAPP_TEMPLATE || '').trim() || 'training_trainer_assigned',
  channel: String(process.env.TRAINING_WHATSAPP_CHANNEL || '').trim() || 'crm',
});

/// WhatsApp template values can't hold line breaks, tabs or 4+ spaces, and can't be empty.
const clean = (v, fallback = '-') => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) || fallback;
const firstName = (name, fallback = 'there') => clean(String(name || '').trim().split(/\s+/)[0], fallback);

const DATE_FMT = new Intl.DateTimeFormat('en-IN', {
  weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata',
});

/// "Tue, 22 Dec 2026, 10:30 AM" — the time is left out when the training has none.
export const formatTrainingWhen = (date, time) => {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return '-';
  const day = DATE_FMT.format(d).replace(/,/g, '').replace(/^(\w+) /, '$1, ');
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(time || ''));
  if (!m) return day;
  const h = Number(m[1]);
  if (h > 23) return day;
  return `${day}, ${h % 12 || 12}:${m[2]} ${h >= 12 ? 'PM' : 'AM'}`;
};

/// Trainee message values: first name, course, trainer, date & time.
export const trainingBodyParams = (row) => [
  firstName(row.traineeName),
  clean(row.courseTitle),
  clean(row.trainerName),
  clean(formatTrainingWhen(row.date, row.time)),
];

/// "Anjana Nair, Meera K +3 more" — up to MAX_NAMES, then the count.
export const traineeNames = (rows) => {
  const names = [...new Set(rows.map((r) => String(r.traineeName || '').replace(/\s+/g, ' ').trim()).filter(Boolean))];
  if (!names.length) return '-';
  const shown = names.slice(0, MAX_NAMES).join(', ');
  return names.length > MAX_NAMES ? `${shown} +${names.length - MAX_NAMES} more` : shown;
};

/// Trainer message values: first name, course, trainee name(s), date & time. [rows] = the trainings of one course + slot.
export const trainerBodyParams = (rows) => {
  const r = rows[0];
  return [
    firstName(r.trainerName),
    clean(r.courseTitle),
    clean(traineeNames(rows)),
    clean(formatTrainingWhen(r.date, r.time)),
  ];
};

/// Rows → one group per trainer + course + date + time. A trainer who is also the trainee of that row isn't told about themself.
export const trainerGroups = (rows) => {
  const groups = new Map();
  for (const r of rows) {
    if (!r.trainerId || String(r.trainerId) === String(r.traineeId)) continue;
    const t = new Date(r.date).getTime();
    const key = [r.trainerId, r.courseId, Number.isNaN(t) ? '' : t, r.time || ''].map(String).join('|');
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.values()].map((g) => g.sort((a, b) => String(a._id).localeCompare(String(b._id))));
};

/// A WhatsApp-ready number, or '' when what is saved can't be one.
export const usablePhone = (raw) => {
  const p = toWhatsAppPhone(raw);
  return p.length >= 11 && p.length <= 15 ? p : '';
};

const logSend = async (entry) => {
  try {
    await WhatsAppSend.create({ mode: 'template', kind: 'training', sentAs: 'template', ...entry });
  } catch (err) {
    console.error('WhatsAppSend log failed:', err?.message || err);
  }
};

/// What to record when TeamN Chat answered (or didn't).
export const classifyTrainingResult = (result) => {
  if (result?.body?.ok === true) return { status: 'sent', error: '' };
  const detail = String(result?.body?.detail || result?.body?.error || `TeamN Chat answered HTTP ${result?.status}.`).slice(0, 300);
  // 504 = no answer in time — it may already have gone through, so it stays "unknown" and retries with the same reference.
  if (Number(result?.status) === 504 && /did not answer in time/i.test(detail)) return { status: 'unknown', error: detail };
  return { status: 'failed', error: detail };
};

/**
 * The one place a training WhatsApp is sent and recorded. [ids] = the trainings it is recorded on, [field] = `whatsapp`
 * (trainee) or `whatsappTrainer`, [prev] = that field as it stands, [baseRef] = the first reference, [rawPhone] = what is
 * saved on the person's profile. Returns { status, error }.
 */
const deliver = async ({ ids, field, prev = {}, baseRef, rawPhone, cfg, customerName, bodyParams, user, send, now }) => {
  const record = async (set) => {
    const $set = {};
    for (const [k, v] of Object.entries(set)) $set[`${field}.${k}`] = v;
    await TrainingAssignment.updateMany({ _id: { $in: ids } }, { $set });
    return { status: set.status, error: set.error ?? '' };
  };

  if (!isTeamnChatConfigured()) return record({ status: 'failed', error: 'WhatsApp is not connected yet — TEAMN_CHAT_KEY is missing on the server.' });
  if (!String(rawPhone ?? '').trim()) return record({ status: 'no_number', error: 'No WhatsApp number saved on this staff profile.' });
  const phone = usablePhone(rawPhone);
  if (!phone) return record({ status: 'invalid_number', error: 'The number saved on this staff profile is not a valid WhatsApp number.' });

  const attempts = Number(prev.attempts) || 0;
  const reference = attempts === 0 ? baseRef : prev.status === 'unknown' && prev.reference ? prev.reference : `${baseRef}-R${attempts + 1}`;
  const sentByName = user?.name || user?.email || 'ERP training';
  const result = await send({
    template: cfg.template,
    channel: cfg.channel,
    phone,
    customerName: clean(customerName, ''),
    reference,
    bodyParams,
    buttonParams: [],
    sentBy: sentByName,
  });
  const verdict = classifyTrainingResult(result);
  await logSend({
    reference,
    customerName: String(customerName || ''),
    phone,
    ok: verdict.status === 'sent',
    httpStatus: Number(result?.status) || 0,
    error: verdict.error,
    documentId: verdict.status === 'sent' && result?.body?.message_id != null ? String(result.body.message_id) : '',
    channel: String(result?.body?.channel || cfg.channel || ''),
    cost: Number(result?.body?.cost) || 0,
    sentBy: user?._id ?? null,
    sentByName,
  });
  await TrainingAssignment.updateMany({ _id: { $in: ids } }, { $inc: { [`${field}.attempts`]: 1 } });
  return record({ status: verdict.status, error: verdict.error, reference, sentAt: verdict.status === 'sent' ? now : prev.sentAt ?? null });
};

/**
 * Sends (or re-sends) one training's WhatsApp to its trainee. [phone] is what is saved on their profile. Returns
 * { status, error } as recorded on the training. [send] is injectable for tests.
 */
export const sendOneTrainingWhatsApp = (row, { phone, user = null, send = sendTeamnChatTemplate, now = new Date() } = {}) =>
  deliver({
    ids: [row._id],
    field: 'whatsapp',
    prev: row.whatsapp || {},
    baseRef: String(row._id),
    rawPhone: phone,
    cfg: trainingWhatsAppConfig(),
    customerName: row.traineeName,
    bodyParams: trainingBodyParams(row),
    user,
    send,
    now,
  });

/**
 * Sends (or re-sends) the trainer's WhatsApp for one group of trainings (same trainer, course and slot). Recorded on every
 * training of the group.
 */
export const sendOneTrainerWhatsApp = (rows, { phone, user = null, send = sendTeamnChatTemplate, now = new Date() } = {}) =>
  deliver({
    ids: rows.map((r) => r._id),
    field: 'whatsappTrainer',
    prev: rows[0].whatsappTrainer || {},
    baseRef: `${rows[0]._id}-T`,
    rawPhone: phone,
    cfg: trainerWhatsAppConfig(),
    customerName: rows[0].trainerName,
    bodyParams: trainerBodyParams(rows),
    user,
    send,
    now,
  });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tally = (summary, status) => {
  if (status === 'sent') summary.sent += 1;
  else if (status === 'no_number' || status === 'invalid_number') summary.skipped += 1;
  else summary.failed += 1;
};

/**
 * After an assignment: tell each trainee. Fire-and-forget from the controller — never throws. Does nothing when switched off.
 */
export const sendTrainingsAssignedWhatsApp = async (rows, { actor = null, send = sendTeamnChatTemplate, gapMs = GAP_MS } = {}) => {
  const summary = { sent: 0, skipped: 0, failed: 0, stopped: '' };
  try {
    if (!trainingWhatsAppConfig().enabled) return { ...summary, stopped: 'TRAINING_WHATSAPP_ENABLED is not true' };
    const ids = [...new Set(rows.map((r) => String(r.traineeId)))];
    const emps = await Employee.find({ _id: { $in: ids } }).select('phone').lean();
    const phoneOf = new Map(emps.map((e) => [String(e._id), e.phone]));
    let first = true;
    for (const row of rows) {
      if (!first) await sleep(gapMs);
      first = false;
      try {
        const out = await sendOneTrainingWhatsApp(row, { phone: phoneOf.get(String(row.traineeId)), user: actor, send });
        tally(summary, out.status);
      } catch (err) {
        summary.failed += 1;
        console.error('[training] WhatsApp failed:', err?.message ?? err);
      }
    }
  } catch (err) {
    console.error('[training] WhatsApp batch failed:', err?.message ?? err);
  }
  return summary;
};

/**
 * After an assignment: tell each trainer — ONE message per course + slot, naming the trainees. Fire-and-forget; never throws.
 * Does nothing when the trainer switch is off.
 */
export const sendTrainersAssignedWhatsApp = async (rows, { actor = null, send = sendTeamnChatTemplate, gapMs = GAP_MS } = {}) => {
  const summary = { sent: 0, skipped: 0, failed: 0, stopped: '' };
  try {
    if (!trainerWhatsAppConfig().enabled) return { ...summary, stopped: 'TRAINING_TRAINER_WHATSAPP_ENABLED is not true' };
    const groups = trainerGroups(rows);
    const ids = [...new Set(groups.map((g) => String(g[0].trainerId)))];
    const emps = await Employee.find({ _id: { $in: ids } }).select('phone').lean();
    const phoneOf = new Map(emps.map((e) => [String(e._id), e.phone]));
    let first = true;
    for (const group of groups) {
      if (!first) await sleep(gapMs);
      first = false;
      try {
        const out = await sendOneTrainerWhatsApp(group, { phone: phoneOf.get(String(group[0].trainerId)), user: actor, send });
        tally(summary, out.status);
      } catch (err) {
        summary.failed += 1;
        console.error('[training] trainer WhatsApp failed:', err?.message ?? err);
      }
    }
  } catch (err) {
    console.error('[training] trainer WhatsApp batch failed:', err?.message ?? err);
  }
  return summary;
};

const answer = (out) => {
  if (out.status === 'sent') return { status: 200, body: { ok: true, whatsapp: { status: 'sent', error: '' } } };
  return {
    status: out.status === 'no_number' || out.status === 'invalid_number' ? 400 : 502,
    body: { ok: false, error: out.error || 'WhatsApp send failed.' },
  };
};

/**
 * HR / Artist Head "Resend WhatsApp" to the trainee of one training. Returns { status, body } for the route.
 */
export const resendTrainingWhatsApp = async ({ row, user, send = sendTeamnChatTemplate, now = new Date() }) => {
  const fail = (status, error) => ({ status, body: { ok: false, error } });
  if (!trainingWhatsAppConfig().enabled) return fail(503, 'Training WhatsApp is switched off on the server.');
  if (row.status === 'approved') return fail(400, 'This training is already approved.');
  const last = row.whatsapp?.sentAt ? new Date(row.whatsapp.sentAt) : null;
  if (last && now.getTime() - last.getTime() < RESEND_COOLDOWN_MS) {
    return fail(429, 'Already sent a moment ago — wait a few minutes before resending.');
  }
  const emp = await Employee.findById(row.traineeId).select('phone').lean();
  if (!emp) return fail(404, 'Trainee not found.');
  return answer(await sendOneTrainingWhatsApp(row, { phone: emp.phone, user, send, now }));
};

/**
 * "Send WhatsApp to trainer" on one training: the message names every trainee of the same trainer + course + slot.
 */
export const resendTrainerWhatsApp = async ({ row, user, send = sendTeamnChatTemplate, now = new Date() }) => {
  const fail = (status, error) => ({ status, body: { ok: false, error } });
  if (!trainerWhatsAppConfig().enabled) return fail(503, 'Trainer WhatsApp is switched off on the server.');
  if (row.status === 'approved') return fail(400, 'This training is already approved.');
  if (String(row.trainerId) === String(row.traineeId)) return fail(400, 'The trainer is also the trainee here.');
  const last = row.whatsappTrainer?.sentAt ? new Date(row.whatsappTrainer.sentAt) : null;
  if (last && now.getTime() - last.getTime() < RESEND_COOLDOWN_MS) {
    return fail(429, 'Already sent a moment ago — wait a few minutes before resending.');
  }
  const emp = await Employee.findById(row.trainerId).select('phone').lean();
  if (!emp) return fail(404, 'Trainer not found.');
  const siblings = await TrainingAssignment.find({ courseId: row.courseId, trainerId: row.trainerId, date: row.date, time: row.time }).lean();
  const group = trainerGroups(siblings.length ? siblings : [row]).find((g) => g.some((r) => String(r._id) === String(row._id)));
  return answer(await sendOneTrainerWhatsApp(group ?? [row], { phone: emp.phone, user, send, now }));
};
