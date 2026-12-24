import mongoose from 'mongoose';
import MailMessage from '../models/MailMessage.js';
import MailBoxItem from '../models/MailBoxItem.js';
import User from '../models/User.js';
import Department from '../models/Department.js';
import { notify } from '../utils/notify.js';
import { escapeRegex } from '../utils/escapeRegex.js';
import { uploadMailFile, isOurMailAttachmentUrl, signedMailDownloadUrl } from '../utils/mailMedia.js';
import { MAX_MAIL_ATTACHMENTS } from '../middleware/mailUpload.js';

// Internal staff-to-staff mail (Reports/Internal_Mail_Plan.md, Phase 1).
//
// Privacy rules:
//  - A user can only read a mail they hold a MailBoxItem for. Admins are NOT an
//    exception: mail is private between sender and recipients.
//  - BCC is shown only to the sender.
//  - Every action (read, star, trash, delete) touches only the caller's own
//    MailBoxItems, never anyone else's mailbox.
//  - "New mail" alerts are sent without the usual admin copy.

export const MAIL_NOTIFICATION_TYPE = 'mail_received';
const FOLDERS = ['inbox', 'sent', 'drafts', 'starred', 'trash'];
const TRASH_KEEP_DAYS = 30;
const MAX_RECIPIENTS = 100;
const MAX_SUBJECT = 300;
const MAX_BODY_DELTA = 300_000; // characters of Delta JSON
const MAX_BODY_TEXT = 100_000;

const { ObjectId } = mongoose.Types;
const isId = (v) => mongoose.isValidObjectId(v) && String(new ObjectId(String(v))) === String(v);
const idStr = (v) => (v == null ? '' : String(v._id ?? v));

const fail = (status, message) => {
  const err = new Error(message);
  err.status = status;
  return err;
};
const send = (res, err) => res.status(err.status || 500).json({ message: err.message });

// ── input cleaning ─────────────────────────────────────────────────────────────

const cleanIdList = (raw) => {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw fail(400, 'Recipients must be a list.');
  const out = [];
  for (const v of raw) {
    const s = idStr(v?.userId ?? v);
    if (!isId(s)) throw fail(400, 'One of the recipients is not valid.');
    if (!out.includes(s)) out.push(s);
  }
  return out;
};

/// Resolves user ids to {userId,name,email}, active logins only.
const resolvePeople = async (ids) => {
  if (ids.length === 0) return [];
  const users = await User.find({ _id: { $in: ids }, active: true }).select('name email').lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));
  const missing = ids.filter((id) => !byId.has(id));
  if (missing.length) throw fail(400, 'Some recipients no longer have an active CRM login.');
  return ids.map((id) => {
    const u = byId.get(id);
    return { userId: u._id, name: u.name || '', email: u.email || '' };
  });
};

const cleanBody = (bodyDelta, bodyText) => {
  let delta = bodyDelta == null ? '' : bodyDelta;
  if (typeof delta !== 'string') delta = JSON.stringify(delta);
  if (delta.length > MAX_BODY_DELTA) throw fail(413, 'The message is too long.');
  if (delta) {
    let parsed;
    try {
      parsed = JSON.parse(delta);
    } catch {
      throw fail(400, 'The message body could not be read.');
    }
    const ops = Array.isArray(parsed) ? parsed : parsed?.ops;
    if (!Array.isArray(ops)) throw fail(400, 'The message body could not be read.');
    delta = JSON.stringify(ops);
  }
  const text = String(bodyText ?? '').slice(0, MAX_BODY_TEXT);
  return { bodyDelta: delta, bodyText: text };
};

const cleanAttachments = (raw) => {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw fail(400, 'Attachments must be a list.');
  if (raw.length > MAX_MAIL_ATTACHMENTS) throw fail(400, `You can attach up to ${MAX_MAIL_ATTACHMENTS} files.`);
  return raw.map((a) => {
    const url = String(a?.url || '');
    if (!isOurMailAttachmentUrl(url)) throw fail(400, 'An attachment is not a file uploaded to CRM mail.');
    return {
      url,
      name: String(a?.name || 'file').slice(0, 150),
      size: Math.max(0, Number(a?.size) || 0),
      mime: String(a?.mime || '').slice(0, 120),
    };
  });
};

