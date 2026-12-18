import mongoose from 'mongoose';
import { COST_STATUSES, SHOOT_COST_CATEGORIES } from '../utils/shootCost.js';

// A shoot plan in the Creative Portfolio (the marketing team's document: Shoot Planner → Production Calendar → Shoot Reports → Gallery).
// The plan is typed ONCE — brand, content pillar, date, crew, what it should produce — and every other screen reads it: the calendar
// shows it, the reports compare what was delivered against what was planned, the gallery's assets attach to it. Progress moves when
// members LOG work against the shoot (Log Activity → Shoot + stage), never by typing it twice.

export const SHOOT_STATUSES = ['planned', 'pre_production', 'in_production', 'post_production', 'completed', 'cancelled'];
// the five milestones a shoot passes through (the document's Brief → Pre-production → Production → Post-production → Distribution)
export const MILESTONE_KEYS = ['brief', 'pre_production', 'production', 'post_production', 'distribution'];
export const OUTPUT_KEYS = ['reels', 'stills', 'films', 'carousels', 'storyFrames', 'decks'];

// a crew line names a Marketing team member (memberId), a makeup artist from the staff list (employeeId), or just a name (a freelancer)
const crewSchema = new mongoose.Schema(
  {
    memberId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingTeamMember', default: null },
    employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', default: null },
    name: { type: String, default: '', trim: true, maxlength: 100 },
    role: { type: String, default: '', trim: true, maxlength: 80 },
    // an artist on the marketing-shoot WORK this shoot is linked to: kept in step with the work's artists (services/shootWork.js)
    fromWork: { type: Boolean, default: undefined },
  },
  { _id: false },
);

// one frame of the storyboard, in shooting order
const frameSchema = new mongoose.Schema(
  {
    shotNo: { type: String, default: '', trim: true, maxlength: 12 }, // "1", "2A" — the position when left blank
    description: { type: String, required: true, trim: true, maxlength: 500 },
    shotType: { type: String, default: '', trim: true, maxlength: 60 }, // Wide, Close-up, Detail, Drone…
    durationSec: { type: Number, default: 0, min: 0, max: 3600 },
    referenceUrl: { type: String, default: '', trim: true },
    imageUrl: { type: String, default: '', trim: true }, // the frame's picture (a sketch, a still, a moodboard picture)
    notes: { type: String, default: '', trim: true, maxlength: 500 },
    key: { type: String, default: '' }, // the frame's own id — a tick and an edit find it by this (utils/shootBoard.js)
    shotAt: { type: Date, default: null }, // ticked as filmed on the shoot day
    shotByName: { type: String, default: '' },
  },
  { _id: false },
);

// a picture, a video or a link on the moodboard or the camera movement plan
const referenceItemSchema = new mongoose.Schema(
  {
    label: { type: String, default: '', trim: true, maxlength: 120 },
    url: { type: String, required: true, trim: true },
    kind: { type: String, enum: ['image', 'video', 'link'], default: 'link' },
    addedByName: { type: String, default: '' },
    addedAt: { type: Date, default: null },
  },
  { _id: false },
);

