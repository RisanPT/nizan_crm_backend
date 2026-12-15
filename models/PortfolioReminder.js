import mongoose from 'mongoose';

// What the portfolio's hand-in reminders already sent (services/portfolioReminders.js): one record per key — a work day
// ("<booking id>|<day>": its artists were asked for the photos and videos) or a day's digest to the Artist Head ("head|<day>").
// The record is CLAIMED before the reminder goes out (a unique key), so a restart or a second server never sends it twice.
const portfolioReminderSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    sentAt: { type: Date, default: Date.now },
  },
  { versionKey: false },
);

// the records are only needed while a reminder could still go out: kept 30 days
portfolioReminderSchema.index({ sentAt: 1 }, { expireAfterSeconds: 30 * 24 * 3600 });

export default mongoose.model('PortfolioReminder', portfolioReminderSchema);