const MAX_LINKS = 3;
const LINK_MODELS = { lead: 'Lead', booking: 'Booking', employee: 'Employee' };

/// The server's own label for a linked record (what the chip on the mail says).
export const linkLabel = (type, rec) => {
  if (!rec) return '';
  if (type === 'lead') return `Lead · ${rec.name || 'Unnamed'}`;
  if (type === 'booking') {
    const no = rec.bookingNumber || String(rec._id).slice(-6).toUpperCase();
    return `Booking ${no}${rec.customerName ? ` · ${rec.customerName}` : ''}`;
  }
  return `${rec.name || 'Employee'}${rec.employeeCode ? ` (${rec.employeeCode})` : ''}`;
};

/// [{type, id}] → [{type, id, label}], each record checked to exist (max 3).
const resolveLinks = async (raw) => {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw fail(400, 'Links must be a list.');
  if (raw.length > MAX_LINKS) throw fail(400, `A mail can be linked to at most ${MAX_LINKS} records.`);
  const out = [];
  for (const l of raw) {
    const type = String(l?.type || '');
    const id = idStr(l?.id);
    if (!LINK_MODELS[type] || !isId(id)) throw fail(400, 'A linked record is not valid.');
    if (out.some((o) => o.type === type && String(o.id) === id)) continue;
    const rec = await mongoose
      .model(LINK_MODELS[type])
      .findById(id)
      .select('name customerName bookingNumber employeeCode')
      .lean();
    if (!rec) throw fail(400, 'A linked record no longer exists.');
    out.push({ type, id: rec._id, label: linkLabel(type, rec) });
  }
  return out;
};

const cleanKind = (k) => (['reply', 'reply_all', 'forward'].includes(k) ? k : '');

/// Everything a draft or a sent mail is made of, cleaned and checked.
const readComposeInput = async (body, me) => {
  const toIds = cleanIdList(body.to);
  const ccIds = cleanIdList(body.cc);
  const bccIds = cleanIdList(body.bcc);
  const all = [...new Set([...toIds, ...ccIds, ...bccIds])];
  if (all.length > MAX_RECIPIENTS) throw fail(400, `A mail can go to at most ${MAX_RECIPIENTS} people.`);
  const people = await resolvePeople(all);
  const byId = new Map(people.map((p) => [String(p.userId), p]));
  const subject = String(body.subject ?? '').trim();
  if (subject.length > MAX_SUBJECT) throw fail(400, `Keep the subject under ${MAX_SUBJECT} characters.`);

  let inReplyTo = null;
  let threadId = null;
  const kind = cleanKind(body.kind);
  if (body.inReplyTo != null && body.inReplyTo !== '') {
    if (!isId(String(body.inReplyTo))) throw fail(400, 'The mail you are replying to is not valid.');
    // Only a mail you hold yourself can be replied to or forwarded.
    const own = await MailBoxItem.findOne({ userId: me._id, messageId: body.inReplyTo }).lean();
    if (!own) throw fail(404, 'The mail you are replying to was not found.');
    inReplyTo = own.messageId;
    if (kind !== 'forward') threadId = own.threadId;
  }

  return {
    to: toIds.map((id) => byId.get(id)),
    cc: ccIds.map((id) => byId.get(id)),
    bcc: bccIds.map((id) => byId.get(id)),
    subject,
    ...cleanBody(body.bodyDelta, body.bodyText),
    attachments: cleanAttachments(body.attachments),
    links: await resolveLinks(body.links),
    inReplyTo,
    threadId,
    kind: inReplyTo ? kind : '',
  };
};

