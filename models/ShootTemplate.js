import mongoose from 'mongoose';
import { OUTPUT_KEYS } from './MarketingShoot.js';

// A shoot TEMPLATE (2026-12-17, Portfolio automation): "Bridal (client)", "Model shoot", "Celebrity shoot", "Influencer collab",
// "Brand / product" — what such a shoot usually plans (outputs, checklist, storyboard frames, crew roles, cost lines, who is in front
// of the camera). "New Shoot Plan → From template" fills the form with it; "Save as template" makes one from a shoot. Rules:
// utils/shootTemplates.js.
export const TEMPLATE_KINDS = ['bridal', 'model', 'celebrity', 'influencer', 'brand', 'other'];
const shootTemplateSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    kind: { type: String, enum: TEMPLATE_KINDS, default: 'other' },
    category: { type: String, default: '', trim: true, maxlength: 80 },
    shootType: { type: String, default: '', trim: true, maxlength: 60 },
    pillar: { type: String, default: '', trim: true, maxlength: 120 },
    brief: { objective: { type: String, default: '', maxlength: 1000 }, audience: { type: String, default: '', maxlength: 300 }, notes: { type: String, default: '', maxlength: 2000 } },
    planned: Object.fromEntries(OUTPUT_KEYS.map((k) => [k, { type: Number, default: 0, min: 0, max: 200 }])),
    checklist: { type: [{ type: String, trim: true, maxlength: 160 }], default: [] },
    storyboard: { type: [{ description: { type: String, maxlength: 500 }, shotType: { type: String, default: '', maxlength: 60 }, durationSec: { type: Number, default: 0 }, _id: false }], default: [] },
    crewRoles: { type: [{ type: String, trim: true, maxlength: 80 }], default: [] },
    costLines: { type: [{ label: { type: String, maxlength: 120 }, category: { type: String, default: 'other' }, amount: { type: Number, default: 0, min: 0 }, _id: false }], default: [] },
    // who is usually in front of the camera: "bride", "model" ×2, "celebrity" (Talent lines with no person chosen yet)
    talentKinds: { type: [{ type: String, enum: ['bride', 'model', 'celebrity', 'influencer', 'other'] }], default: [] },
    editDays: { type: Number, default: null, min: 1, max: 30 }, // days after the shoot the edits are due (the setting when not set)
    isDefault: { type: Boolean, default: false },
    archived: { type: Boolean, default: false },
    createdByName: { type: String, default: '' },
  },
  { timestamps: true },
);
shootTemplateSchema.index({ archived: 1, name: 1 });
export default mongoose.models.ShootTemplate || mongoose.model('ShootTemplate', shootTemplateSchema);
