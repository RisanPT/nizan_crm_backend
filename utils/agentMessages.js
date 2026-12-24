// Conversations and drafts: the messages of a lead, the drafts the bot writes and the rules for showing them. Rules only; the database side
// is services/agentMessages.js. STEP 3 SENDS NOTHING: approving a draft only changes its direction; `deliveredAt` stays null.
import { LANGUAGES } from './botRouter.js';
import { isObjectId } from './agentHandovers.js';
import { UNKNOWN_NAME } from './botLeads.js';
import { getPath, leadSalesMode } from './agentSettings.js';
import { validateVoiceNote, voiceNoteView } from './agentVoiceNotes.js';

// outbound_sent (Phase B): a message the agent service really sent; stored only while the market's sendEnabled is on (services/agentSentMessages.js).
export const DIRECTIONS = ['inbound', 'outbound_draft', 'outbound_approved', 'outbound_rejected', 'staff_note', 'outbound_sent'];
export const BOT_DIRECTIONS = ['inbound', 'outbound_draft'];
export const TEXT_MIN = 1;
export const TEXT_MAX = 4000;
export const BOT_STATUSES = ['active', 'limited', 'paused', 'manual', 'stopped'];

const text = (v, max) => String(v ?? '').trim().slice(0, max);

const cleanText = (v) => {
  const t = text(v, TEXT_MAX + 1);
  return t.length >= TEXT_MIN && t.length <= TEXT_MAX ? { ok: true, text: t } : { ok: false, text: '' };
};
const cleanLanguage = (v) => (v == null || v === '' ? { ok: true, language: '' } : LANGUAGES.includes(String(v).toLowerCase()) ? { ok: true, language: String(v).toLowerCase() } : { ok: false, language: '' });

/** Checks POST /api/bot/messages: { ok, value, errors }. Only the two bot directions. */
export const validateBotMessage = (body = {}) => {
  const errors = [];
  if (!isObjectId(body.leadId)) errors.push('"leadId" is required and must be a valid id.');
  if (!BOT_DIRECTIONS.includes(body.direction)) errors.push(`"direction" must be one of ${BOT_DIRECTIONS.join(', ')}.`);
  const t = cleanText(body.text);
  if (!t.ok) errors.push(`"text" needs ${TEXT_MIN} to ${TEXT_MAX} characters.`);
  const l = cleanLanguage(body.language);
  if (!l.ok) errors.push(`"language" must be one of ${LANGUAGES.join(', ')} or empty.`);
  // Voice-notes step: an inbound message may say it was a WhatsApp voice note (utils/agentVoiceNotes.js). Never on a draft.
  let voiceNote = null;
  if (body.voiceNote != null) {
    if (body.direction !== 'inbound') errors.push('"voiceNote" is allowed only on an inbound message.');
    else {
      const vn = validateVoiceNote(body.voiceNote);
      if (vn.ok) voiceNote = vn.value;
      else errors.push(...vn.errors);
    }
  }
  if (errors.length) return { ok: false, value: null, errors };
  return { ok: true, errors: [], value: { leadId: String(body.leadId), direction: body.direction, text: t.text, language: l.language, externalId: text(body.externalId, 120), voiceNote } };
};

/** A staff note or an edited text: { ok, text, errors }. */
export const validateText = (v) => {
  const t = cleanText(v);
  return t.ok ? { ok: true, text: t.text, errors: [] } : { ok: false, text: '', errors: [`"text" needs ${TEXT_MIN} to ${TEXT_MAX} characters.`] };
};

export const cleanRejectReason = (v) => text(v, 300);

/** "Priya Sharma" -> "Priya S."; one word stays as is; the placeholder name stays as is. */
export const maskName = (name) => {
  const n = String(name ?? '').trim();
  if (!n || n === UNKNOWN_NAME) return n;
  const parts = n.split(/\s+/);
  if (parts.length < 2) return parts[0];
  return `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`;
};

/** The name the caller may see in the LIST: full for managers and the assigned salesperson, else masked. Returns { name, nameMasked }. */
export const visibleName = (name, { isManager = false, isAssigned = false } = {}) => {
  if (isManager || isAssigned) return { name: String(name ?? ''), nameMasked: false };
  const masked = maskName(name);
  return { name: masked, nameMasked: masked !== String(name ?? '').trim() };
};

/**
 * What the bot is doing for this lead (derived, never stored); first match wins:
 * stopped (admin stop), manual (the market's mode is manual; a lead with no market follows marketlessLeadMode, manual by default), paused (a
 * handover is assigned), limited (waiting), active.
 */
export const botStatusOf = ({ settings, market, handoverStatus = null }) => {
  if (getPath(settings, 'stopped.sales') === true) return 'stopped';
  if (leadSalesMode(settings, market) === 'manual') return 'manual';
  if (handoverStatus === 'assigned') return 'paused';
  if (handoverStatus === 'waiting') return 'limited';
  return 'active';
};

/**
 * Why a bot draft is refused, or null when it may be written. Order: stopped (423), manual mode (409), paused by an assigned handover (409).
 * Option B: a lead with no market follows marketlessLeadMode (manual by default = 409 as before; hybrid = the draft is allowed, staff approve).
 * Returns { status, code, message } or null.
 */
export const draftRefusal = ({ settings, market, handoverStatus }) => {
  if (getPath(settings, 'stopped.sales') === true) return { status: 423, code: 'AGENT_STOPPED', message: 'The sales agent is stopped by an administrator. No draft was written.' };
  // The answer is word for word the one before Option B, so the default (manual) is unchanged for the agent service and the audit.
  if (leadSalesMode(settings, market) === 'manual') return { status: 409, code: 'AGENT_MODE_MANUAL', message: 'The agent is in manual mode for this market: it writes no drafts.' };
  if (handoverStatus === 'assigned') return { status: 409, code: 'BOT_PAUSED', message: 'A person has taken over this lead: the bot is paused and writes no drafts.' };
  return null;
};

export const toMessageView = (m) => ({
  id: String(m._id),
  leadId: String(m.leadId?._id ?? m.leadId),
  direction: m.direction,
  text: m.text,
  language: m.language ?? '',
  createdAt: m.createdAt,
  createdBy: m.createdBy ?? '',
  createdByName: m.createdByName ?? '',
  externalId: m.externalId ?? '',
  originalText: m.originalText ?? '',
  decidedAt: m.decidedAt ?? null,
  decidedBy: m.decidedBy ? String(m.decidedBy) : null,
  decidedByName: m.decidedByName ?? '',
  rejectReason: m.rejectReason ?? '',
  deliveredAt: m.deliveredAt ?? null,
  // Phase B: set only on an 'outbound_sent' record.
  providerMessageId: m.providerMessageId ?? '',
  draftId: m.draftId ? String(m.draftId) : null,
  sentAt: m.sentAt ?? null,
  // Voice-notes step: null unless the customer sent a voice note (then the text is its transcript or the "not transcribed" placeholder).
  voiceNote: voiceNoteView(m.voiceNote),
});

export const CONVERSATION_LIMIT_DEFAULT = 50;
export const CONVERSATION_LIMIT_MAX = 200;
export const THREAD_LIMIT_DEFAULT = 100;
export const THREAD_LIMIT_MAX = 500;

export const limitOf = (v, dflt, max) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : dflt;
};
