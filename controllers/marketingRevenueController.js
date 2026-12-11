// GET /api/marketing/campaign-hub/revenue?from=&to=&brand= — Marketing Revenue: what marketing brought in (ex-GST, by the day the booking
// was made), what it cost (ad spend, offline & events, approved shoots), the return, by lead source and by campaign, and the trend.
// The Campaigns hub's gate (Marketing roles) is in routes/marketingCampaignHubRoutes.js. Rules: utils/marketingRevenue.js.
import { cleanRange } from '../utils/marketingLeadReportInput.js';
import { toDateStr } from './marketingEodController.js';
import { marketingRevenue } from '../services/marketingRevenue.js';

export const getRevenue = async (req, res) => {
  const r = cleanRange(req.query, toDateStr());
  if (!r.ok) {
    res.status(400);
    throw new Error(r.message);
  }
  res.json(await marketingRevenue(r.value));
};
