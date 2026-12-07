import mongoose from 'mongoose';
import MailMessage, { MAIL_LINK_TYPES } from '../models/MailMessage.js';
import MailBoxItem from '../models/MailBoxItem.js';
import MailSettings from '../models/MailSettings.js';
import MailTemplate from '../models/MailTemplate.js';
import { isLeaveDeskUser } from '../utils/leaveDesk.js';

// Internal mail, Phase 2 (Reports/Internal_Mail_Plan.md): signature, templates,
// and the mails about a CRM record. Privacy is the same as Phase 1: a record's
// mail list only ever shows mails the caller holds themselves.

const isId = (v) => mongoose.isValidObjectId(v) && String(new mongoose.Types.ObjectId(String(v))) === String(v);
const MAX_SIGNATURE_DELTA = 20_000;
const MAX_TEMPLATE_DELTA = 300_000;
const MAX_TEMPLATES_PER_PERSON = 50;

/// Shared templates are managed by admin and HR logins (same people as the leave desk).
export const canManageSharedTemplates = (user) => isLeaveDeskUser(user);

const cleanDelta = (raw, max) => {
  let d = raw == null ? '' : raw;
  if (typeof d !== 'string') d = JSON.stringify(d);
  if (!d) return '';
  if (d.length > max) return null;
  try {
    const parsed = JSON.parse(d);
    const ops = Array.isArray(parsed) ? parsed : parsed?.ops;
    return Array.isArray(ops) ? JSON.stringify(ops) : null;
  } catch {
    return null;
  }
};

// ── signature ──────────────────────────────────────────────────────────────────

const settingsOut = (s) => ({
  signatureDelta: s?.signatureDelta || '',
  signatureText: s?.signatureText || '',
  autoSignature: s ? s.autoSignature !== false : true,
});

/** GET /api/mail/settings — the caller's signature. */
export const getSettings = async (req, res) => {
  const s = await MailSettings.findOne({ userId: req.user._id }).lean();
  res.json(settingsOut(s));
};

/** PUT /api/mail/settings { signatureDelta, signatureText, autoSignature } */
export const updateSettings = async (req, res) => {
  const b = req.body || {};
  const signatureDelta = cleanDelta(b.signatureDelta, MAX_SIGNATURE_DELTA);
  if (signatureDelta === null) return res.status(400).json({ message: 'The signature could not be read or is too long.' });
  const signatureText = String(b.signatureText ?? '').trim();
  if (signatureText.length > 2000) return res.status(400).json({ message: 'Keep the signature under 2000 characters.' });
  const s = await MailSettings.findOneAndUpdate(
    { userId: req.user._id },
    {
      $set: {
        signatureDelta: signatureText ? signatureDelta : '',
        signatureText,
        autoSignature: b.autoSignature !== false,
      },
      $setOnInsert: { userId: req.user._id },
    },
    { upsert: true, new: true },
  ).lean();
  res.json(settingsOut(s));
};

// ── templates ──────────────────────────────────────────────────────────────────

const templateOut = (t, user) => {
  const mine = String(t.ownerId) === String(user._id);
  return {
    id: String(t._id),
    name: t.name,
    subject: t.subject,
    bodyDelta: t.bodyDelta,
    bodyText: t.bodyText,
    shared: Boolean(t.shared),
    ownerName: t.ownerName,
    canEdit: t.shared ? canManageSharedTemplates(user) : mine,
    updatedAt: t.updatedAt,
  };
};

/** GET /api/mail/templates — shared templates plus the caller's own. */
export const listTemplates = async (req, res) => {
  const list = await MailTemplate.find({ $or: [{ shared: true }, { ownerId: req.user._id, shared: false }] })
    .sort({ shared: -1, name: 1 })
    .lean();
  res.json({
    canManageShared: canManageSharedTemplates(req.user),
    templates: list.map((t) => templateOut(t, req.user)),
  });
};

const readTemplate = (b) => {
  const name = String(b?.name ?? '').trim();
  if (!name) return { error: 'Give the template a name.' };
  if (name.length > 120) return { error: 'Keep the name under 120 characters.' };
  const subject = String(b?.subject ?? '').trim();
  if (subject.length > 300) return { error: 'Keep the subject under 300 characters.' };
  const bodyDelta = cleanDelta(b?.bodyDelta, MAX_TEMPLATE_DELTA);
  if (bodyDelta === null) return { error: 'The template text could not be read or is too long.' };
  const bodyText = String(b?.bodyText ?? '').slice(0, 100_000);
  if (!subject && !bodyText.trim()) return { error: 'Add a subject or some text.' };
  return { value: { name, subject, bodyDelta, bodyText } };
};

