import mongoose from 'mongoose';
import geoSnapshotSchema from './geoSnapshotSchema.js';

const generateBookingNumberCandidate = () => {
  const now = new Date();
  const datePrefix = [
    String(now.getFullYear()).slice(-2),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('');
  const randomSuffix = String(Math.floor(Math.random() * 9000) + 1000);
  return `${datePrefix}${randomSuffix}`;
};

const assignedStaffSchema = mongoose.Schema(
  {
    employeeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Employee',
      required: true,
    },
    artistName: {
      type: String,
      required: true,
    },
    role: {
      type: String,
      default: '',
    },
    specialization: {
      type: String,
      default: '',
    },
    works: {
      type: [String],
      default: [],
    },
    phone: {
      type: String,
      default: '',
      trim: true,
      // Phone numbers get typed with spaces and dashes ("70341 09552"), which
      // breaks equality checks and lead↔booking matching. Normalise on write.
      set: (v) => String(v ?? '').replace(/\s+/g, '').trim(),
    },
    type: {
      type: String,
      default: '',
    },
    roleType: {
      type: String,
      enum: ['lead', 'assistant', 'driver'],
      default: 'assistant',
    },
  },
  { _id: false }
);

const addonSchema = mongoose.Schema(
  {
    addonServiceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'AddonService',
    },
    service: {
      type: String,
      required: true,
    },
    amount: {
      type: Number,
      required: true,
      min: 0,
    },
    persons: {
      type: Number,
      required: true,
      min: 1,
    },
    description: {
      type: String,
      default: '',
    },
  },
  { _id: false }
);

const bookingItemSchema = mongoose.Schema(
  {
    packageId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Package',
    },
    service: {
      type: String,
      required: true,
    },
    eventSlot: {
      type: String,
      default: '',
    },
    selectedDates: {
      type: [String],
      default: [],
    },
    totalPrice: {
      type: Number,
      default: 0,
      min: 0,
    },
    advanceAmount: {
      type: Number,
      default: 0,
      min: 0,
    },
    assignedStaff: {
      type: [assignedStaffSchema],
      default: [],
    },
    // Per-item details — allow each package/date to have its own
    // outfit, venue, and time independently of the other items.
    outfitDetails: {
      type: String,
      default: '',
    },
    mapUrl: {
      type: String,
      default: '',
    },
    // "HH:MM" 24-h strings, e.g. "09:30". Empty = inherit booking-level time.
    startTime: {
      type: String,
      default: '',
    },
    endTime: {
      type: String,
      default: '',
    },
    // The person making the booking marked this package's time "not fixed yet" (Add Booking): no time — it does NOT take the
    // booking's times, and the artist allocation treats it as time not set (CRM decides once the time is known).
    timeNotFixed: {
      type: Boolean,
      default: false,
    },
    // Per-item travel — each package/date can have its own commute independently
    // of the other items. Empty/0 = inherit the booking-level travel fields.
    travelMode: {
      type: String,
      default: '',
    },
    travelTime: {
      type: String,
      default: '',
    },
    travelDistanceKm: {
      type: Number,
      default: 0,
      min: 0,
    },
    // Per-item work details. Empty = inherit the booking-level field.
    requiredRoomDetail: {
      type: String,
      default: '',
    },
    staffInstructions: {
      type: String,
      default: '',
    },
    internalRemarks: {
      type: String,
      default: '',
    },
    status: {
      type: String,
      default: '',
    },
    // Per-item district/region (multi-district bookings): each package/date can
    // sit in its own district, which drives that package's district-based price.
    // Empty = inherit the booking-level district.
    districtId: {
      type: String,
      default: '',
    },
    regionId: {
      type: String,
      default: '',
    },
    // Per-package add-ons (multi-package bookings). Booking-level `addons`
    // stays for single bookings.
    addons: {
      type: [addonSchema],
      default: [],
    },
  },
  { _id: false }
);

