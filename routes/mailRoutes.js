import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { mailUpload } from '../middleware/mailUpload.js';
import {
  getRecipients,
  getUnreadCount,
  getFolder,
  getThread,
  updateThread,
  deleteThreadForever,
  createDraft,
  updateDraft,
  deleteDraft,
  sendMail,
  uploadAttachment,
  downloadAttachment,
} from '../controllers/mailController.js';
import {
  getSettings,
  updateSettings,
  listTemplates,
  createTemplate,
  updateTemplate,
  deleteTemplate,
  getLinked,
} from '../controllers/mailExtrasController.js';

// Internal staff-to-staff mail. Every signed-in staff login has Mail; what each
// person can see is limited to their own mailbox inside the controller.
const router = express.Router();
router.use(protect);

router.get('/recipients', getRecipients);
router.get('/unread-count', getUnreadCount);
router.get('/folders/:folder', getFolder);

router.get('/threads/:threadId', getThread);
router.patch('/threads/:threadId', updateThread);
router.delete('/threads/:threadId', deleteThreadForever);

router.post('/drafts', createDraft);
router.put('/drafts/:id', updateDraft);
router.delete('/drafts/:id', deleteDraft);

router.post('/send', sendMail);
router.post('/attachments', mailUpload, uploadAttachment);
// open / download one attachment of a mail you hold (also reachable with ?token= from a browser tab)
router.get('/attachments/:messageId/:index', downloadAttachment);

// Phase 2: signature, templates, the mails about a CRM record
router.get('/settings', getSettings);
router.put('/settings', updateSettings);
router.get('/templates', listTemplates);
router.post('/templates', createTemplate);
router.put('/templates/:id', updateTemplate);
router.delete('/templates/:id', deleteTemplate);
router.get('/linked', getLinked);

export default router;
