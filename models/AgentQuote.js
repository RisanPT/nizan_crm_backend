import mongoose from 'mongoose';
import { MARKETS } from '../utils/agentSettings.js';
import { CURRENCY, QUOTE_STATUSES } from '../utils/agentQuotes.js';

// A quote the AI bot made for a lead (Phase B, plan step 5). Rules: utils/agentQuotes.js; database side: services/agentQuotes.js.
// The price is copied from the CRM's own package prices at the time of the quote (never invented). A quote HOLDS NO DATE: it reserves
// nothing. `status` is what was stored; a draft or sent quote past `validUntil` reads as expired (computed on read, no scheduler).
const lineItemSchema = new mongoose.Schema(
  {
    kind: { type: String, default: 'package' },
    label: { type: String, default: '' },
    amount: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const agentQuoteSchema = new mongoose.Schema(
  {
    leadId: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead', required: true },
    market: { type: String, enum: MARKETS, required: true },
    packageId: { type: mongoose.Schema.Types.ObjectId, ref: 'Package', required: true },
    packageName: { type: String, default: '' },
    eventDate: { type: String, required: true }, // 'YYYY-MM-DD' (Indian day)
    venue: {
      city: { type: String, default: '' },
      pincode: { type: String, default: '' },
      districtId: { type: mongoose.Schema.Types.ObjectId, ref: 'District', default: null },
      district: { type: String, default: '' },
      regionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Region', default: null },
      region: { type: String, default: '' },
      zone: { type: String, default: '' }, // the CRM place whose price was used (the district, or the region)
    },
    priceSource: { type: String, enum: ['district', 'region'], required: true },
    lineItems: { type: [lineItemSchema], default: [] },
    total: { type: Number, required: true, min: 0 },
    advance: { type: Number, required: true, min: 0 },
    currency: { type: String, default: CURRENCY },
    status: { type: String, enum: QUOTE_STATUSES, default: 'draft' },
    validityDays: { type: Number, required: true },
    validUntil: { type: Date, required: true },
    windowAtQuote: { type: Number, required: true }, // whole days from the day of the quote to the event
    windowDays: { type: Number, required: true }, // the market's booking window when the quote was made
    note: { type: String, default: '' },
    createdBy: {
      type: { type: String, enum: ['bot', 'user'], required: true },
      id: { type: String, default: '' },
      name: { type: String, default: '' },
    },
    expiredAt: { type: Date, default: null },
    expiredBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    expiredByName: { type: String, default: '' },
    expireReason: { type: String, default: '' },
    supersededAt: { type: Date, default: null },
    supersededBy: { type: mongoose.Schema.Types.ObjectId, ref: 'AgentQuote', default: null },
  },
  { timestamps: true },
);

agentQuoteSchema.index({ leadId: 1, createdAt: -1 });
agentQuoteSchema.index({ status: 1, validUntil: 1 });
agentQuoteSchema.index({ market: 1, createdAt: -1 });

export default mongoose.model('AgentQuote', agentQuoteSchema);