const bookingSchema = mongoose.Schema(
  {
    bookingNumber: {
      type: String,
      unique: true,
      sparse: true,
      index: true,
    },
    packageId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Package',
    },
    // Set when this booking was created by converting a lead, so the conversion
    // is a deterministic link (not only a phone-number match).
    leadId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Lead',
      default: null,
    },
    // The salesperson credited with this sale. Reports fall back to the
    // converted lead's owner (leadId → Lead.assignedTo) when this is unset.
    salesPersonId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    regionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Region',
    },
    districtId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'District',
    },
    driverId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Employee',
    },
    vehicleId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vehicle',
      default: null,
    },
    preTripPhotos: {
      type: [String],
      default: [],
    },
    tripStatus: {
      type: String,
      // 'accident' is set by fleetController.reportAccident; without it in the
      // enum, every later save of that booking failed validation.
      enum: ['unassigned', 'assigned', 'inspection_pending', 'in_progress', 'completed', 'accident'],
      default: 'unassigned',
    },
    // Vehicle odometer readings entered by the driver: at trip start (with the
    // pre-trip inspection) and at trip completion. Distance = endKm − startKm.
    startKm: { type: Number, default: null, min: 0 },
    endKm: { type: Number, default: null, min: 0 },
    tripStartedAt: { type: Date, default: null },
    tripCompletedAt: { type: Date, default: null },
    // 4-digit verification OTP shared with the artist/assistant, entered by the
    // driver during pre-trip inspection to verify the artist is onboard.
    artistTripOtp: { type: String, default: null },
    artistOtpVerifiedAt: { type: Date, default: null },
    customerName: {
      type: String,
      required: true,
    },
    email: {
      type: String,
    },
    legacyBooking: {
      type: Boolean,
      default: false,
    },
    phone: {
      type: String,
    },
    address: {
      type: String,
      default: '',
    },
    pincode: {
      type: String,
      default: '',
    },
    // Where the venue is — worked out by the server from the pincode / address / map link on save (services/geographySnapshot.js).
    // Read-only geography: it never changes districtId (the pricing district) or the territory scoping.
    venueGeo: { type: geoSnapshotSchema, default: undefined },
    service: {
      type: String,
      required: true,
    },
    region: {
      type: String,
    },
    district: {
      type: String,
    },
    // Optional community/culture of the client's event (Hindu / Muslim /
    // Christian / …). Captured on the Manage Booking screen; powers the
    // Marketing "Culture" segmentation. Free of any hierarchy — a simple tag.
    culture: {
      type: String,
      default: '',
    },
    driverName: {
      type: String,
      default: '',
    },
    status: {
      type: String,
      default: 'pending',
    },
    mapUrl: {
      type: String,
      default: '',
    },
    // Per-date map/venue overrides for a MULTI-DATE booking (no separate
    // bookingItems). Keyed by 'YYYY-MM-DD' → map URL, so each date can have its
    // own venue without bleeding into the booking's other dates. Falls back to
    // the booking-level `mapUrl` for any date not present here.
    dateMaps: {
      type: Map,
      of: String,
      default: {},
    },
    travelMode: {
      type: String,
      default: '',
    },
    travelTime: {
      type: String,
      default: '',
    },
    travelDistanceKm: {
      type: Number,
      default: 0,
      min: 0,
    },
    eventSlot: {
      type: String,
      default: '',
    },
    requiredRoomDetail: {
      type: String,
      default: '',
    },
    secondaryContact: {
      type: String,
      default: '',
    },
    outfitDetails: {
      type: String,
      default: '',
    },
    // Bride / client reference looks uploaded by CRM. Artists see these on
    // their job screen so they know the look to recreate.
    referenceImages: {
      type: [String],
      default: [],
    },
    // Multiple outfits/looks for one booking. A look can be at a different
    // venue — when sameLocation is false its own address/mapUrl are used.
    looks: {
      type: [
        {
          label: { type: String, default: '' },
          outfitDetails: { type: String, default: '' },
          sameLocation: { type: Boolean, default: true },
          address: { type: String, default: '' },
          mapUrl: { type: String, default: '' },
          eventSlot: { type: String, default: '' },
          time: { type: String, default: '' },
          notes: { type: String, default: '' },
        },
      ],
      default: [],
    },
    captureStaffDetails: {
      type: String,
      default: '',
    },
    temporaryStaffDetails: {
      type: String,
      default: '',
    },
    // Set when the names typed in temporaryStaffDetails were reviewed and turned into registered associates (Associate Works → "Convert old
    // temporary staff"). `text` is what the box said then, so a later edit brings the booking back for review. Nothing else reads this.
    tempStaffConverted: {
      type: new mongoose.Schema(
        {
          at: { type: Date },
          by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
          text: { type: String, default: '' },
        },
        { _id: false }
      ),
      default: undefined,
    },
    staffInstructions: {
      type: String,
      default: '',
    },
    internalRemarks: {
      type: String,
      default: '',
    },
    contentCreationRequired: {
      type: Boolean,
      default: false,
    },
    // An influencer collaboration (shown in its own colour on the calendar).
    influencerWork: {
      type: Boolean,
      default: false,
    },
    // client = a sale; influencer / marketing_shoot / complimentary bring no income (utils/workType.js):
    // charged nothing, left out of sales, their costs count as marketing cost (2026-12-17).
    workType: {
      type: String,
      enum: ['client', 'influencer', 'marketing_shoot', 'complimentary'],
      default: 'client',
    },
    // a no-income work: what it would have cost a client (its packages + add-ons), never charged
    valueGiven: { type: Number, default: 0, min: 0 },
    // an influencer collaboration: the influencer's Instagram handle (lower case, no @) — tied to their Talent-list
    // entry (talentId) when one has it (services/influencerLink.js)
    influencerHandle: { type: String, default: '', trim: true, maxlength: 30 },
    // a marketing shoot booked as a work: its Shoot Plan in Marketing's Shoot Planner (MarketingShoot.bookingId points back) —
    // the work holds the day, time, place and artists, the plan the content (services/shootWork.js)
    shootId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingShoot', default: null },
    bookingDate: {
      type: Date,
      required: true,
    },
    selectedDates: {
      type: [String],
      default: [],
    },
    serviceStart: {
      type: Date,
      required: true,
    },
    serviceEnd: {
      type: Date,
      required: true,
    },
    totalPrice: {
      type: Number,
      required: true,
    },
    // the Talent-list person this booking is for (a celebrity booking makeup) or came through — their portfolio + Results (2026-12-17)
    talentId: { type: mongoose.Schema.Types.ObjectId, ref: 'MarketingCelebrity', default: null },
    advanceAmount: {
      type: Number,
      default: 0,
    },
    discountAmount: {
      type: Number,
      default: 0,
      min: 0,
    },
    discountType: {
      type: String,
      enum: ['inr', 'percent'],
      default: 'inr',
    },
    discountValue: {
      type: Number,
      default: 0,
      min: 0,
    },
    discountReason: {
      type: String,
      default: '',
      trim: true,
    },
    // Sum of all verified artist collection amounts for this booking.
    // Updated automatically by collectionController whenever a collection
    // is verified, rejected, or deleted — never set directly by sales.
    collectedAmount: {
      type: Number,
      default: 0,
      min: 0,
    },
    assignedStaff: {
      type: [assignedStaffSchema],
      default: [],
    },
    addons: {
      type: [addonSchema],
      default: [],
    },
    bookingItems: {
      type: [bookingItemSchema],
      default: [],
    },
    completionInvoiceSentAt: {
      type: Date,
      default: null,
    },
    pocId: {
      type: String,
      default: '',
    },
    pocName: {
      type: String,
      default: '',
    },
    pocPhone: {
      type: String,
      default: '',
    },
    // The User who created this booking (set server-side from req.user._id).
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    // Denormalized creator name so the UI can display it without a join.
    createdByName: {
      type: String,
      default: '',
    },
    // ── CRM: where a request came from, who decided it, who owns it (utils/crmBookingAudit.js) ──
    // Never filled in for the past — a booking from before this has none of it, and the CRM figures say "—".
    // '' = from before this was recorded; 'public' = a request from the public booking form; 'staff' = made in the app.
    // 'client_form' = made from the client's booking confirmation form (pending until Sales confirm it).
    origin: { type: String, enum: ['', 'public', 'staff', 'client_form'], default: '' },
    // Booking intelligence (services/bookingIntel.js): every change of the booking's dates (the old days, the new days, when, who) —
    // updateBooking overwrites the dates, so without this a moved date leaves no trace; and when it was cancelled, and why.
    dateChanges: {
      type: [
        new mongoose.Schema(
          {
            fromDays: { type: [String], default: [] },
            toDays: { type: [String], default: [] },
            at: { type: Date, default: Date.now },
            by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
            byName: { type: String, default: '' },
          },
          { _id: false }
        ),
      ],
      default: undefined,
    },
    // Which of the two companies the work is for: Nizan or Team N ('' = Team N). Set by the CRM in the CRM report's bookings register.
    company: { type: String, enum: ['', 'nizan', 'team_n'], default: '' },
    // The bride record's own fields (services/brideRecord.js; written there only). parts: who does makeup / hair / draping when the CRM
    // overrides the allocation's guess — NO default: absent = the guess, [] = nobody (utils/brideTeam.js).
    brideRecord: {
      instagramId: { type: String, default: undefined },
      outfitLink: { type: String, default: undefined },
      ornamentsLink: { type: String, default: undefined },
      parts: {
        makeup: { type: [mongoose.Schema.Types.ObjectId], default: undefined },
        hair: { type: [mongoose.Schema.Types.ObjectId], default: undefined },
        draping: { type: [mongoose.Schema.Types.ObjectId], default: undefined },
      },
      updatedAt: { type: Date, default: undefined },
      updatedByName: { type: String, default: undefined },
    },
    cancelledAt: { type: Date, default: null },
    cancelReason: { type: String, enum: ['', 'price', 'date_changed', 'competitor', 'family', 'other'], default: '' },
    statusHistory: {
      type: [
        new mongoose.Schema(
          {
            status: { type: String, default: '' },
            from: { type: String, default: '' },
            at: { type: Date, default: Date.now },
            by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
            byName: { type: String, default: '' },
            workDate: { type: String }, // the work's first day before the change (a postponed work's original date; since 2027-01-01)
          },
          { _id: false }
        ),
      ],
      default: [],
    },
    // The FIRST decision on a request (it left `pending`): what it became, when, by whom, and who owned it then (the credit).
    requestDecision: { type: String, default: '' },
    requestDecidedAt: { type: Date, default: null },
    requestDecidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    requestDecidedByName: { type: String, default: '' },
    decidedOwnerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    // The CRM team member who owns this booking — set by the CRM Head (POST /api/crm/assign), never by the booking form.
    crmOwnerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    crmOwnerName: { type: String, default: '' },
    crmAssignedAt: { type: Date, default: null },
    crmAssignedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    // When the owner and the head were told this request is overdue (once — utils/crmSweep.js).
    crmOverdueNotifiedAt: { type: Date, default: null },
    // ── Advance received at booking, verified by Accounts ──────────────────
    // '' = booked before advance verification existed (not tracked);
    // pending → verified posts a receipt for the advance into the chosen bank /
    // cash account (services/posting.js, BookingAdvance builder).
    advanceStatus: {
      type: String,
      enum: ['', 'pending', 'verified', 'rejected'],
      default: '',
    },
    advanceMode: { type: String, default: '', trim: true },
    // The payment screenshot the client uploaded on her booking confirmation form. An advance she
    // reported herself always waits for Accounts to verify it (never auto-verified).
    advanceScreenshotUrl: { type: String, default: '' },
    advanceScreenshotPublicId: { type: String, default: '' },
    bookingFormId: { type: mongoose.Schema.Types.ObjectId, ref: 'BookingForm', default: null },
    advancePaymentRef: { type: String, default: '', trim: true },
    advanceMoneyAccount: { type: mongoose.Schema.Types.ObjectId, ref: 'BankAccount', default: null },
    advanceLedgerAccount: { type: mongoose.Schema.Types.ObjectId, ref: 'ChartOfAccount', default: null },
    advanceVerifiedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    advanceVerifiedAt: { type: Date, default: null },
    // Every edit made through "Edit advance" (PUT /api/booking-advances/:id/amount):
    // old → new amount, why, by whom. Newest last. Not written by the booking form.
    advanceHistory: {
      type: [
        new mongoose.Schema(
          {
            from: { type: Number, default: 0 },
            to: { type: Number, default: 0 },
            reason: { type: String, default: '', trim: true },
            // Per-package change on a multi-package booking.
            items: {
              type: [
                new mongoose.Schema(
                  { index: Number, service: String, from: Number, to: Number },
                  { _id: false }
                ),
              ],
              default: [],
            },
            previousStatus: { type: String, default: '' },
            changedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
            changedByName: { type: String, default: '' },
            changedAt: { type: Date, default: Date.now },
          },
          { _id: false }
        ),
      ],
      default: [],
    },
    // ── Tax invoice number ────────────────────────────────────────────────
    // Issued once, the moment the booking is fully paid (utils/invoiceNumber.js),
    // e.g. "TN/26-27/0001" — sequential per Indian financial year. Never
    // reassigned or cleared. Absent = not yet fully paid (no default so the
    // sparse unique index skips unpaid bookings).
    invoiceNumber: { type: String, unique: true, sparse: true, trim: true },
    invoiceDate: { type: Date },
  },
  {
    timestamps: true,
  }
);