const namesOf = (list) => list.map((p) => p.name).filter(Boolean).join(', ');
const meAsPerson = (me) => ({ userId: me._id, name: me.name || '', email: me.email || '' });

// ── shaping responses ──────────────────────────────────────────────────────────

const personOut = (p) => ({ userId: idStr(p.userId), name: p.name, email: p.email });

const messageOut = (m, meId) => {
  const mine = idStr(m.from?.userId) === meId;
  return {
    id: idStr(m._id),
    threadId: idStr(m.threadId),
    inReplyTo: m.inReplyTo ? idStr(m.inReplyTo) : null,
    kind: m.kind || '',
    status: m.status,
    isMine: mine,
    from: personOut(m.from),
    to: (m.to || []).map(personOut),
    cc: (m.cc || []).map(personOut),
    // BCC is the sender's business only.
    bcc: mine ? (m.bcc || []).map(personOut) : [],
    subject: m.subject,
    bodyDelta: m.bodyDelta,
    bodyText: m.bodyText,
    attachments: (m.attachments || []).map((a) => ({ url: a.url, name: a.name, size: a.size, mime: a.mime })),
    links: (m.links || []).map((l) => ({ type: l.type, id: idStr(l.id), label: l.label })),
    sentAt: m.sentAt,
    updatedAt: m.updatedAt,
  };
};

const preview = (text) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, 160);

// ── recipients / counts ────────────────────────────────────────────────────────

/** GET /api/mail/recipients — every active CRM login, with department, for the To/CC/BCC picker. */
export const getRecipients = async (req, res) => {
  const users = await User.find({ active: true }).select('name email role departmentId').sort({ name: 1 }).lean();
  const deptIds = [...new Set(users.map((u) => idStr(u.departmentId)).filter(Boolean))];
  const depts = deptIds.length ? await Department.find({ _id: { $in: deptIds } }).select('name').lean() : [];
  const deptName = new Map(depts.map((d) => [String(d._id), d.name]));
  const meId = idStr(req.user._id);
  res.json(
    users
      .filter((u) => String(u._id) !== meId)
      .map((u) => ({
        userId: String(u._id),
        name: u.name || '',
        email: u.email || '',
        role: u.role || '',
        department: deptName.get(idStr(u.departmentId)) || '',
      })),
  );
};

/** GET /api/mail/unread-count — unread mails in the Inbox (badge on the menu). */
export const getUnreadCount = async (req, res) => {
  const count = await MailBoxItem.countDocuments({ userId: req.user._id, folder: 'inbox', read: false, trashedAt: null });
  res.json({ count });
};

// ── folder lists ───────────────────────────────────────────────────────────────

const folderMatch = (userId, folder) => {
  switch (folder) {
    case 'inbox':
      return { userId, folder: 'inbox', trashedAt: null };
    case 'sent':
      return { userId, folder: 'sent', trashedAt: null };
    case 'drafts':
      return { userId, folder: 'drafts', trashedAt: null };
    case 'starred':
      return { userId, starred: true, folder: { $ne: 'drafts' }, trashedAt: null };
    case 'trash':
      return { userId, trashedAt: { $ne: null } };
    default:
      return null;
  }
};

