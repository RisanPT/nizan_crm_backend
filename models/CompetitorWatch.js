import mongoose from 'mongoose';

// One day's deep-dive on ONE competitor — the "Competitor watch" section of a team member's Social Media Daily EOD
// (models/MarketingDailyReport.js), kept on the competitor in the Competitor Tracker as a dated entry. The weekly Growth Score
// snapshots (models/CompetitorSnapshot.js) are separate and are never written from here.
// The competitor's name, category and type are copied in, so an old watch still reads correctly after the competitor is renamed or
// removed (then `competitor` is null).

const n = { type: Number, default: null, min: 0 };
const s = (max = 300) => ({ type: String, default: '', trim: true, maxlength: max });
const yesNo = { type: Boolean, default: null };

const competitorWatchSchema = new mongoose.Schema(
  {
    competitor: { type: mongoose.Schema.Types.ObjectId, ref: 'Competitor', default: null },
    competitorName: s(120),
    category: s(40),
    tier: { type: String, enum: ['', 'direct', 'aspirational', 'emerging'], default: '' },
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ }, // the IST day of the report
    status: { type: String, enum: ['draft', 'submitted'], default: 'draft' },
    memberId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingTeamMember', required: true },
    authorUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    authorName: s(120),
    reportId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingDailyReport', required: true },
    // a competitor typed in the draft that is not in the Tracker yet (it is added when the report is submitted)
    newCompetitor: { name: s(120), instagram: s(200) },

    instagram: { followers: n, postsPerWeek: n, avgLikes: n, avgComments: n, engagementRate: n }, // engagementRate in %
    contentMix: s(1500),
    bestPost: { link: s(600), views: n, likes: n, commonThread: s(1500) },
    hooksCaptions: s(1500),
    hashtagsAudio: { hashtags: s(1500), trendingAudio: yesNo },
    highlights: { pricing: s(), reviews: s(), faqs: s(), bookings: s() },
    collaborations: s(1500),
    otherPlatforms: { youtube: s(), facebook: s(), whatsappBusiness: s() },
    paidAds: { format: s(120), offerHook: s(), cta: s(120), runningSince: s(10), daysLive: n, leadsGoTo: s(120) },
    onlinePresence: { googleRating: { type: Number, default: null, min: 0, max: 5 }, reviewCount: n, replies: yesNo, website: s(200), seoRank: s(120), socialProof: s() },
    feedback: { weakness: s(1500), complaints: s(1500), praise: s(1500), sentiment: { type: String, enum: ['', 'positive', 'mixed', 'negative'], default: '' } },
    teamOps: { teamSize: n, academy: yesNo, academyFee: s(120), eventsPerDay: n, branches: s() },
    takeaways: { gap: s(1500), ideaToAdapt: s(1500), pricingMove: s(1500) },
  },
  { timestamps: true },
);
competitorWatchSchema.index({ reportId: 1 }, { unique: true });
competitorWatchSchema.index({ competitor: 1, date: -1 });
competitorWatchSchema.index({ status: 1, date: -1 });

const CompetitorWatch = mongoose.model('CompetitorWatch', competitorWatchSchema);
export default CompetitorWatch;