bookingSchema.pre('validate', async function assignBookingNumber(next) {
  if (this.bookingNumber) {
    next();
    return;
  }

  const BookingModel = mongoose.models.Booking;
  if (!BookingModel) {
    this.bookingNumber = generateBookingNumberCandidate();
    next();
    return;
  }

  for (let attempt = 0; attempt < 10; attempt += 1) {
    const candidate = generateBookingNumberCandidate();
    // Keep the visible booking number digit-only and human-readable.
    const existingBooking = await BookingModel.exists({
      bookingNumber: candidate,
      _id: { $ne: this._id },
    });

    if (!existingBooking) {
      this.bookingNumber = candidate;
      break;
    }
  }

  if (!this.bookingNumber) {
    this.bookingNumber = `${Date.now()}`;
  }

  next();
});

// The CRM queue and figures: requests by status and age, and each owner's open work.
bookingSchema.index({ status: 1, createdAt: -1 });
bookingSchema.index({ crmOwnerId: 1, status: 1 });
// The CRM figures: requests that arrived, and requests decided, in a period.
bookingSchema.index({ origin: 1, createdAt: -1 });
bookingSchema.index({ origin: 1, requestDecidedAt: 1 });
// Marketing outcomes (utils/marketingOutcomes.js): the Lead Report, Campaigns hub and Weekly Report find a lead's booking by Booking.leadId.
bookingSchema.index({ leadId: 1 });
bookingSchema.index({ workType: 1 }); // the no-income works (utils/salesRules.js keeps them out of sales)
bookingSchema.index({ shootId: 1 }, { sparse: true });
// the day an artist / vehicle is out (allocation, fleet availability): these lists are searched by day and by person
bookingSchema.index({ selectedDates: 1 });
bookingSchema.index({ 'bookingItems.selectedDates': 1 });
bookingSchema.index({ serviceStart: 1 });
bookingSchema.index({ 'assignedStaff.employeeId': 1 });

const Booking = mongoose.model('Booking', bookingSchema);

export default Booking;