/** POST /api/mail/templates { name, subject, bodyDelta, bodyText, shared } */
export const createTemplate = async (req, res) => {
  const { value, error } = readTemplate(req.body);
  if (error) return res.status(400).json({ message: error });
  const shared = req.body?.shared === true;
  if (shared && !canManageSharedTemplates(req.user)) {
    return res.status(403).json({ message: 'Only admin and HR can create templates for everyone.' });
  }
  if (!shared) {
    const n = await MailTemplate.countDocuments({ ownerId: req.user._id, shared: false });
    if (n >= MAX_TEMPLATES_PER_PERSON) return res.status(400).json({ message: `You can keep up to ${MAX_TEMPLATES_PER_PERSON} personal templates.` });
  }
  const t = await MailTemplate.create({ ...value, shared, ownerId: req.user._id, ownerName: req.user.name || '' });
  res.status(201).json(templateOut(t.toObject(), req.user));
};

const findEditable = async (id, user) => {
  if (!isId(id)) return { status: 404, message: 'Template not found.' };
  const t = await MailTemplate.findById(id);
  if (!t) return { status: 404, message: 'Template not found.' };
  if (t.shared ? !canManageSharedTemplates(user) : String(t.ownerId) !== String(user._id)) {
    // someone else's personal template is invisible; a shared one is read-only
    return t.shared ? { status: 403, message: 'Only admin and HR can change templates for everyone.' } : { status: 404, message: 'Template not found.' };
  }
  return { t };
};

/** PUT /api/mail/templates/:id */
export const updateTemplate = async (req, res) => {
  const found = await findEditable(req.params.id, req.user);
  if (!found.t) return res.status(found.status).json({ message: found.message });
  const { value, error } = readTemplate(req.body);
  if (error) return res.status(400).json({ message: error });
  Object.assign(found.t, value);
  await found.t.save();
  res.json(templateOut(found.t.toObject(), req.user));
};

/** DELETE /api/mail/templates/:id */
export const deleteTemplate = async (req, res) => {
  const found = await findEditable(req.params.id, req.user);
  if (!found.t) return res.status(found.status).json({ message: found.message });
  await found.t.deleteOne();
  res.json({ ok: true });
};

// ── mails about a record ───────────────────────────────────────────────────────

/**
 * GET /api/mail/linked?type=lead|booking|employee&id=<record id>
 * The caller's own conversations (not in Trash) that have a mail linked to the record, newest first.
 */
export const getLinked = async (req, res) => {
  const type = String(req.query.type || '');
  const id = String(req.query.id || '');
  if (!MAIL_LINK_TYPES.includes(type) || !isId(id)) return res.status(400).json({ message: 'Unknown record.' });
  const linked = await MailMessage.find({ 'links.type': type, 'links.id': id, status: 'sent' }).select('_id').lean();
  if (linked.length === 0) return res.json({ total: 0, items: [] });
  const items = await MailBoxItem.aggregate([
    { $match: { userId: req.user._id, messageId: { $in: linked.map((m) => m._id) }, trashedAt: null, folder: { $ne: 'drafts' } } },
    { $sort: { sentAt: -1, _id: -1 } },
    {
      $group: {
        _id: '$threadId',
        latest: { $first: '$$ROOT' },
        count: { $sum: 1 },
        unread: { $sum: { $cond: [{ $eq: ['$read', false] }, 1, 0] } },
      },
    },
    { $sort: { 'latest.sentAt': -1 } },
    { $limit: 100 },
  ]);
  res.json({
    total: items.length,
    items: items.map((g) => ({
      threadId: String(g._id),
      messageId: String(g.latest.messageId),
      folder: g.latest.folder,
      subject: g.latest.subject,
      preview: String(g.latest.bodyText || '').replace(/\s+/g, ' ').trim().slice(0, 160),
      fromName: g.latest.fromName,
      toNames: g.latest.toNames,
      senders: [g.latest.fromName].filter(Boolean),
      at: g.latest.sentAt,
      count: g.count,
      unread: g.unread,
      starred: Boolean(g.latest.starred),
      hasAttachments: Boolean(g.latest.hasAttachments),
    })),
  });
};
