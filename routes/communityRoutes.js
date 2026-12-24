import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { mailUpload } from '../middleware/mailUpload.js';
import * as c from '../controllers/communityController.js';

// Community: private team groups. Every signed-in staff login has it; what each
// person sees is limited to their own groups inside the controller.
const router = express.Router();
router.use(protect);

router.get('/me', c.getMe);
router.get('/people', c.getPeople);
router.get('/unread-count', c.getUnreadCount);

router.get('/groups', c.getGroups);
router.post('/groups', c.createGroup);
router.get('/groups/:id', c.getGroup);
router.patch('/groups/:id', c.updateGroup);
router.delete('/groups/:id', c.deleteGroup);
router.post('/groups/:id/members', c.addMembers);
router.delete('/groups/:id/members/:userId', c.removeMember);
router.put('/groups/:id/members/:userId/admin', c.setMemberAdmin);
router.post('/groups/:id/leave', c.leaveGroup);
router.put('/groups/:id/mute', c.muteGroup);

router.get('/groups/:id/messages', c.getMessages);
router.post('/groups/:id/messages', c.sendMessage);
router.patch('/groups/:id/messages/:messageId', c.editMessage);
router.delete('/groups/:id/messages/:messageId', c.deleteMessage);
router.put('/groups/:id/messages/:messageId/pin', c.pinMessage);
router.get('/groups/:id/messages/:messageId/seen', c.getSeen);
router.post('/groups/:id/read', c.markRead);

router.post('/groups/:id/attachments', c.requireMember, mailUpload, c.uploadAttachment);
// also reachable with ?token= from a browser tab
router.get('/groups/:id/messages/:messageId/files/:index', c.downloadAttachment);

export default router;
