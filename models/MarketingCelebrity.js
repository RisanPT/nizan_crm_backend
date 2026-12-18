import mongoose from 'mongoose';

// A celebrity the Marketing team works with, or wants to (Portfolio Management → Celebrities): who they are, how to reach them (their
// manager), what they charge, where the relationship stands, and every contact with them (calls, meetings, gifts…). Their shoots are the
// shoot plans that name them (MarketingShoot.celebrityIds) — never typed twice; their portfolio is those shoots' gallery items.
// The rules for what may be saved: utils/marketingContacts.js.

export const CELEBRITY_PROFESSIONS = ['actress', 'actor', 'model', 'influencer', 'singer', 'dancer', 'anchor', 'sports', 'other'];
// where the relationship stands: someone to approach → in talks → working with us → worked with us before; or never to be contacted
export const CELEBRITY_STATUSES = ['prospect', 'in_talks', 'active', 'past', 'do_not_contact'];
// TALENT (2026-12-17): the list holds everyone in front of the camera the team books — models, celebrities, influencers, others. Brides
// are never typed here: they come from their bookings.
export const TALENT_KINDS = ['model', 'celebrity', 'influencer', 'other'];
export const INTERACTION_KINDS = ['call', 'meeting', 'message', 'shoot', 'event', 'gift', 'other'];

const interactionSchema = new mongoose.Schema(
  {
    key: { type: String, required: true }, // the entry's own id (removing one finds it by this)
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ }, // the IST day it happened
    kind: { type: String, enum: INTERACTION_KINDS, default: 'other' },
    note: { type: String, default: '', trim: true, maxlength: 1000 },
    byName: { type: String, default: '' },
    byUser: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    at: { type: Date, default: Date.now },
  },
  { _id: false },
);

const marketingCelebritySchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    profession: { type: String, enum: CELEBRITY_PROFESSIONS, default: 'other' },
    city: { type: String, default: '', trim: true, maxlength: 80 },
    instagram: { type: String, default: '', trim: true, maxlength: 200 }, // a handle (@name) or a link
    followers: { type: Number, default: null, min: 0 },
    photoUrl: { type: String, default: '', trim: true },
    // how to reach them — usually through their manager
    managerName: { type: String, default: '', trim: true, maxlength: 100 },
    managerPhone: { type: String, default: '', trim: true, maxlength: 20 },
    managerEmail: { type: String, default: '', trim: true, lowercase: true, maxlength: 120 },
    // what they charge for a shoot or an appearance (₹), as a range
    feeMin: { type: Number, default: null, min: 0 },
    feeMax: { type: Number, default: null, min: 0 },
    status: { type: String, enum: CELEBRITY_STATUSES, default: 'prospect' },
    notes: { type: String, default: '', trim: true, maxlength: 2000 },
    interactions: { type: [interactionSchema], default: [] },
    // ── Talent (2026-12-17) ──
    kind: { type: String, enum: TALENT_KINDS, default: 'celebrity' },
    birthday: { type: String, default: '', match: /^(\d{2}-\d{2})?$/ }, // MM-DD — a wish on the day
    isMinor: { type: Boolean, default: false }, // a release then needs a parent / guardian
    guardianName: { type: String, default: '', trim: true, maxlength: 100 },
    rateCard: { type: String, default: '', trim: true, maxlength: 300 }, // their usual fee, in words ("₹15k a day, ₹25k with reels")
    agencyId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingVendor', default: null }, // a model booked through an agency
    followUpOn: { type: String, default: '', match: /^(\d{4}-\d{2}-\d{2})?$/ }, // the day to get back to them
    // after each shoot (models): 1–5 on punctuality and on camera — "Book again" reads the average
    ratings: {
      type: [{ shootId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingShoot' }, punctuality: { type: Number, min: 1, max: 5 }, onCamera: { type: Number, min: 1, max: 5 }, note: { type: String, default: '', maxlength: 300 }, byName: { type: String, default: '' }, at: { type: Date, default: Date.now }, _id: false }],
      default: [],
    },
    reminded: { type: [String], default: [] }, // birthday / follow-up reminders sent ("bday:2026", "follow:2026-12-20")
    archived: { type: Boolean, default: false }, // kept for the record, out of the pickers
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

marketingCelebritySchema.index({ archived: 1, name: 1 });
marketingCelebritySchema.index({ status: 1 });

export default mongoose.model('MarketingCelebrity', marketingCelebritySchema);