// a PDF on the moodboard, the storyboard or the camera movement plan (a brief, a lookbook, a drawn storyboard, a shot list, the camera
// moves) — read in the app through the server
const documentSchema = new mongoose.Schema(
  {
    key: { type: String, required: true },
    part: { type: String, enum: ['moodboard', 'storyboard', 'camera'], required: true }, // camera = the camera movement plan
    name: { type: String, default: '', trim: true, maxlength: 160 }, // the file's name
    label: { type: String, default: '', trim: true, maxlength: 120 },
    fileUrl: { type: String, default: '' }, // where it is kept (never sent to the app — services/shootFiles.js)
    fileId: { type: String, default: '' },
    sizeBytes: { type: Number, default: 0 },
    pages: { type: Number, default: null },
    addedByName: { type: String, default: '' },
    addedAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

// a vendor hired for the shoot (Portfolio Management → Vendors): what they do on it and the amount agreed (₹, optional)
const shootVendorSchema = new mongoose.Schema(
  {
    vendorId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingVendor', required: true },
    service: { type: String, default: '', trim: true, maxlength: 120 }, // "Bridal stills", "Temple jewellery set"…
    amount: { type: Number, default: null, min: 0 },
  },
  { _id: false },
);

// the shoot's other costs (studio, travel, food, a celebrity's fee…) — with the vendors' amounts, the cost the Finance Head approves
const costLineSchema = new mongoose.Schema(
  {
    category: { type: String, enum: SHOOT_COST_CATEGORIES, default: 'other' },
    label: { type: String, default: '', trim: true, maxlength: 120 },
    amount: { type: Number, required: true, min: 0 },
    talentKey: { type: String, default: undefined }, // a talent line's fee (services/talent.js keeps it equal to the line)
  },
  { _id: false },
);

// what happened to the cost, newest last: sent, a change sent (with why), approved (the amount), sent back (with what to change)
const costEventSchema = new mongoose.Schema(
  {
    at: { type: Date, default: Date.now },
    byName: { type: String, default: '' },
    action: { type: String, enum: ['sent', 'changed', 'approved', 'returned', 'withdrawn'], required: true },
    amount: { type: Number, default: 0 },
    note: { type: String, default: '', maxlength: 300 },
  },
  { _id: false },
);

const milestoneSchema = new mongoose.Schema(
  {
    key: { type: String, enum: MILESTONE_KEYS, required: true },
    date: { type: String, default: null, match: /^\d{4}-\d{2}-\d{2}$/ }, // the day it is planned for
    doneAt: { type: Date, default: null }, // set when the work is logged (or marked done by hand)
  },
  { _id: false },
);

const plannedSchema = new mongoose.Schema(Object.fromEntries(OUTPUT_KEYS.map((k) => [k, { type: Number, default: 0, min: 0, max: 10000 }])), { _id: false });

const marketingShootSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 200 },
    brand: { type: String, enum: ['main', 'kerala'], default: 'main' },
    pillar: { type: String, default: '', trim: true, maxlength: 120 }, // content pillar: "Bridal · Transformation · Trust"
    category: { type: String, default: '', trim: true, maxlength: 80 }, // "Bridal Makeup", "Brand Content"…
    shootType: { type: String, default: 'Full Shoot', trim: true, maxlength: 60 },
    status: { type: String, enum: SHOOT_STATUSES, default: 'planned' },
    shootDate: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ }, // IST day
    startTime: { type: String, default: '', match: /^(\d{2}:\d{2})?$/ },
    endTime: { type: String, default: '', match: /^(\d{2}:\d{2})?$/ },
    location: { type: String, default: '', trim: true, maxlength: 160 },
    crew: { type: [crewSchema], default: [] },
    brief: { objective: { type: String, default: '', maxlength: 1000 }, audience: { type: String, default: '', maxlength: 300 }, notes: { type: String, default: '', maxlength: 2000 } },
    planned: { type: plannedSchema, default: () => ({}) },
    milestones: { type: [milestoneSchema], default: [] },
    coverUrl: { type: String, default: '', trim: true },
    // the moodboard: pictures (uploaded or linked), videos and links — kind decided from the link (utils/shootBoard.js)
    references: { type: [referenceItemSchema], default: [] },
    // Camera Movement: reference pictures and video links of the moves (pan, dolly, gimbal…), the same kind of items (its PDFs: documents)
    cameraRefs: { type: [referenceItemSchema], default: [] },
    // Crew & Logistics: when the crew must be there, where (a map link), what to bring or arrange (ticked off), notes
    logistics: {
      callTime: { type: String, default: '', match: /^(\d{2}:\d{2})?$/ },
      mapUrl: { type: String, default: '', trim: true },
      notes: { type: String, default: '', maxlength: 1000 },
      checklist: { type: [{ text: { type: String, required: true, trim: true, maxlength: 160 }, done: { type: Boolean, default: false }, byName: { type: String, default: '' }, at: { type: Date, default: null }, _id: false }], default: [] },
    },
    storyboard: { type: [frameSchema], default: [] },
    documents: { type: [documentSchema], default: [] }, // PDFs on the moodboard / storyboard
    // the celebrities in the shoot (Portfolio Management → Celebrities) — a celebrity shoot; its gallery items are their portfolio
    celebrityIds: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'MarketingCelebrity' }], default: [] },
    // WHO IS IN FRONT OF THE CAMERA (2026-12-17, utils/talent.js): brides (from the booking), models, celebrities, influencers, others —
    // each line its person, role on the day, fee (a cost line) and release. celebrityIds is kept equal to the talent-list people here.
    talent: {
      type: [
        {
          key: { type: String, required: true },
          kind: { type: String, enum: ['bride', 'model', 'celebrity', 'influencer', 'other'], required: true },
          talentId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingCelebrity', default: null },
          bookingId: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', default: null },
          name: { type: String, default: '', trim: true, maxlength: 120 },
          role: { type: String, default: '', trim: true, maxlength: 80 },
          fee: { type: Number, default: null, min: 0 },
          releaseId: { type: mongoose.Schema.Types.ObjectId, ref: 'TalentRelease', default: null },
          agreementId: { type: mongoose.Schema.Types.ObjectId, ref: 'TalentAgreement', default: null },
          _id: false,
        },
      ],
      default: [],
    },
    // the bride's private page of her finals (30 days, no Dropbox link given out)
    finalsShare: { token: { type: String, default: undefined }, expiresAt: { type: Date, default: undefined } },
    // the highest talent line key number ever given ("t7" → 7): a removed line's key is never given to someone else (audit TL-4)
    talentSeq: { type: Number, default: 0 },
    vendors: { type: [shootVendorSchema], default: [] },
    // COST & APPROVAL (utils/shootCost.js, controllers/shootCostController.js): the cost = the vendors' amounts + these lines. It goes to
    // the Finance Head; a shoot with a cost goes into production only once it is approved (the approved amount stays the limit).
    costLines: { type: [costLineSchema], default: [] },
    costStatus: { type: String, enum: COST_STATUSES, default: 'none' },
    costRequested: { type: Number, default: 0, min: 0 }, // what is asked (kept equal to the cost while it waits)
    approvedCost: { type: Number, default: 0, min: 0 }, // what the Finance Head approved last (0 = never)
    costRequestedAt: { type: Date, default: null },
    costRequestedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    costRequestedByName: { type: String, default: '' },
    costChangeReason: { type: String, default: '', maxlength: 300 }, // why an approved cost went up
    costDecision: {
      at: { type: Date, default: null },
      byUser: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      byName: { type: String, default: '' },
      note: { type: String, default: '', maxlength: 300 },
      amount: { type: Number, default: 0 },
    },
    costHistory: { type: [costEventSchema], default: [] },
    // the work (a CRM booking) the shoot covers, when it covers one — the booking's Content card reads the shoot through this
    bookingId: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', default: null },
    // the shoot's MAKEUP (2026-12-17 — services/shootMakeup.js): a Marketing shoot needs makeup → the server makes its makeup booking
    // (Booking workType marketing_shoot, ₹0, its packages' price as the value given) and keeps it in step — the shoot's day and place,
    // these packages and times; bookingId above is then that booking. The Artist Head assigns its artists there. Off (or the shoot
    // cancelled) → the booking is cancelled.
    makeup: {
      needed: { type: Boolean, default: false },
      packageIds: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Package' }], default: undefined },
      districtId: { type: mongoose.Schema.Types.ObjectId, ref: 'District', default: null },
      pincode: { type: String, default: '', trim: true, maxlength: 6 },
      startTime: { type: String, default: '', trim: true, maxlength: 5 }, // HH:mm ('' = the shoot's start)
      endTime: { type: String, default: '', trim: true, maxlength: 5 },
    },
    rescheduleCount: { type: Number, default: 0, min: 0 },
    // ── Portfolio automation (2026-12-17) ──
    code: { type: String, default: '' }, // SH-0042 (utils/shootFolder.js shootCode) — given once, names its Dropbox folder
    // its folder in the company Dropbox (services/shootDropbox.js): made when the shoot is planned; raw footage and edits picked up
    dropbox: {
      path: { type: String, default: '' },
      rawRequestUrl: { type: String, default: '' }, // the upload page into "01 Raw" (no Dropbox login needed)
      rawRequestId: { type: String, default: '' },
      sharedFolderId: { type: String, default: '' }, // once shared with an editor
      members: { type: [{ memberId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingTeamMember' }, email: String, addedAt: Date, removedAt: { type: Date, default: null }, _id: false }], default: [] },
      rawSeen: { type: [String], default: [] }, // file paths already counted
      rawFiles: { type: Number, default: 0 },
      rawBytes: { type: Number, default: 0 },
      rawAt: { type: Date, default: null }, // when the first raw file arrived
      editsSeen: { type: [String], default: [] },
      // files put in "02 Edits" whose name matches no edit: someone assigns them with one tap
      unsorted: { type: [{ path: String, name: String, size: Number, at: Date, _id: false }], default: [] },
      preparedAt: { type: Date, default: null },
      checkedAt: { type: Date, default: null },
      problem: { type: String, default: '' }, // the last Dropbox trouble, said plainly
    },
    // what the automation did on its own, newest last ("Moved to In Production — the shoot day") — the shoot header shows it
    autoLog: { type: [{ at: { type: Date, default: Date.now }, text: { type: String, maxlength: 200 }, _id: false }], default: [] },
    // milestones the automation marked done from facts (raw footage arrived, every edit approved, every output posted) — logged work
    // still counts first (services/marketingShootSync.js)
    autoDone: { production: { type: Date, default: null }, post_production: { type: Date, default: null }, distribution: { type: Date, default: null } },
    // reminders already sent for this shoot (services/portfolioAutomation.js): each key once
    reminded: { type: [String], default: [] },
    // its planned outputs are run as edit jobs (services/shootEdits.js) — set for shoots planned from 2026-12-17 on, or when a manager
    // asks for an older shoot ("Make edit jobs"); shoots planned before never get edit jobs on their own (audit CP-1)
    editsManaged: { type: Boolean, default: undefined },
    // a manager set the status by hand: the automation moves it on again only after something new happens (audit CP-7)
    statusByHandAt: { type: Date, default: null },
    statusByHandName: { type: String, default: '' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

marketingShootSchema.index({ shootDate: 1, brand: 1 });
marketingShootSchema.index({ status: 1, shootDate: 1 });
marketingShootSchema.index({ code: 1 }, { sparse: true });
marketingShootSchema.index({ bookingId: 1 });
marketingShootSchema.index({ celebrityIds: 1 });
marketingShootSchema.index({ 'talent.talentId': 1 });
marketingShootSchema.index({ 'finalsShare.token': 1 }, { sparse: true });
marketingShootSchema.index({ 'vendors.vendorId': 1 });
// Finance → Project budgets → Marketing shoots: the costs waiting for the Finance Head
marketingShootSchema.index({ costStatus: 1, costRequestedAt: 1 });
// the Creative Director's dashboard: shoots made, or with a step done, since the range began
marketingShootSchema.index({ createdAt: -1 });
marketingShootSchema.index({ 'milestones.doneAt': 1 });

export default mongoose.model('MarketingShoot', marketingShootSchema);
