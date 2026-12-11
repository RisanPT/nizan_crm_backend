// End-to-end check of internal staff mail (Reports/Internal_Mail_Plan.md, Phase 1): send, inbox/sent/drafts/starred/trash,
// threads, reply / reply-all / forward, BCC privacy, nobody (admins included) opening someone else's mail, per-user trash,
// alerts without the admin copy, attachment rules, and leadership logins being able to mail.
// Against a THROWAWAY local MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run against anything else and drops its own
// database first):
//
//   mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/lead-e2e
//   node tests/e2e/internal-mail.e2e.mjs
//
// No file ever reaches Cloudinary here: only uploads that the filter refuses are tried.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
for (const k of ['NODEMAILER_EMAIL', 'NODEMAILER_PASS', 'SMTP_HOST', 'MSG91_AUTHKEY', 'SMS_PROVIDER', 'TEAMN_CHAT_KEY', 'ORS_API_KEY', 'GEMINI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'HF_TOKEN', 'POLLEN_KEY', 'REVIEW_AUTO_SEND_FROM', 'TIMEBOX_API_URL', 'TIMEBOX_API_KEY', 'CLOUDINARY_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET']) {
  process.env[k] = '';
}
await mongoose.connect('mongodb://127.0.0.1:27099/internal_mail_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
assert.equal(mongoose.connection.name, 'internal_mail_e2e', 'SAFETY: not our own database');
await mongoose.connection.dropDatabase();

const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const imp = (p) => import(new URL(p, root)).then((m) => m.default ?? m);
const User = await imp('models/User.js');
const Notification = await imp('models/Notification.js');
const MailBoxItem = await imp('models/MailBoxItem.js');
const MailMessage = await imp('models/MailMessage.js');
const { ensureDefaultRoles } = await import(new URL('controllers/roleController.js', root));
const { sanitizeErrorResponses, errorHandler } = await import(new URL('middleware/errorMiddleware.js', root));
const { CEO_ROLE } = await import(new URL('utils/ceoAccess.js', root));
await import(new URL('utils/asyncErrors.js', root));
await ensureDefaultRoles();
await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));

const app = express();
app.use('/api/mail', express.json({ limit: '1mb' }));
app.use(express.json());
app.use(sanitizeErrorResponses);
app.use('/api/mail', await imp('routes/mailRoutes.js'));
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api/mail`;

const call = async (method, path, who, body) => {
  const res = await fetch(`${base}${path}`, { method, headers: { ...(who ? { authorization: `Bearer ${who.token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text };
};
const upload = async (who, name, type, bytes = 10) => {
  const fd = new FormData();
  fd.append('file', new Blob([new Uint8Array(bytes)], { type }), name);
  const res = await fetch(`${base}/attachments`, { method: 'POST', headers: { authorization: `Bearer ${who.token}` }, body: fd });
  return { status: res.status, body: await res.json().catch(() => ({})) };
};

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try { await fn(); pass += 1; console.log(`  ✔ ${name}`); } catch (e) { failures.push(name); console.log(`  ✖ ${name}\n      ${String(e.message).split('\n').slice(0, 10).join('\n      ')}`); }
};

