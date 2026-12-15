// Phase B: recording a message the agent service REALLY sent to a customer (direction 'outbound_sent'). Rules only; the database side is
// services/agentSentMessages.js. The CRM itself still sends nothing: it only keeps the record, and only while the market's sendEnabled
// setting is on (default off). Staff approve / reject stays a status change and never sends.
import { isObjectId } from './agentHandovers.js';
import { LANGUAGES } from './botRouter.js';
import { TEXT_MAX, TEXT_MIN } from './agentMessages.js';

export const PROVIDER_ID_MAX = 200;
// A clock a little ahead of ours is fine; a time far in the future is a mistake.
export const SENT_AT_FUTURE_SLACK_MS = 10 * 60 * 1000;

const text = (v, max) => String(v ?? '').trim().slice(0, max);

/**
 * Checks POST /api/bot/messages with direction 'outbound_sent':
 *   { leadId, direction: 'outbound_sent', providerMessageId, text?, draftId?, sentAt?, language? }
 * `text` may be left out only when `draftId` is given (the draft's text is used). Returns { ok, value, errors }.
 */
export const validateSentMessage = (body = {}, now = new Date()) => {
  const errors = [];
  if (!isObjectId(body.leadId)) errors.push('"leadId" is required and must be a valid id.');
  if (body.direction !== 'outbound_sent') errors.push('"direction" must be outbound_sent.');
  const raw = String(body.providerMessageId ?? '').trim();
  if (!raw || raw.length > PROVIDER_ID_MAX) errors.push(`"providerMessageId" is required (1 to ${PROVIDER_ID_MAX} characters).`);
  const draftId = body.draftId == null || body.draftId === '' ? null : String(body.draftId);
  if (draftId && !isObjectId(draftId)) errors.push('"draftId" must be a valid id.');
  const t = text(body.text, TEXT_MAX + 1);
  if (t.length > TEXT_MAX || (!t && !draftId)) errors.push(`"text" needs ${TEXT_MIN} to ${TEXT_MAX} characters (it may be left out only with "draftId").`);
  let sentAt = now;
  if (body.sentAt != null && body.sentAt !== '') {
    const d = new Date(body.sentAt);
    if (Number.isNaN(d.getTime())) errors.push('"sentAt" must be an ISO time.');
    else if (d.getTime() > now.getTime() + SENT_AT_FUTURE_SLACK_MS) errors.push('"sentAt" is in the future.');
    else sentAt = d;
  }
  const language = body.language == null || body.language === '' ? '' : String(body.language).toLowerCase();
  if (language && !LANGUAGES.includes(language)) errors.push(`"language" must be one of ${LANGUAGES.join(', ')} or empty.`);
  if (errors.length) return { ok: false, value: null, errors };
  return { ok: true, errors: [], value: { leadId: String(body.leadId), providerMessageId: raw, draftId, text: t, sentAt, language } };
};

/** Why a sent message is not recorded, or null. Only the market's own switch counts; a lead without a market is never "on". */
export const sendRefusal = ({ settings, market }) => {
  if (!market) return { status: 409, code: 'SEND_DISABLED', message: 'The lead has no market, so sending is not switched on for it. Nothing was stored.' };
  if (settings?.sendEnabled?.[market] !== true) return { status: 409, code: 'SEND_DISABLED', message: `Sending is switched off for ${market} (sendEnabled). Nothing was stored.` };
  return null;
};
