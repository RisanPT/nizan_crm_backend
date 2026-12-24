import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { countCalendarExport, exportCalendar, getBrideRecord, getLeaveClashes, getMarks, putBrideRecord } from '../controllers/brideCalendarController.js';

// The bride record and the calendar's other types — the CRM report's "Other points" (controllers/brideCalendarController.js).
export const brideRecordRoutes = express.Router();
brideRecordRoutes.use(protect);
brideRecordRoutes.get('/:bookingId', getBrideRecord);
brideRecordRoutes.put('/:bookingId', putBrideRecord);

export const calendarMarksRoutes = express.Router();
calendarMarksRoutes.use(protect);
calendarMarksRoutes.get('/', getMarks);
calendarMarksRoutes.get('/export/count', countCalendarExport);
calendarMarksRoutes.get('/export', exportCalendar);
calendarMarksRoutes.get('/leave-clashes/:leaveId', getLeaveClashes);
