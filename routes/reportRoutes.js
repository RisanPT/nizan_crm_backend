import express from 'express';
import {
  getFinanceReport,
  getFinancialAnalystReport,
} from '../controllers/reportController.js';
import {
  getMonthEndReview,
  getMonthlyTarget,
  saveMonthlyTarget,
} from '../controllers/monthEndController.js';
import {
  getDecisions,
  createDecision,
  updateDecision,
  deleteDecision,
} from '../controllers/ceoDecisionController.js';
import {
  listDepartments,
  getDepartmentReport,
  saveDepartmentReport,
} from '../controllers/deptReportController.js';
import { protect, attachRolePermissions } from '../middleware/authMiddleware.js';
import { canReadAnalystReport, onlyIf } from '../utils/financeAccess.js';

const router = express.Router();

router.get('/finance', protect, getFinanceReport); // an artist gets only their own expenses
router.get('/financial-analyst', protect, attachRolePermissions, onlyIf(canReadAnalystReport), getFinancialAnalystReport);

// Month-End Review + Monthly Planning (CEO finance review).
router.get('/month-end', protect, getMonthEndReview);
router.get('/targets', protect, getMonthlyTarget);
router.put('/targets', protect, saveMonthlyTarget);

// CEO decisions / action items.
router.get('/decisions', protect, getDecisions);
router.post('/decisions', protect, createDecision);
router.put('/decisions/:id', protect, updateDecision);
router.delete('/decisions/:id', protect, deleteDecision);

// Departmental month-end reviews + planning (Sales/Marketing/HR/Ops/CRM/IT/Inventory).
router.get('/departments', protect, listDepartments);
router.get('/department/:dept', protect, getDepartmentReport);
router.put('/department/:dept', protect, saveDepartmentReport);

export default router;
