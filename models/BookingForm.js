import mongoose from 'mongoose';

// The bride's "Booking confirmation form": one public link per LEAD, sent by
// Sales from "Convert to booking". It shows the quote saved on the lead
// (read-only), she picks the option she is booking, fills her details, types
// the advance she paid and uploads the payment screenshot. Submitting creates
// a PENDING booking (controllers/bookingFormController.js); Sales check and
// confirm it, Accounts verify the advance. Her answers are never edited — the
// saved copy is the proof if the price is disputed later.

const quoteLineSchema = new mongoose.Schema(
  {
    packageId: { type: String, default: '' }, // ServicePackage id ('' = none)
    service: { type: String, default: '' }, // package name as quoted
    event: { type: String, default: '' },
    date: { type: String, default: '' }, // 'YYYY-MM-DD' or '' (to be confirmed)
    amount: { type: Number, default: 0 }, // what she pays for it (after any coupon)
    listAmount: { type: Number, default: null }, // price before the coupon (null = no coupon)
  },
  { _id: false }
);

// A coupon Sales applied in Quotes: % off the package price only.
const quoteCouponSchema = new mongoose.Schema(
  {
    code: { type: String, default: '' },
    percent: { type: Number, default: 0 },
    amount: { type: Number, default: 0 }, // ₹ taken off the packages
  },
  { _id: false }
);

const quoteAddonSchema = new mongoose.Schema(
  {
    addonServiceId: { type: String, default: '' },
    service: { type: String, default: '' },
    amount: { type: Number, default: 0 }, // per person
    persons: { type: Number, default: 1 },
  },
  { _id: false }
);

// One way the client can book: a package (single-day quote, one option per
// package quoted), the whole programme (multi-day quote) or add-ons only.
const quoteOptionSchema = new mongoose.Schema(
  {
    key: { type: String, default: '' },
    label: { type: String, default: '' },
    recommended: { type: Boolean, default: false },
    lines: { type: [quoteLineSchema], default: [] },
    addons: { type: [quoteAddonSchema], default: [] },
    travel: { type: Number, default: 0 },
    discount: { type: Number, default: 0 },
    coupon: { type: quoteCouponSchema, default: null },
    total: { type: Number, default: 0 }, // final amount she pays
    advance: { type: Number, default: 0 }, // advance asked for in the quote
  },
  { _id: false }
);

const quoteSchema = new mongoose.Schema(
  {
    no: { type: String, default: '' },
    multi: { type: Boolean, default: false },
    districtId: { type: String, default: '' },
    district: { type: String, default: '' },
    venue: { type: String, default: '' },
    options: { type: [quoteOptionSchema], default: [] },
    savedAt: { type: Date, default: null },
    savedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    savedByName: { type: String, default: '' },
  },
  { _id: false }
);

const eventSchema = new mongoose.Schema(
  {
    date: { type: String, default: '' }, // 'YYYY-MM-DD'
    readyTime: { type: String, default: '' }, // 'HH:mm'
    place: { type: String, default: '' },
    mapUrl: { type: String, default: '' },
  },
  { _id: false }
);

const summaryLineSchema = new mongoose.Schema(
  {
    label: { type: String, default: '' },
    detail: { type: String, default: '' },
    amount: { type: Number, default: null },
    was: { type: Number, default: null }, // struck-through price before the coupon
  },
  { _id: false }
);

// The package and amounts she was shown and confirmed (read-only on the form),
// copied at the moment she submitted — proof of what she agreed to.
const summarySchema = new mongoose.Schema(
  {
    optionLabel: { type: String, default: '' },
    packages: { type: [summaryLineSchema], default: [] },
    addons: { type: [summaryLineSchema], default: [] },
    discount: { type: Number, default: 0 },
    coupon: { type: quoteCouponSchema, default: null },
    finalAmount: { type: Number, default: 0 },
    advance: { type: Number, default: 0 }, // advance asked for in the quote
    balance: { type: Number, default: 0 }, // final − advance she paid
  },
  { _id: false }
);

const answersSchema = new mongoose.Schema(
  {
    brideName: { type: String, default: '' },
    events: { type: [eventSchema], default: [] },
    optionKey: { type: String, default: '' },
    outfit: { type: String, default: '' },
    extraContact: { type: String, default: '' },
    pincode: { type: String, default: '' },
    email: { type: String, default: '' },
    advancePaid: { type: Number, default: 0 },
    advanceProofUrl: { type: String, default: '' },
    advanceProofPublicId: { type: String, default: '' },
    // She ticked "the package and amounts above are correct".
    packageConfirmed: { type: Boolean, default: false },
    confirmedSummary: { type: summarySchema, default: null },
    // The "advance is not refundable / add-ons" notes she ticked.
    accepted: { type: Boolean, default: false },
    submittedAt: { type: Date, default: null },
    ip: { type: String, default: '' },
    userAgent: { type: String, default: '' },
  },
  { _id: false }
);

const checkItemSchema = new mongoose.Schema(
  {
    key: { type: String, default: '' }, // dates | advance | amount
    label: { type: String, default: '' },
    client: { type: String, default: '' }, // what she gave (display text)
    expected: { type: String, default: '' }, // what the quote / booking says (display text)
    result: { type: String, default: 'ok' }, // ok | mismatch
  },
  { _id: false }
);

const bookingFormSchema = new mongoose.Schema(
  {
    token: { type: String, required: true, unique: true, index: true },
    lead: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead', required: true, unique: true, index: true },
    leadName: { type: String, default: '' },
    phone: { type: String, default: '' },

    quote: { type: quoteSchema, default: null },

    // pending = waiting for the bride; submitted = locked.
    status: { type: String, enum: ['pending', 'submitted'], default: 'pending', index: true },

    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    createdByName: { type: String, default: '' },
    linkCopiedAt: { type: Date, default: null },
    linkCopyCount: { type: Number, default: 0 },

    // Reported by the page's own script, so a WhatsApp link preview is not an open.
    openedAt: { type: Date, default: null },
    lastOpenedAt: { type: Date, default: null },
    openCount: { type: Number, default: 0 },

    answers: { type: answersSchema, default: null },

    check: {
      type: new mongoose.Schema(
        {
          status: { type: String, default: '' }, // match | mismatch
          items: { type: [checkItemSchema], default: [] },
          checkedAt: { type: Date, default: null },
        },
        { _id: false }
      ),
      default: null,
    },

    // The pending booking her submission created (or why it could not be).
    booking: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', default: null, index: true },
    bookingNumber: { type: String, default: '' },
    bookingCreatedAt: { type: Date, default: null },
    bookingError: { type: String, default: '' },
  },
  { timestamps: true }
);

const BookingForm = mongoose.model('BookingForm', bookingFormSchema);
export default BookingForm;