/** GET /api/mail/folders/:folder?page=1&limit=30&q= — conversations in a folder, newest first. */
export const getFolder = async (req, res) => {
  const folder = String(req.params.folder || '');
  if (!FOLDERS.includes(folder)) return res.status(404).json({ message: 'Unknown folder.' });
  const userId = req.user._id;
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 30));

  // Trash keeps mail for 30 days; older items in the caller's own trash are
  // removed when they look at it (their copy only).
  if (folder === 'trash') {
    const cutoff = new Date(Date.now() - TRASH_KEEP_DAYS * 86_400_000);
    await MailBoxItem.deleteMany({ userId, trashedAt: { $ne: null, $lt: cutoff } });
  }

  const match = folderMatch(userId, folder);
  const q = String(req.query.q || '').trim().slice(0, 100);
  if (q) {
    const rx = new RegExp(escapeRegex(q), 'i');
    match.$or = [{ subject: rx }, { bodyText: rx }, { fromName: rx }, { toNames: rx }];
  }

  // Drafts are listed one by one; everything else is grouped into conversations.
  const groupKey = folder === 'drafts' ? '$messageId' : '$threadId';
  const [result] = await MailBoxItem.aggregate([
    { $match: match },
    { $addFields: { sortAt: { $ifNull: ['$sentAt', '$updatedAt'] } } },
    { $sort: { sortAt: -1, _id: -1 } },
    {
      $group: {
        _id: groupKey,
        latest: { $first: '$$ROOT' },
        count: { $sum: 1 },
        unread: { $sum: { $cond: [{ $eq: ['$read', false] }, 1, 0] } },
        starred: { $max: '$starred' },
        hasAttachments: { $max: '$hasAttachments' },
        senders: { $addToSet: '$fromName' },
      },
    },
    { $sort: { 'latest.sortAt': -1, _id: -1 } },
    {
      $facet: {
        items: [{ $skip: (page - 1) * limit }, { $limit: limit }],
        total: [{ $count: 'n' }],
      },
    },
  ]);

  const items = (result?.items || []).map((g) => ({
    threadId: idStr(g.latest.threadId),
    messageId: idStr(g.latest.messageId),
    folder: g.latest.folder,
    subject: g.latest.subject,
    preview: preview(g.latest.bodyText),
    fromName: g.latest.fromName,
    toNames: g.latest.toNames,
    senders: (g.senders || []).filter(Boolean),
    at: g.latest.sortAt,
    count: g.count,
    unread: g.unread,
    starred: Boolean(g.starred),
    hasAttachments: Boolean(g.hasAttachments),
  }));
  res.json({ folder, page, limit, total: result?.total?.[0]?.n || 0, items });
};

// ── threads ────────────────────────────────────────────────────────────────────

/** GET /api/mail/threads/:threadId — the messages of one conversation that the caller holds. */
export const getThread = async (req, res) => {
  const { threadId } = req.params;
  if (!isId(threadId)) return res.status(404).json({ message: 'Mail not found.' });
  const meId = idStr(req.user._id);
  const items = await MailBoxItem.find({ userId: req.user._id, threadId }).lean();
  if (items.length === 0) return res.status(404).json({ message: 'Mail not found.' });

  const messages = await MailMessage.find({ _id: { $in: items.map((i) => i.messageId) } }).lean();
  messages.sort((a, b) => new Date(a.sentAt || a.updatedAt) - new Date(b.sentAt || b.updatedAt));
  const sent = messages.filter((m) => m.status === 'sent');
  const first = sent[0] || messages[0];
  res.json({
    threadId,
    subject: first?.subject || '',
    starred: items.some((i) => i.starred),
    trashed: items.every((i) => i.trashedAt),
    unread: items.filter((i) => i.folder === 'inbox' && !i.read).length,
    messages: messages.map((m) => messageOut(m, meId)),
  });
};

/**
 * PATCH /api/mail/threads/:threadId  { read?: bool, starred?: bool, trashed?: bool }
 * Applies to the caller's own copies of every mail in the conversation.
 */
export const updateThread = async (req, res) => {
  const { threadId } = req.params;
  if (!isId(threadId)) return res.status(404).json({ message: 'Mail not found.' });
  const set = {};
  if (typeof req.body?.read === 'boolean') set.read = req.body.read;
  if (typeof req.body?.starred === 'boolean') set.starred = req.body.starred;
  if (typeof req.body?.trashed === 'boolean') set.trashedAt = req.body.trashed ? new Date() : null;
  if (Object.keys(set).length === 0) return res.status(400).json({ message: 'Nothing to change.' });

  const filter = { userId: req.user._id, threadId };
  // Starring only marks received/sent copies (drafts aren't starred).
  if ('starred' in set && Object.keys(set).length === 1) filter.folder = { $ne: 'drafts' };
  const r = await MailBoxItem.updateMany(filter, { $set: set });
  if (r.matchedCount === 0) return res.status(404).json({ message: 'Mail not found.' });
  res.json({ ok: true, updated: r.modifiedCount });
};

