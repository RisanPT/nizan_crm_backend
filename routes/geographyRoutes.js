// The Geography screen (2026-12-02): the tree with its numbers, search, things to fix, a district's pincodes, what uses a place,
// and pincode changes in bulk. Only for the people who manage geography (utils/geoAccess.js). services/geographyAdmin.js.
import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { geoEditor } from '../middleware/geoEditor.js';
import { GeoError, addPincodes, geoPincodes, geoProblems, geoSearch, geoTree, geoUsage, movePincodes, setPincodeStatus } from '../services/geographyAdmin.js';

const router = express.Router();
router.use(protect, ...geoEditor);

const handle = (fn) => async (req, res) => {
  try {
    res.json(await fn(req));
  } catch (err) {
    if (err instanceof GeoError) return res.status(err.status).json({ message: err.message, ...err.extra });
    console.error('[geography]', err);
    return res.status(500).json({ message: 'Could not load the geography right now.' });
  }
};

// @route GET /api/geography/tree?period=fy|12m|all
router.get('/tree', handle((req) => geoTree({ period: String(req.query.period || 'fy') })));
// @route GET /api/geography/search?q=673631 | Feroke | Kozhikode
router.get('/search', handle((req) => geoSearch(req.query.q)));
// @route GET /api/geography/problems
router.get('/problems', handle(() => geoProblems()));
// @route GET /api/geography/pincodes?districtId=&q=&status=&page=&limit=
router.get('/pincodes', handle((req) => geoPincodes({ districtId: String(req.query.districtId || ''), q: req.query.q, status: String(req.query.status || ''), page: req.query.page, limit: req.query.limit })));
// @route GET /api/geography/usage/:level/:id  — what still uses a place (zone|state|region|district)
router.get('/usage/:level/:id', handle((req) => geoUsage(req.params.level, req.params.id)));
// @route POST /api/geography/pincodes/move   { ids, districtId }
router.post('/pincodes/move', handle((req) => movePincodes(req.body?.ids, req.body?.districtId)));
// @route POST /api/geography/pincodes/status { ids, status: active|inactive }
router.post('/pincodes/status', handle((req) => setPincodeStatus(req.body?.ids, req.body?.status)));
// @route POST /api/geography/pincodes/add    { items: [{ code, districtId }] }
router.post('/pincodes/add', handle((req) => addPincodes(req.body?.items)));

export default router;
