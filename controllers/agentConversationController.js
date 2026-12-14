import { addStaffNote, approveDraft, editApproveDraft, getThread, listConversations, rejectDraft } from '../services/agentMessages.js';
import { auditStaff, refuse } from './agentStaffHelpers.js';

// @route GET /api/agent-conversations?botStatus=&market=&hasDrafts=&q=&limit=&before= — one row per lead with messages; names masked per role, no phone.
export const getConversations = async (req, res) => {
  res.json(await listConversations(req.query, req.user));
};

// @route GET /api/agent-conversations/:leadId/messages?limit=&before= — { lead, items, openHandover }
export const getMessages = async (req, res) => {
  const r = await getThread(req.params.leadId, req.query);
  return r.ok ? res.json(r.thread) : refuse(res, r);
};

// @route POST /api/agent-conversations/:leadId/notes — body { text }: an internal staff note, never a customer message.
export const postNote = async (req, res) => {
  const r = await addStaffNote(req.params.leadId, req.user, req.body);
  await auditStaff(req, { action: 'message.note', targetType: 'lead', targetId: req.params.leadId, r, okSummary: 'Added a staff note' });
  return r.ok ? res.status(201).json(r.message) : refuse(res, r);
};

// The three decisions change a draft's status ONLY. Nothing is ever sent to a customer; deliveredAt stays null.
const decision = (action, run, word) => async (req, res) => {
  const r = await run(req);
  await auditStaff(req, { action, targetType: 'message', targetId: req.params.id, r, okSummary: `${word} a draft for lead ${r.message?.leadId ?? ''} (status only, nothing sent)` });
  return r.ok ? res.json(r.message) : refuse(res, r);
};

// @route POST /api/agent-messages/:id/approve
export const approve = decision('message.approve', (req) => approveDraft(req.params.id, req.user), 'Approved');

// @route POST /api/agent-messages/:id/edit-approve — body { text }
export const editApprove = decision('message.edit_approve', (req) => editApproveDraft(req.params.id, req.user, req.body), 'Edited and approved');

// @route POST /api/agent-messages/:id/reject — body { reason? }
export const reject = decision('message.reject', (req) => rejectDraft(req.params.id, req.user, req.body), 'Rejected');