/** DELETE /api/mail/threads/:threadId — delete forever from the caller's Trash (their copy only). */
export const deleteThreadForever = async (req, res) => {
  const { threadId } = req.params;
  if (!isId(threadId)) return res.status(404).json({ message: 'Mail not found.' });
  const items = await MailBoxItem.find({ userId: req.user._id, threadId }).select('trashedAt folder messageId').lean();
  if (items.length === 0) return res.status(404).json({ message: 'Mail not found.' });
  if (items.some((i) => !i.trashedAt)) return res.status(400).json({ message: 'Move the mail to Trash first.' });
  await MailBoxItem.deleteMany({ userId: req.user._id, threadId, trashedAt: { $ne: null } });
  // An own draft has no other holder, so its message goes too.
  const draftIds = items.filter((i) => i.folder === 'drafts').map((i) => i.messageId);
  if (draftIds.length) await MailMessage.deleteMany({ _id: { $in: draftIds }, status: 'draft', 'from.userId': req.user._id });
  res.json({ ok: true });
};

// ── drafts ─────────────────────────────────────────────────────────────────────

const draftItemFields = (msg) => ({
  subject: msg.subject,
  bodyText: msg.bodyText,
  fromName: msg.from.name,
  toNames: namesOf([...msg.to, ...msg.cc, ...msg.bcc]),
  hasAttachments: msg.attachments.length > 0,
});

/** POST /api/mail/drafts — save a new draft. */
export const createDraft = async (req, res) => {
  try {
    const input = await readComposeInput(req.body || {}, req.user);
    const _id = new ObjectId();
    const msg = await MailMessage.create({
      _id,
      ...input,
      threadId: input.threadId || _id,
      from: meAsPerson(req.user),
      status: 'draft',
    });
    await MailBoxItem.create({
      userId: req.user._id,
      messageId: msg._id,
      threadId: msg.threadId,
      folder: 'drafts',
      read: true,
      ...draftItemFields(msg),
    });
    res.status(201).json(messageOut(msg.toObject(), idStr(req.user._id)));
  } catch (err) {
    if (err.status) return send(res, err);
    throw err;
  }
};

const findOwnDraft = async (id, me) => {
  if (!isId(String(id))) throw fail(404, 'Draft not found.');
  const msg = await MailMessage.findOne({ _id: id, status: 'draft', 'from.userId': me._id });
  if (!msg) throw fail(404, 'Draft not found (it may already have been sent).');
  return msg;
};

/** PUT /api/mail/drafts/:id — update a draft (auto-save). */
export const updateDraft = async (req, res) => {
  try {
    const msg = await findOwnDraft(req.params.id, req.user);
    const input = await readComposeInput(req.body || {}, req.user);
    // A draft stays in the conversation it was started in.
    const { threadId, inReplyTo, kind, ...rest } = input;
    const updated = await MailMessage.findOneAndUpdate(
      { _id: msg._id, status: 'draft' },
      { $set: rest },
      { new: true },
    );
    if (!updated) throw fail(404, 'Draft not found (it may already have been sent).');
    await MailBoxItem.updateOne(
      { userId: req.user._id, messageId: msg._id },
      { $set: { ...draftItemFields(updated), trashedAt: null } },
    );
    res.json(messageOut(updated.toObject(), idStr(req.user._id)));
  } catch (err) {
    if (err.status) return send(res, err);
    throw err;
  }
};

/** DELETE /api/mail/drafts/:id — discard a draft. */
export const deleteDraft = async (req, res) => {
  try {
    const msg = await findOwnDraft(req.params.id, req.user);
    await MailMessage.deleteOne({ _id: msg._id, status: 'draft' });
    await MailBoxItem.deleteOne({ userId: req.user._id, messageId: msg._id });
    res.json({ ok: true });
  } catch (err) {
    if (err.status) return send(res, err);
    throw err;
  }
};

