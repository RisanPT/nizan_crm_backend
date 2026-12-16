import express from 'express';
import { protect, attachRolePermissions } from '../middleware/authMiddleware.js';
import {
  addRow,
  approveWeek,
  crmReportGuard,
  deleteRow,
  exportReport,
  exportWeek,
  getDashboard,
  getRegister,
  getWeek,
  listRegisters,
  reopenWeek,
  saveMonthNote,
  saveNote,
  saveWeek,
  submitWeek,
  updateRow,
} from '../controllers/crmReportController.js';

// The CRM Weekly & Monthly Report: /api/crm-report — the dashboard, the registers, the weekly form and its workflow, the export.
const router = express.Router();
router.use(protect, attachRolePermissions, crmReportGuard);

router.get('/dashboard', getDashboard);
router.get('/export', exportReport);
router.get('/registers', listRegisters);
router.get('/registers/:key', getRegister);
router.post('/registers/:key', addRow);
router.put('/registers/:key/notes', saveNote);
router.put('/registers/:key/rows/:id', updateRow);
router.delete('/registers/:key/rows/:id', deleteRow);
router.get('/week', getWeek);
router.get('/week/export', exportWeek);
router.put('/week', saveWeek);
router.post('/week/submit', submitWeek);
router.post('/week/approve', approveWeek);
router.post('/week/reopen', reopenWeek);
router.put('/month-note', saveMonthNote);

export default router;
