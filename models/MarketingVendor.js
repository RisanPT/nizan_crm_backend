import mongoose from 'mongoose';

// A vendor the Marketing team hires for shoots (Portfolio Management → Vendors): photographers, videographers, jewellery and costume
// houses, stylists, locations… Not the inventory suppliers (models/Vendor.js — the stock the company buys). The shoots a vendor worked
// on are the shoot plans that name them (MarketingShoot.vendors), with what they did and the amount agreed there — never typed twice.
// The rules for what may be saved: utils/marketingContacts.js.

export const VENDOR_TYPES = ['photographer', 'videographer', 'jewellery', 'costume', 'stylist', 'makeup', 'hair', 'location', 'decor', 'props', 'equipment', 'other'];
export const RATE_UNITS = ['per_day', 'per_shoot', 'per_hour', 'per_item', 'other'];

const marketingVendorSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 }, // the business or the person
    type: { type: String, enum: VENDOR_TYPES, default: 'other' },
    contactName: { type: String, default: '', trim: true, maxlength: 100 },
    phone: { type: String, default: '', trim: true, maxlength: 20 },
    email: { type: String, default: '', trim: true, lowercase: true, maxlength: 120 },
    instagram: { type: String, default: '', trim: true, maxlength: 200 },
    portfolioUrl: { type: String, default: '', trim: true }, // their website or portfolio link
    city: { type: String, default: '', trim: true, maxlength: 80 },
    // their usual rate (₹) and what it is for; rateNote for anything more ("₹15,000 a day, travel extra")
    rate: { type: Number, default: null, min: 0 },
    rateUnit: { type: String, enum: RATE_UNITS, default: 'per_day' },
    rateNote: { type: String, default: '', trim: true, maxlength: 300 },
    rating: { type: Number, default: 0, min: 0, max: 5 }, // 0 = not rated yet
    // each shoot's rating of them (2026-12-17): the shoot owner rates every vendor once the shoot completes; rating = their average
    ratings: { type: [{ shootId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingShoot' }, score: { type: Number, min: 1, max: 5 }, note: { type: String, default: '', maxlength: 300 }, byName: { type: String, default: '' }, at: { type: Date, default: Date.now }, _id: false }], default: [] },
    notes: { type: String, default: '', trim: true, maxlength: 2000 },
    archived: { type: Boolean, default: false }, // kept for the record, out of the pickers
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

marketingVendorSchema.index({ archived: 1, type: 1, name: 1 });

export default mongoose.model('MarketingVendor', marketingVendorSchema);
