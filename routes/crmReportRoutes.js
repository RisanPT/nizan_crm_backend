import express from 'express';
import { protect, attachRolePermissions } from '../middleware/authMiddleware.js';
import {
  addRow,
  crmReportGuard,
  deleteRow,
  exportMonth,
  exportReport,
  exportWeek,
  getDashboard,
  getMonth,
  getRegister,
  getWeek,
  listRegisters,
  saveMonth,
  saveMonthNote,
  saveNote,
  saveWeek,
  updateRow,
} from '../controllers/crmReportController.js';

// The CRM Weekly & Monthly Report: /api/crm-report — the dashboard, the registers, the weekly and monthly forms, the export.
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
router.get('/month', getMonth);
router.get('/month/export', exportMonth);
router.put('/month', saveMonth);
router.put('/month-note', saveMonthNote);

export default router;
