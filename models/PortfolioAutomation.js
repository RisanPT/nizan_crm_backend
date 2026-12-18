import mongoose from 'mongoose';
import { SWITCH_KEYS } from '../utils/portfolioAutomation.js';

// Portfolio Management → Setup → Automation: one record (key 'main') — a switch for each automation, the days it works with, and the
// one-time "gather the gallery's videos into company folders" job's state. Rules and defaults: utils/portfolioAutomation.js.
const portfolioAutomationSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'main', unique: true },
    switches: Object.fromEntries(SWITCH_KEYS.map((k) => [k, { type: Boolean, default: undefined }])),
    editDays: { type: Number, default: undefined, min: 1, max: 30 },
    reviewWaitDays: { type: Number, default: undefined, min: 1, max: 14 },
    postByDays: { type: Number, default: undefined, min: 1, max: 30 },
    // the daily reminders' time (IST minutes) — 09:30 when not set
    reminderAtMin: { type: Number, default: undefined, min: 0, max: 1439 },
    lastReminderDay: { type: String, default: '' }, // the IST day the reminders last ran (each runs once a day)
    // gathering the artists' gallery videos (pasted links) into the company Dropbox — started by a manager after the dry run
    gatherStartedAt: { type: Date, default: null },
    gatherStartedByName: { type: String, default: '' },
    updatedByName: { type: String, default: '' },
  },
  { timestamps: true },
);

export default mongoose.models.PortfolioAutomation || mongoose.model('PortfolioAutomation', portfolioAutomationSchema);