// ── sending ────────────────────────────────────────────────────────────────────

/**
 * POST /api/mail/send
 * { draftId?, to[], cc[], bcc[], subject, bodyDelta, bodyText, attachments[], inReplyTo?, kind? }
 * Sends a new mail, a reply / reply-all / forward, or an existing draft.
 * Once sent a mail cannot be edited or unsent.
 */
export const sendMail = async (req, res) => {
  try {
    const me = req.user;
    const body = req.body || {};
    let draft = null;
    if (body.draftId) draft = await findOwnDraft(body.draftId, me);
    const input = await readComposeInput(
      // A draft that was a reply keeps its place in the conversation.
      draft && !body.inReplyTo ? { ...body, inReplyTo: draft.inReplyTo, kind: draft.kind } : body,
      me,
    );
    const recipients = [...input.to, ...input.cc, ...input.bcc];
    if (recipients.length === 0) throw fail(400, 'Add at least one recipient.');
    if (!input.subject) throw fail(400, 'Add a subject.');
    if (!input.bodyText.trim() && input.attachments.length === 0) throw fail(400, 'Write a message or attach a file.');

    const sentAt = new Date();
    let msg;
    if (draft) {
      // Flip the draft to sent exactly once, even if Send is pressed twice.
      msg = await MailMessage.findOneAndUpdate(
        { _id: draft._id, status: 'draft' },
        {
          $set: {
            to: input.to,
            cc: input.cc,
            bcc: input.bcc,
            subject: input.subject,
            bodyDelta: input.bodyDelta,
            bodyText: input.bodyText,
            attachments: input.attachments,
            links: input.links,
            status: 'sent',
            sentAt,
          },
        },
        { new: true },
      );
      if (!msg) throw fail(409, 'This draft was already sent.');
    } else {
      const _id = new ObjectId();
      msg = await MailMessage.create({
        _id,
        ...input,
        threadId: input.threadId || _id,
        from: meAsPerson(me),
        status: 'sent',
        sentAt,
      });
    }

    const meId = idStr(me._id);
    const common = {
      messageId: msg._id,
      threadId: msg.threadId,
      sentAt,
      subject: msg.subject,
      bodyText: msg.bodyText,
      fromName: msg.from.name,
      hasAttachments: msg.attachments.length > 0,
    };
    // Sender's copy → Sent (replaces the draft copy if there was one).
    await MailBoxItem.updateOne(
      { userId: me._id, messageId: msg._id },
      {
        $set: { ...common, folder: 'sent', read: true, trashedAt: null, toNames: namesOf(recipients) },
        $setOnInsert: { userId: me._id },
      },
      { upsert: true },
    );
    // One Inbox copy per recipient (the sender, if they wrote to themselves,
    // already has the Sent copy). Receivers never see BCC names.
    const receiverIds = [...new Set(recipients.map((p) => idStr(p.userId)))].filter((id) => id !== meId);
    const visibleNames = namesOf([...msg.to, ...msg.cc]);
    if (receiverIds.length) {
      await MailBoxItem.insertMany(
        receiverIds.map((userId) => ({ ...common, userId, folder: 'inbox', read: false, toNames: visibleNames })),
        { ordered: false },
      ).catch((err) => {
        // A duplicate (same person twice) is harmless; anything else is not.
        if (err?.code !== 11000 && !err?.writeErrors?.every?.((e) => e.code === 11000)) throw err;
      });
      await notify({
        recipients: receiverIds,
        type: MAIL_NOTIFICATION_TYPE,
        title: `New mail from ${msg.from.name || 'a colleague'}`,
        body: msg.subject,
        link: `/mail/thread/${idStr(msg.threadId)}`,
        createdBy: me._id,
        excludeUserId: me._id,
        // Mail is private: admins don't get a copy of the alert.
        copyAdmins: false,
      });
    }

    res.status(201).json(messageOut(msg.toObject(), meId));
  } catch (err) {
    if (err.status) return send(res, err);
    throw err;
  }
};