let n = 0;
const login = async (key, role, extra = {}) => {
  n += 1;
  const user = await User.create({ name: key, email: `${key}${n}@e2e.test`, password: 'secret123', role, ...extra });
  return { id: String(user._id), name: key, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
const admin = await login('Admin', 'admin');
const asha = await login('Asha', 'manager');
const binu = await login('Binu', 'crm');
const chitra = await login('Chitra', 'hr');
const dev = await login('Dev', 'manager');
const ceo = await login('Ceo', CEO_ROLE);
const gone = await login('Gone', 'manager', { active: false });

const delta = (text) => JSON.stringify([{ insert: `${text}\n` }]);
const mail = (to, subject, text, more = {}) => ({ to, subject, bodyDelta: delta(text), bodyText: text, ...more });
const folder = async (who, f, q = '') => (await call('GET', `/folders/${f}${q ? `?q=${encodeURIComponent(q)}` : ''}`, who)).body;

console.log('Internal mail e2e');

let first;
await check('send: needs a recipient, a subject and a message', async () => {
  assert.equal((await call('POST', '/send', asha, mail([], 'Hi', 'x'))).status, 400);
  assert.equal((await call('POST', '/send', asha, mail([binu.id], '', 'x'))).status, 400);
  assert.equal((await call('POST', '/send', asha, mail([binu.id], 'Hi', '  '))).status, 400);
  assert.equal((await call('POST', '/send', asha, mail(['nope'], 'Hi', 'x'))).status, 400);
  assert.equal((await call('POST', '/send', asha, mail([gone.id], 'Hi', 'x'))).status, 400, 'inactive login refused');
  assert.equal((await call('POST', '/send', asha, mail([binu.id], 'Hi', 'x', { bodyDelta: '<script>' }))).status, 400);
  assert.equal((await call('POST', '/send', null, mail([binu.id], 'Hi', 'x'))).status, 401);
  assert.equal(await MailMessage.countDocuments(), 0);
});

await check('send: to + cc + bcc land in each inbox, sender gets Sent', async () => {
  const r = await call('POST', '/send', asha, mail([binu.id], 'Quarterly targets', 'Please review the targets.', { cc: [chitra.id], bcc: [dev.id] }));
  assert.equal(r.status, 201, r.text);
  first = r.body;
  for (const who of [binu, chitra, dev]) {
    const inbox = await folder(who, 'inbox');
    assert.equal(inbox.total, 1, `${who.name} inbox`);
    assert.equal(inbox.items[0].subject, 'Quarterly targets');
    assert.equal(inbox.items[0].unread, 1);
    assert.equal(inbox.items[0].fromName, 'Asha');
    assert.ok(!inbox.items[0].toNames.includes('Dev'), 'BCC name hidden in list');
  }
  const sent = await folder(asha, 'sent');
  assert.equal(sent.total, 1);
  assert.ok(sent.items[0].toNames.includes('Dev'), 'sender sees BCC name');
  assert.equal((await folder(asha, 'inbox')).total, 0);
});

await check('unread count and read / unread toggling are per person', async () => {
  assert.equal((await call('GET', '/unread-count', binu)).body.count, 1);
  assert.equal((await call('PATCH', `/threads/${first.threadId}`, binu, { read: true })).status, 200);
  assert.equal((await call('GET', '/unread-count', binu)).body.count, 0);
  assert.equal((await call('GET', '/unread-count', chitra)).body.count, 1, 'Chitra still unread');
});

await check('BCC is visible only to the sender', async () => {
  const forSender = (await call('GET', `/threads/${first.threadId}`, asha)).body;
  assert.equal(forSender.messages[0].bcc.length, 1);
  for (const who of [binu, chitra, dev]) {
    const t = (await call('GET', `/threads/${first.threadId}`, who)).body;
    assert.deepEqual(t.messages[0].bcc, [], `${who.name} must not see BCC`);
  }
});

await check('nobody else, admins included, can open or change the mail', async () => {
  for (const who of [admin, ceo]) {
    assert.equal((await call('GET', `/threads/${first.threadId}`, who)).status, 404, `${who.name} read`);
    assert.equal((await call('PATCH', `/threads/${first.threadId}`, who, { trashed: true })).status, 404, `${who.name} trash`);
    assert.equal((await folder(who, 'inbox')).total, 0);
  }
  assert.equal((await call('GET', '/threads/not-an-id', binu)).status, 404);
});

await check('alert goes to recipients only, no admin copy, never the sender', async () => {
  const notes = await Notification.find({ type: 'mail_received' }).lean();
  const to = notes.map((x) => String(x.recipient)).sort();
  assert.deepEqual(to, [binu.id, chitra.id, dev.id].sort());
  assert.equal(notes[0].link, `/mail/thread/${first.threadId}`);
  assert.equal(notes[0].title, 'New mail from Asha');
});

await check('reply stays in the thread; reply-all from a BCC recipient leaks nothing', async () => {
  const r = await call('POST', '/send', binu, mail([asha.id], 'Re: Quarterly targets', 'Reviewed, looks fine.', { inReplyTo: first.id, kind: 'reply' }));
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.threadId, first.threadId);
  const t = (await call('GET', `/threads/${first.threadId}`, asha)).body;
  assert.equal(t.messages.length, 2);
  assert.equal(t.messages[1].bodyText, 'Reviewed, looks fine.');
  assert.equal(t.subject, 'Quarterly targets');
  // Chitra was not on the reply: she still sees only the first message.
  assert.equal((await call('GET', `/threads/${first.threadId}`, chitra)).body.messages.length, 1);
  // Asha's inbox now has the conversation.
  const inbox = await folder(asha, 'inbox');
  assert.equal(inbox.total, 1);
  assert.equal(inbox.items[0].threadId, first.threadId);
});

await check('cannot reply to a mail you do not hold', async () => {
  const r = await call('POST', '/send', admin, mail([asha.id], 'Re: x', 'hi', { inReplyTo: first.id, kind: 'reply' }));
  assert.equal(r.status, 404);
});

await check('forward starts a new conversation and may carry the attachments', async () => {
  const r = await call('POST', '/send', chitra, mail([dev.id], 'Fwd: Quarterly targets', 'FYI', { inReplyTo: first.id, kind: 'forward' }));
  assert.equal(r.status, 201, r.text);
  assert.notEqual(r.body.threadId, first.threadId);
  assert.equal(r.body.kind, 'forward');
});

await check('folder list groups a conversation into one row', async () => {
  const sentAsha = await folder(asha, 'sent');
  assert.equal(sentAsha.total, 1);
  const inboxDev = await folder(dev, 'inbox');
  assert.equal(inboxDev.total, 2, 'original + forward');
});

await check('search finds by subject, body and sender', async () => {
  assert.equal((await folder(binu, 'inbox', 'quarterly')).total, 1);
  assert.equal((await folder(binu, 'inbox', 'review the')).total, 1);
  assert.equal((await folder(binu, 'inbox', 'asha')).total, 1);
  assert.equal((await folder(binu, 'inbox', 'nothing-like-this')).total, 0);
  const odd = await call('GET', `/folders/inbox?q=${encodeURIComponent('.*(')}`, binu);
  assert.equal(odd.status, 200, 'regex characters are safe');
  assert.equal(odd.body.total, 0);
});

await check('star and Starred folder', async () => {
  await call('PATCH', `/threads/${first.threadId}`, chitra, { starred: true });
  const st = await folder(chitra, 'starred');
  assert.equal(st.total, 1);
  assert.equal(st.items[0].starred, true);
  assert.equal((await folder(binu, 'starred')).total, 0, 'only Chitra starred it');
});

await check('trash is per person; restore; delete forever only from Trash', async () => {
  assert.equal((await call('DELETE', `/threads/${first.threadId}`, binu)).status, 400, 'must be in Trash first');
  await call('PATCH', `/threads/${first.threadId}`, binu, { trashed: true });
  assert.equal((await folder(binu, 'inbox')).total, 0);
  assert.equal((await folder(binu, 'trash')).total, 1);
  assert.equal((await folder(asha, 'inbox')).total, 1, "Asha's copy untouched");
  await call('PATCH', `/threads/${first.threadId}`, binu, { trashed: false });
  assert.equal((await folder(binu, 'trash')).total, 0);
  await call('PATCH', `/threads/${first.threadId}`, binu, { trashed: true });
  assert.equal((await call('DELETE', `/threads/${first.threadId}`, binu)).status, 200);
  assert.equal((await call('GET', `/threads/${first.threadId}`, binu)).status, 404);
  assert.equal((await call('GET', `/threads/${first.threadId}`, asha)).body.messages.length, 2, 'others keep it');
});

await check('trash older than 30 days is emptied (own copy only)', async () => {
  await call('PATCH', `/threads/${first.threadId}`, chitra, { trashed: true });
  await MailBoxItem.updateMany({ userId: chitra.id, threadId: first.threadId }, { $set: { trashedAt: new Date(Date.now() - 31 * 86_400_000) } });
  assert.equal((await folder(chitra, 'trash')).total, 0);
  assert.equal(await MailBoxItem.countDocuments({ userId: chitra.id, threadId: first.threadId }), 0);
  assert.ok((await MailBoxItem.countDocuments({ userId: dev.id, threadId: first.threadId })) > 0, "Dev's copy untouched");
});

let draft;
await check('drafts: save, update, only the owner sees them, send once', async () => {
  const c = await call('POST', '/drafts', asha, mail([binu.id], 'Draft subject', 'half written'));
  assert.equal(c.status, 201, c.text);
  draft = c.body;
  assert.equal((await folder(asha, 'drafts')).total, 1);
  assert.equal((await folder(binu, 'inbox')).items.some((i) => i.subject === 'Draft subject'), false, 'not delivered');
  assert.equal((await call('PUT', `/drafts/${draft.id}`, binu, mail([asha.id], 'x', 'x'))).status, 404, 'not your draft');
  const u = await call('PUT', `/drafts/${draft.id}`, asha, mail([binu.id, dev.id], 'Leave policy update', 'Final text.'));
  assert.equal(u.status, 200, u.text);
  assert.equal((await folder(asha, 'drafts')).items[0].subject, 'Leave policy update');
  const [s1, s2] = await Promise.all([
    call('POST', '/send', asha, { draftId: draft.id, ...mail([binu.id, dev.id], 'Leave policy update', 'Final text.') }),
    call('POST', '/send', asha, { draftId: draft.id, ...mail([binu.id, dev.id], 'Leave policy update', 'Final text.') }),
  ]);
  assert.equal([s1.status, s2.status].filter((s) => s === 201).length, 1, `sent exactly once (${s1.status}, ${s2.status})`);
  assert.ok([404, 409].includes(s1.status === 201 ? s2.status : s1.status), 'second press refused');
  assert.equal((await folder(asha, 'drafts')).total, 0);
  assert.equal(await MailBoxItem.countDocuments({ messageId: draft.id, folder: 'inbox' }), 2, 'one copy each');
  assert.equal((await call('PUT', `/drafts/${draft.id}`, asha, mail([binu.id], 'edit', 'edit'))).status, 404, 'sent mail cannot be edited');
});

await check('discard a draft', async () => {
  const c = await call('POST', '/drafts', asha, mail([], '', ''));
  assert.equal(c.status, 201, c.text);
  assert.equal((await call('DELETE', `/drafts/${c.body.id}`, asha)).status, 200);
  assert.equal(await MailMessage.countDocuments({ _id: c.body.id }), 0);
});

await check('attachments: only CRM mail uploads may be attached', async () => {
  const bad = await call('POST', '/send', asha, mail([binu.id], 'Doc', 'see file', { attachments: [{ url: 'https://evil.example/x.pdf', name: 'x.pdf' }] }));
  assert.equal(bad.status, 400);
  const many = Array.from({ length: 6 }, () => ({ url: 'https://res.cloudinary.com/x/raw/upload/team_n_crm/mail/a.pdf', name: 'a.pdf' }));
  assert.equal((await call('POST', '/send', asha, mail([binu.id], 'Doc', 'x', { attachments: many }))).status, 400);
});

await check('attachments: wrong file types and oversize files are refused before any upload', async () => {
  assert.equal((await upload(asha, 'run.exe', 'application/octet-stream')).status, 400);
  assert.equal((await upload(asha, 'page.html', 'text/html')).status, 400);
  assert.equal((await upload(asha, 'big.pdf', 'application/pdf', 10 * 1024 * 1024 + 1)).status, 413);
});

await check('attachment download: only people on the mail, valid index only', async () => {
  // a stored attachment pointing at our mail folder (no real file: the fetch itself is not exercised here)
  const msg = await MailMessage.findById(first.id);
  msg.attachments = [{ url: 'https://res.cloudinary.com/x/raw/upload/team_n_crm/mail/a.pdf', name: 'a.pdf', size: 1, mime: 'application/pdf' }];
  await msg.save();
  assert.equal((await call('GET', `/attachments/${first.id}/0`, admin)).status, 404, 'admin not on the mail');
  assert.equal((await call('GET', `/attachments/${first.id}/0`, ceo)).status, 404, 'leadership not on the mail');
  assert.equal((await call('GET', `/attachments/${first.id}/5`, asha)).status, 404, 'no such file');
  assert.equal((await call('GET', `/attachments/not-an-id/0`, asha)).status, 404);
  assert.equal((await call('GET', `/attachments/${first.id}/0`, null)).status, 401);
});

await check('leadership logins can send and read their own mail', async () => {
  const r = await call('POST', '/send', asha, mail([ceo.id], 'Board note', 'For your review.'));
  assert.equal(r.status, 201, r.text);
  assert.equal((await folder(ceo, 'inbox')).total, 1);
  const rep = await call('POST', '/send', ceo, mail([asha.id], 'Re: Board note', 'Approved.', { inReplyTo: r.body.id, kind: 'reply' }));
  assert.equal(rep.status, 201, rep.text);
  assert.equal((await call('PATCH', `/threads/${r.body.threadId}`, ceo, { starred: true })).status, 200);
});

// ── Phase 2 ──
await check('signature: each person keeps their own', async () => {
  assert.equal((await call('GET', '/settings', asha)).body.signatureText, '');
  const sig = { signatureDelta: delta('Asha Menon\nSales Manager'), signatureText: 'Asha Menon\nSales Manager', autoSignature: true };
  assert.equal((await call('PUT', '/settings', asha, sig)).status, 200);
  assert.equal((await call('GET', '/settings', asha)).body.signatureText, 'Asha Menon\nSales Manager');
  assert.equal((await call('GET', '/settings', binu)).body.signatureText, '', "not Binu's");
  assert.equal((await call('PUT', '/settings', asha, { ...sig, signatureDelta: '<b>' })).status, 400);
});

await check('templates: shared only by admin / HR, personal only for the owner', async () => {
  const body = { name: 'Leave notice', subject: 'Leave on {{date}}', bodyDelta: delta('Dear {{recipient_name}},'), bodyText: 'Dear {{recipient_name}},' };
  assert.equal((await call('POST', '/templates', asha, { ...body, shared: true })).status, 403, 'manager cannot share');
  const shared = await call('POST', '/templates', chitra, { ...body, shared: true }); // HR
  assert.equal(shared.status, 201, shared.text);
  const personal = await call('POST', '/templates', asha, { ...body, name: 'My follow-up' });
  assert.equal(personal.status, 201, personal.text);
  const forBinu = (await call('GET', '/templates', binu)).body;
  assert.deepEqual(forBinu.templates.map((t) => t.name), ['Leave notice'], "sees the shared one, not Asha's");
  assert.equal(forBinu.templates[0].canEdit, false);
  assert.equal(forBinu.canManageShared, false);
  assert.equal((await call('PUT', `/templates/${shared.body.id}`, binu, body)).status, 403);
  assert.equal((await call('DELETE', `/templates/${personal.body.id}`, binu)).status, 404, "Asha's is invisible to Binu");
  assert.equal((await call('PUT', `/templates/${personal.body.id}`, asha, { ...body, name: 'Renamed' })).status, 200);
  assert.equal((await call('POST', '/templates', asha, { name: '' })).status, 400);
  assert.equal((await call('DELETE', `/templates/${shared.body.id}`, admin)).status, 200, 'admin manages shared');
});

await check('links: a mail about a lead shows on that lead only for people holding it', async () => {
  const Lead = await imp('models/Lead.js');
  const lead = await Lead.collection.insertOne({ name: 'Fathima Bride', phone: '9000000001', createdAt: new Date() });
  const leadId = String(lead.insertedId);
  assert.equal((await call('POST', '/send', asha, mail([binu.id], 'About Fathima', 'Call her today', { links: [{ type: 'lead', id: 'nope' }] }))).status, 400);
  assert.equal((await call('POST', '/send', asha, mail([binu.id], 'About Fathima', 'x', { links: [{ type: 'lead', id: String(new mongoose.Types.ObjectId()) }] }))).status, 400, 'missing record');
  const s = await call('POST', '/send', asha, mail([binu.id], 'About Fathima', 'Call her today', { links: [{ type: 'lead', id: leadId }] }));
  assert.equal(s.status, 201, s.text);
  assert.deepEqual(s.body.links, [{ type: 'lead', id: leadId, label: 'Lead · Fathima Bride' }]);
  const forBinu = (await call('GET', `/linked?type=lead&id=${leadId}`, binu)).body;
  assert.equal(forBinu.total, 1);
  assert.equal(forBinu.items[0].subject, 'About Fathima');
  assert.equal((await call('GET', `/linked?type=lead&id=${leadId}`, admin)).body.total, 0, 'admin not on it sees nothing');
  assert.equal((await call('GET', `/linked?type=lead&id=${leadId}`, chitra)).body.total, 0);
  assert.equal((await call('GET', '/linked?type=nope&id=x', asha)).status, 400);
  assert.equal((await call('GET', `/threads/${s.body.threadId}`, binu)).body.messages[0].links[0].label, 'Lead · Fathima Bride');
});

await check('recipient picker lists active logins except yourself', async () => {
  const list = (await call('GET', '/recipients', asha)).body;
  const names = list.map((u) => u.name);
  assert.ok(names.includes('Binu') && names.includes('Ceo'));
  assert.ok(!names.includes('Asha'), 'not yourself');
  assert.ok(!names.includes('Gone'), 'no inactive login');
});

server.close();
await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) { console.log('Failed:', failures.join('; ')); process.exit(1); }
