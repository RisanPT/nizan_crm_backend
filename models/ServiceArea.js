import mongoose from 'mongoose';
import { MARKETS } from '../utils/agentSettings.js';

// Where the AI may quote: one row per pincode (or per pincode prefix) of a market. NO pincode data is shipped in code; the lists come from the
// business and are loaded by scripts/loadServiceAreas.js (or the loadServiceAreas service). A lookup tries the exact pincode, then the longest
// prefix (utils/serviceAreas.js). Until rows exist every pincode is "outside the served areas" (router rule outside_area).
const serviceAreaSchema = new mongoose.Schema(
  {
    pincode: { type: String, default: '', trim: true }, // exact, 6 digits, or ''
    pincodePrefix: { type: String, default: '', trim: true }, // 2 to 5 digits, or ''
    market: { type: String, enum: MARKETS, required: true },
    city: { type: String, default: '' },
    district: { type: String, default: '' },
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);

serviceAreaSchema.index({ pincode: 1 });
serviceAreaSchema.index({ pincodePrefix: 1 });
serviceAreaSchema.index({ market: 1, active: 1 });

export default mongoose.model('ServiceArea', serviceAreaSchema);