// ── attachments ────────────────────────────────────────────────────────────────

const MIME_BY_EXT = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
};
// Browsers can show these themselves; Office files are downloaded instead.
const INLINE_EXT = new Set(['pdf', 'txt', 'csv', 'jpg', 'jpeg', 'png', 'webp', 'gif']);

/// The file type and whether it opens in the browser, from the attachment's name.
export const attachmentDelivery = (name) => {
  const ext = String(name || '').split('.').pop().toLowerCase();
  return { mime: MIME_BY_EXT[ext] || 'application/octet-stream', inline: INLINE_EXT.has(ext) };
};

/**
 * GET /api/mail/attachments/:messageId/:index[?download=1]
 * Streams one attachment through the server (like Company Reports): only for people who hold the mail,
 * with the right file type, so PDFs and images open in the browser and Office files download with their
 * own name. Opening the raw Cloudinary link does not work for documents (wrong type / PDF delivery blocked).
 */
export const downloadAttachment = async (req, res) => {
  const { messageId } = req.params;
  const index = Number.parseInt(req.params.index, 10);
  if (!isId(messageId) || !Number.isInteger(index) || index < 0) return res.status(404).json({ message: 'File not found.' });
  const held = await MailBoxItem.exists({ userId: req.user._id, messageId });
  if (!held) return res.status(404).json({ message: 'File not found.' });
  const msg = await MailMessage.findById(messageId).select('attachments').lean();
  const att = msg?.attachments?.[index];
  if (!att || !isOurMailAttachmentUrl(att.url)) return res.status(404).json({ message: 'File not found.' });
  await streamStoredFile(req, res, att, 'Mail');
};

/// Sends one stored file ({ url, name }) to the browser. The caller has already
/// checked that the person may open it. Also used by Community groups.
export const streamStoredFile = async (req, res, att, area) => {
  let upstream;
  try {
    upstream = await fetch(att.url);
    // Cloudinary refuses plain delivery of PDFs (and ZIPs) on accounts with that
    // restriction (HTTP 401/403): fetch it again through a signed download link.
    if (!upstream.ok && [401, 403, 404].includes(upstream.status)) {
      const signed = signedMailDownloadUrl(att.url);
      if (signed) {
        const retry = await fetch(signed);
        if (retry.ok) upstream = retry;
        else console.warn(`[${area}] signed attachment download HTTP ${retry.status}: ${att.url}`);
      }
    }
  } catch (err) {
    console.warn(`[${area}] attachment fetch failed:`, err?.message || err);
    return res.status(502).json({ message: 'The file could not be loaded. Please try again.' });
  }
  if (!upstream.ok) {
    console.warn(`[${area}] attachment fetch HTTP ${upstream.status}: ${att.url}`);
    return res.status(502).json({ message: `The file could not be loaded (HTTP ${upstream.status}).` });
  }
  const buf = Buffer.from(await upstream.arrayBuffer());
  const { mime, inline } = attachmentDelivery(att.name);
  const name = String(att.name || 'file').replace(/["\\\r\n]/g, '_');
  const asciiName = name.replace(/[^\x20-\x7e]/g, '_');
  const disposition = inline && String(req.query.download || '') !== '1' ? 'inline' : 'attachment';
  res.setHeader('Content-Type', mime);
  res.setHeader('Content-Disposition', `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.setHeader('Content-Length', buf.length);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(buf);
};

/** POST /api/mail/attachments (multipart, field `file`) → { url, name, size, mime } */
export const uploadAttachment = async (req, res) => {
  try {
    const att = await uploadMailFile(req.file);
    res.status(201).json(att);
  } catch (err) {
    console.warn('[Mail] attachment upload failed:', err?.message || err);
    res.status(502).json({ message: 'The file could not be uploaded. Please try again.' });
  }
};
