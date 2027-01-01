import { packageNameRegex } from '../utils/packageName.js';
import mongoose from 'mongoose';
import { normalizeAssignedStaff, staffByUnit, summarizeAssignedStaff } from '../utils/bookingStaff.js';
import { applyBookingTimeChoice, autoAllocateBooking, confirmAllocation, dayFullMessage, fourthWorkCheck, logShadowSuggestion, syncAllocationsForBooking } from '../services/artistAllocation.js';
import { geoInputsChanged, geographyOf } from '../services/geographySnapshot.js';
import { mayAllocate } from '../utils/allocationAccess.js';

/// The allocation never stops a booking save: a failure is logged and the save goes on (like safePost for the ledger).
// Booking intelligence (services/bookingIntel.js): the date-change log, the cancel time and the freed slots — never blocks a save.
const safeIntel = async (fn) => {
  try {
    return await fn();
  } catch (err) {
    console.error('booking intelligence failed (booking saved without it):', err?.message ?? err);
    return null;
  }
};
const safeAllocation = async (fn) => {
  try {
    return await fn();
  } catch (e) {
    console.error('[allocation] after booking save:', e?.message ?? e);
    return null;
  }
};
import Booking from '../models/Booking.js';
import { postDoc, unpostDoc, safePost } from '../services/posting.js';
import { syncBookingAdvance, unpostBookingAdvance } from './bookingAdvanceController.js';
import Customer from '../models/Customer.js';
import ServicePackage from '../models/Package.js';
import Lead from '../models/Lead.js';
import { regionScopedMatch, isFullGeoAccess } from '../utils/geoScope.js';
import { makeCountsTowardSales, invalidateSalesRules } from '../utils/salesRules.js';
import { moneyForWorkType, zeroItemCharges, isNonPayingWork, workTypeOf } from '../utils/workType.js';
import { influencerFields } from '../services/influencerLink.js';
import { afterWorkDeleted, afterWorkSaved, checkShootChoice } from '../services/shootWork.js';
import { isShootWorkType, MARKETING_SHOOT_FROM_PLANNER, shootOwnedEditMessage } from '../utils/shootWork.js';
import { DELETE_MANAGERS_ONLY, mayDeleteBooking, shootMakeupDeleteMessage } from '../utils/bookingDelete.js';
import { SALES_TARGET_ROLES } from '../utils/salesAchievement.js';
import { slotAvailability, blockedDatesAmong, blockedDatesMessage } from './slotController.js';
import { dayKey } from '../utils/slots.js';
import { ensureReviewForBooking, reviewFormUrl } from './reviewController.js';
import { clientMediaUrlFor } from './clientMediaController.js';
import { ensureInvoiceNumber } from '../utils/invoiceNumber.js';
import { istStart, istEnd, istMonthBounds, rangeCondition } from '../utils/istDate.js';
import { secondLookCondition } from '../utils/secondLook.js';
import { applyDriverDay, isConfirmed as isDriverDayConfirmed, prepareDriverDay } from '../services/driverDay.js';
import {
  sendAdvanceInvoiceEmail,
  sendCompletionInvoiceEmail,
} from '../utils/bookingInvoiceEmail.js';
import {
  notify,
  getUserIdsByRoles,
  getUserIdsByEmployeeIds,
  getSalesLeadIds,
  NOTIFICATION_TYPES,
} from '../utils/notify.js';
import { creationAudit, recordStatusChange } from '../utils/crmBookingAudit.js';
import { workDaysOf } from '../utils/crmRegisters.js';
import { recordBookingChange, releaseAllocationsOf } from '../services/bookingIntel.js';
import { bumpCapacity } from '../services/capacity.js';

const EXTRA_DATE_AMOUNT = 3000;

export const generate4DigitOtp = () => String(Math.floor(1000 + Math.random() * 9000));

const normalizeObjectId = (value) => {
  if (value == null || value == '') return null;
  return value;
};

const isPlaceholderEmail = (value = '') =>
  String(value).trim().toLowerCase().endsWith('@placeholder.local');

const parseLegacyBookingFlag = (value) =>
  value === true || String(value ?? '').trim().toLowerCase() === 'true';

const generatePlaceholderEmail = ({ customerName = '', phone = '' }) => {
  const normalizedName = String(customerName ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '');
  const normalizedPhone = String(phone ?? '').replace(/\D+/g, '').slice(-10);
  const fallbackKey = normalizedPhone || `${Date.now()}`;
  const localPart = normalizedName
    ? `${normalizedName}.${fallbackKey}`
    : `legacy.${fallbackKey}`;

  return `${localPart}@placeholder.local`;
};

const normalizeAddons = (addons = []) => {
  if (!Array.isArray(addons)) return [];

  return addons
    .filter((item) => item && item.service)
    .map((item) => ({
      addonServiceId: normalizeObjectId(item.addonServiceId),
      service: item.service ?? '',
      amount: Number(item.amount) || 0,
      persons: Math.max(1, Number(item.persons) || 1),
      description: String(item.description ?? '').trim(),
    }));
};

const computeAddonsTotal = (addons = []) =>
  (Array.isArray(addons) ? addons : []).reduce(
    (sum, addon) =>
      sum + ((Number(addon?.amount) || 0) * Math.max(1, Number(addon?.persons) || 1)),
    0
  );

const formatDateKey = (date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

const parseDateOnlyValue = (value) => {
  if (!value) return null;

  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return new Date(value.getFullYear(), value.getMonth(), value.getDate());
  }

  const stringValue = String(value).trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(stringValue);
  if (match) {
    return new Date(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3])
    );
  }

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
};

const normalizeSelectedDates = (selectedDates = [], fallbackDate = null) => {
  const source = Array.isArray(selectedDates) ? selectedDates : [];
  const normalized = source
    .map(parseDateOnlyValue)
    .filter((date) => date != null)
    .sort((a, b) => a.getTime() - b.getTime());

  const uniqueDates = [];
  const seen = new Set();
  for (const date of normalized) {
    const key = formatDateKey(date);
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueDates.push(key);
  }

  if (uniqueDates.length > 0) return uniqueDates;

  const parsedFallback = parseDateOnlyValue(fallbackDate);
  if (parsedFallback) {
    return [
      `${parsedFallback.getFullYear()}-${String(parsedFallback.getMonth() + 1).padStart(2, '0')}-${String(parsedFallback.getDate()).padStart(2, '0')}`,
    ];
  }

  return [];
};

const mergeDateAndTime = (dateOnly, timeSource, fallbackHour, fallbackMinute) => {
  const sourceDate = timeSource ? new Date(timeSource) : null;
  let hour = fallbackHour;
  let minute = fallbackMinute;

  if (sourceDate && !Number.isNaN(sourceDate.getTime())) {
    // Convert sourceDate to Asia/Kolkata (+5:30) timezone before extracting hours and minutes
    const adjusted = new Date(sourceDate.getTime() + 5.5 * 60 * 60 * 1000);
    hour = adjusted.getUTCHours();
    minute = adjusted.getUTCMinutes();
  }

  // Construct in Asia/Kolkata timezone and convert back to UTC
  const mergedUtc = Date.UTC(
    dateOnly.getFullYear(),
    dateOnly.getMonth(),
    dateOnly.getDate(),
    hour,
    minute,
    0,
    0
  ) - 5.5 * 60 * 60 * 1000;

  return new Date(mergedUtc);
};

const resolveSchedule = ({
  selectedDates,
  bookingDate,
  serviceStart,
  serviceEnd,
  currentBooking,
}) => {
  const resolvedSelectedDates = normalizeSelectedDates(
    selectedDates,
    bookingDate ?? currentBooking?.bookingDate ?? serviceStart
  );

  const baseDates =
    resolvedSelectedDates.length > 0
      ? resolvedSelectedDates
      : normalizeSelectedDates(currentBooking?.selectedDates, currentBooking?.bookingDate);

  const firstDate =
    parseDateOnlyValue(baseDates[0]) ??
    new Date(currentBooking?.bookingDate ?? bookingDate ?? Date.now());
  const lastDate = parseDateOnlyValue(baseDates[baseDates.length - 1]) ?? firstDate;

  return {
    selectedDates: baseDates,
    bookingDateValue: firstDate,
    serviceStartValue: mergeDateAndTime(
      firstDate,
      serviceStart ?? currentBooking?.serviceStart,
      9,
      0
    ),
    serviceEndValue: mergeDateAndTime(
      lastDate,
      serviceEnd ?? currentBooking?.serviceEnd,
      10,
      0
    ),
  };
};

const summarizeServices = (bookingItems = [], fallbackService = '') => {
  if (!Array.isArray(bookingItems) || bookingItems.length === 0) {
    return String(fallbackService ?? '').trim();
  }

  const services = [
    ...new Set(
      bookingItems
        .map((item) => String(item.service ?? '').trim())
        .filter(Boolean)
    ),
  ];

  return services.join(' + ');
};

const summarizeEventSlots = (bookingItems = [], fallbackSlot = '') => {
  if (!Array.isArray(bookingItems) || bookingItems.length === 0) {
    return String(fallbackSlot ?? '').trim();
  }

  const slots = [
    ...new Set(
      bookingItems
        .map((item) => String(item.eventSlot ?? '').trim())
        .filter(Boolean)
    ),
  ];

  return slots.join(' | ');
};

const mergeBookingItemDates = (bookingItems = [], fallbackDates = []) => {
  const itemDates = bookingItems.flatMap((item) => item.selectedDates ?? []);
  const sourceDates = itemDates.length > 0 ? itemDates : fallbackDates;
  return normalizeSelectedDates(sourceDates);
};

const computeExtraDateCharge = ({
  selectedDates = [],
  packageCount = 1,
}) =>
  Math.max(0, (selectedDates?.length ?? 0) - 1) *
  EXTRA_DATE_AMOUNT *
  Math.max(1, Number(packageCount) || 1);

const computeBasePackagePrice = async ({
  packageId,
  regionId,
  districtId,
  fallbackTotalPrice,
}) => {
  const normalizedFallback = Number(fallbackTotalPrice) || 0;
  if (!packageId) return normalizedFallback;

  const packageDoc = await ServicePackage.findById(packageId).lean();
  if (!packageDoc) return normalizedFallback;

  if (districtId) {
    const matchingDistrictPrice = (packageDoc.districtPrices ?? []).find(
      (item) => String(item.district) == String(districtId)
    );
    if (matchingDistrictPrice) {
      return Number(matchingDistrictPrice.price) || 0;
    }
  }

  if (regionId) {
    const matchingRegionPrice = (packageDoc.regionPrices ?? []).find(
      (item) => String(item.region) == String(regionId)
    );
    if (matchingRegionPrice) {
      return Number(matchingRegionPrice.price) || 0;
    }
  }

  return Number(packageDoc.price) || 0;
};

// On an EDIT an advance the user typed is kept even when it is 0 (the client
// paid nothing up front). On create, 0 / blank still means "use the package
// default". Blank / missing values always fall back.
const isEnteredAmount = (v) =>
  v !== null && v !== undefined && String(v).trim() !== '' &&
  Number.isFinite(Number(v)) && Number(v) >= 0;

const computeBaseAdvanceAmount = async ({
  packageId,
  fallbackAdvanceAmount,
  honourZero = false,
}) => {
  if (honourZero && isEnteredAmount(fallbackAdvanceAmount)) return Number(fallbackAdvanceAmount);
  const normalizedFallback = Number(fallbackAdvanceAmount) || 0;
  // Option A: the entered advance is authoritative — it's what the client
  // actually paid (e.g. ₹5000). The package's configured advance is only the
  // DEFAULT, used when no advance was entered.
  if (normalizedFallback > 0) return normalizedFallback;
  if (!packageId) return 0;

  const packageDoc = await ServicePackage.findById(packageId).lean();
  return Number(packageDoc?.advanceAmount) || 0;
};

const computeTotalPrice = async ({
  packageId,
  regionId,
  districtId,
  fallbackTotalPrice,
  selectedDates,
  addonsTotal = 0,
}) => {
  const normalizedFallback = Number(fallbackTotalPrice) || 0;
  if (!packageId) {
    const basePrice = normalizedFallback - addonsTotal;
    return basePrice < 0 ? 0 : basePrice;
  }

  const packageDoc = await ServicePackage.findById(packageId).lean();
  if (!packageDoc) return normalizedFallback;

  let basePrice = Number(packageDoc.price) || 0;

  if (districtId) {
    const matchingDistrictPrice = (packageDoc.districtPrices ?? []).find(
      (item) => String(item.district) == String(districtId)
    );
    if (matchingDistrictPrice) {
      basePrice = Number(matchingDistrictPrice.price) || 0;
    } else if (regionId) {
      const matchingRegionPrice = (packageDoc.regionPrices ?? []).find(
        (item) => String(item.region) == String(regionId)
      );
      if (matchingRegionPrice) {
        basePrice = Number(matchingRegionPrice.price) || 0;
      }
    }
  } else if (regionId) {
    const matchingRegionPrice = (packageDoc.regionPrices ?? []).find(
      (item) => String(item.region) == String(regionId)
    );
    if (matchingRegionPrice) {
      basePrice = Number(matchingRegionPrice.price) || 0;
    }
  }

  return (
    basePrice +
    computeExtraDateCharge({
      selectedDates,
      packageCount: 1,
    })
  );
};

const computeAdvanceAmount = async ({
  packageId,
  fallbackAdvanceAmount,
  selectedDates,
  honourZero = false,
}) => {
  if (honourZero && isEnteredAmount(fallbackAdvanceAmount)) return Number(fallbackAdvanceAmount);
  const normalizedFallback = Number(fallbackAdvanceAmount) || 0;
  // Option A: an entered advance is the authoritative TOTAL the client paid
  // (NOT multiplied per date). Only when nothing was entered do we fall back to
  // the package's default advance × number of dates.
  if (normalizedFallback > 0) return normalizedFallback;
  if (!packageId) return 0;

  const packageDoc = await ServicePackage.findById(packageId).lean();
  const baseAdvance = Number(packageDoc?.advanceAmount) || 0;
  const dateCount = Math.max(1, selectedDates?.length ?? 0);
  return baseAdvance * dateCount;
};

// Advance is likewise charged PER PACKAGE — each package carries its own
// advance once, regardless of how many days it spans.
const computeBookingItemsAdvanceAmount = ({ bookingItems = [] }) =>
  bookingItems.reduce(
    (sum, item) => sum + (Number(item?.advanceAmount) || 0),
    0
  );

const normalizeBookingItems = async ({
  bookingItems = [],
  regionId,
  districtId,
  fallbackSelectedDates = [],
  fallbackBookingDate = null,
  honourZeroAdvance = false,
}) => {
  if (!Array.isArray(bookingItems) || bookingItems.length === 0) {
    return [];
  }

  const normalizedItems = [];

  for (const item of bookingItems) {
    const normalizedPackageId = normalizeObjectId(item?.packageId);
    // Per-item district/region drives THIS package's district-based price so a
    // multi-district booking prices each package correctly. Fall back to the
    // booking-level district when the item doesn't specify one.
    const itemDistrictId = normalizeObjectId(item?.districtId) || districtId;
    const itemRegionId = normalizeObjectId(item?.regionId) || regionId;
    const itemSchedule = resolveSchedule({
      selectedDates: item?.selectedDates ?? fallbackSelectedDates,
      bookingDate: fallbackBookingDate,
    });
    const computedTotalPrice = await computeBasePackagePrice({
      packageId: normalizedPackageId,
      regionId: itemRegionId,
      districtId: itemDistrictId,
      fallbackTotalPrice: item?.totalPrice,
    });
    const computedAdvanceAmount = await computeBaseAdvanceAmount({
      packageId: normalizedPackageId,
      fallbackAdvanceAmount: item?.advanceAmount ?? 3000,
      honourZero: honourZeroAdvance,
    });

    let packageDoc = null;
    if (normalizedPackageId) {
      packageDoc = await ServicePackage.findById(normalizedPackageId).lean();
    }

    const normalizedService =
      String(item?.service ?? '').trim() || packageDoc?.name || 'Package';

    normalizedItems.push({
      packageId: normalizedPackageId,
      service: normalizedService,
      eventSlot: String(item?.eventSlot ?? '').trim(),
      selectedDates: itemSchedule.selectedDates,
      totalPrice: computedTotalPrice,
      advanceAmount: computedAdvanceAmount,
      assignedStaff: normalizeAssignedStaff(item?.assignedStaff ?? []),
      // Per-item overrides — preserve whatever the client sent; empty = inherit
      // from the booking-level fields when displaying on the frontend.
      outfitDetails: String(item?.outfitDetails ?? '').trim(),
      mapUrl: String(item?.mapUrl ?? '').trim(),
      startTime: String(item?.startTime ?? '').trim(),
      endTime: String(item?.endTime ?? '').trim(),
      // "time not fixed yet" on Add Booking; a time entered later wins over it (utils/artistAllocation.js workUnits)
      timeNotFixed: item?.timeNotFixed === true,
      travelMode: String(item?.travelMode ?? '').trim(),
      travelTime: String(item?.travelTime ?? '').trim(),
      travelDistanceKm: Number(item?.travelDistanceKm) || 0,
      requiredRoomDetail: String(item?.requiredRoomDetail ?? '').trim(),
      staffInstructions: String(item?.staffInstructions ?? '').trim(),
      internalRemarks: String(item?.internalRemarks ?? '').trim(),
      status: String(item?.status ?? '').trim().toLowerCase(),
      // Per-item district/region (empty = inherit the booking-level district).
      districtId: itemDistrictId ? String(itemDistrictId) : '',
      regionId: itemRegionId ? String(itemRegionId) : '',
      // Per-package add-ons (multi-package bookings).
      addons: normalizeAddons(item?.addons ?? []),
    });
  }

  return normalizedItems;
};


// ── Lead → Booking linkage ──────────────────────────────────────────────────
// Indian numbers get entered inconsistently (+91, 0-prefix, spaces, dashes),
// so match on the last 10 digits only.
const phoneKey = (value = '') => {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.length > 10 ? digits.slice(-10) : digits;
};

/// Marks the matching lead(s) as Converted once a booking exists for the same
/// mobile number, and links them to that booking. Never throws — a failure
/// here must not fail the booking itself.
// Matches a stored number ending in these 10 digits whatever its formatting
// ("98765-43210", "+91 98765 43210").
const phoneTailRegex = (key) => new RegExp(`${key.split('').join('[^0-9]*')}[^0-9]*$`);

const linkLeadsToBooking = async (booking) => {
  try {
    // A cancelled / rejected booking doesn't make anyone a customer.
    if (['cancelled', 'canceled', 'rejected'].includes(String(booking?.status ?? '').toLowerCase())) return;
    // The booking's main number and its secondary contact both identify the
    // customer; a lead may hold either as its phone or alternate number.
    const keys = [...new Set([phoneKey(booking?.phone), phoneKey(booking?.secondaryContact)])]
      .filter((k) => k.length === 10);
    const leadId = booking?.leadId ? String(booking.leadId) : '';

    // Convert both the explicitly-linked lead (from a Convert-to-Booking) AND any
    // lead sharing this mobile number. The explicit link still works if the
    // salesperson corrected the phone number during conversion.
    const or = [];
    if (leadId) or.push({ _id: leadId });
    for (const k of keys) {
      or.push({ phone: { $regex: phoneTailRegex(k) } });
      or.push({ alternateNumber: { $regex: phoneTailRegex(k) } });
    }
    if (or.length === 0) return;

    const candidates = await Lead.find({ $or: or });

    for (const lead of candidates) {
      const isExplicit = leadId && String(lead._id) === leadId;
      // Phone-matched (non-explicit) leads must match on the full last 10 digits.
      if (!isExplicit && !keys.includes(phoneKey(lead.phone)) && !keys.includes(phoneKey(lead.alternateNumber))) {
        continue;
      }
      // Don't overwrite a lead already tied to another booking.
      if (lead.bookingId && String(lead.bookingId) !== String(booking._id)) {
        continue;
      }
      lead.status = 'Converted';
      lead.bookingId = booking._id;
      // Two distinct dates (resynced on every booking save so a reschedule or
      // a corrected booked date stays in step):
      //  • bookedDate — when the booking was MADE (the form's "Booking Date
      //    (when booked)" → booking.createdAt).
      //  • eventDate  — when the event actually happens.
      lead.bookedDate = booking.createdAt ?? new Date();
      lead.eventDate = booking.serviceStart ?? booking.bookingDate ?? null;
      // Carry the confirmed address/geography onto the lead so lead reports
      // can be grouped by district, region and pincode.
      lead.address = booking.address || lead.address;
      lead.pincode = booking.pincode || lead.pincode;
      lead.regionId = booking.regionId || lead.regionId;
      lead.districtId = booking.districtId || lead.districtId;
      lead.region = booking.region || lead.region;
      lead.district = booking.district || lead.district;
      // the venue's stored geography comes with it (read-only — districtId above still decides who sees the lead)
      if (booking.venueGeo?.pincode || booking.venueGeo?.lat != null) lead.geo = booking.venueGeo;
      await lead.save();
    }
  } catch (error) {
    console.error('Failed to link leads to booking:', error);
  }
};

/// On a booking EDIT, keep the dates of leads already linked to it in step
/// (reschedule → eventDate, corrected booked date → bookedDate). Unlike
/// linkLeadsToBooking it never converts/links new leads. Never throws.
const syncLinkedLeadDates = async (booking) => {
  try {
    if (!booking?._id) return;
    await Lead.updateMany(
      { bookingId: booking._id },
      {
        $set: {
          bookedDate: booking.createdAt ?? new Date(),
          eventDate: booking.serviceStart ?? booking.bookingDate ?? null,
        },
      }
    );
  } catch (error) {
    console.error('Failed to sync lead dates for booking:', error);
  }
};

const escapeRegex = (value = '') =>
  String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const buildBookingSearchMatch = (search = '') => {
  const normalizedSearch = String(search ?? '').trim();
  if (!normalizedSearch) return {};

  // For multi-word support, we split the search query into terms
  const terms = normalizedSearch.split(/\s+/).filter(Boolean);

  const andConditions = terms.map((term) => {
    const bookingNumTerm = term.startsWith('#') ? term.slice(1) : term;
    const phoneCleanTerm = term.replace(/\D/g, '');

    const regex = new RegExp(escapeRegex(term), 'i');
    const bookingRegex = new RegExp(escapeRegex(bookingNumTerm), 'i');

    const orConditions = [
      { customerName: regex },
      { email: regex },
      { service: regex },
      { region: regex },
      { bookingNumber: bookingRegex },
      { internalRemarks: regex },
    ];

    if (phoneCleanTerm.length > 0) {
      orConditions.push({ phone: new RegExp(escapeRegex(phoneCleanTerm), 'i') });
    }

    // Handle exact MongoDB ID search for individual terms if they match
    if (/^[a-fA-F0-9]{24}$/.test(term)) {
      orConditions.push({ _id: term });
    }

    return { $or: orConditions };
  });

  return andConditions.length > 0 ? { $and: andConditions } : {};
};

const buildDuplicateGroupsPipeline = (match = {}) => [
  { $match: match },
  {
    $project: {
      _id: 1,
      customerKey: {
        $toLower: {
          $trim: { input: { $ifNull: ['$customerName', ''] } },
        },
      },
      phoneKey: {
        $trim: { input: { $ifNull: ['$phone', ''] } },
      },
      emailKey: {
        $toLower: {
          $trim: { input: { $ifNull: ['$email', ''] } },
        },
      },
      dateKey: {
        $dateToString: {
          date: '$bookingDate',
          format: '%Y-%m-%d',
          timezone: 'Asia/Kolkata',
        },
      },
    },
  },
  {
    $addFields: {
      contactKey: {
        $cond: [
          { $gt: [{ $strLenCP: '$phoneKey' }, 0] },
          '$phoneKey',
          '$emailKey',
        ],
      },
    },
  },
  {
    $match: {
      customerKey: { $ne: '' },
      contactKey: { $ne: '' },
      dateKey: { $ne: '' },
    },
  },
  {
    $group: {
      _id: {
        customerKey: '$customerKey',
        contactKey: '$contactKey',
        dateKey: '$dateKey',
      },
      ids: { $push: '$_id' },
      count: { $sum: 1 },
    },
  },
  { $match: { count: { $gt: 1 } } },
];

const buildBookingSortPipeline = (search = '') => {
  const normalizedSearch = String(search ?? '').trim();
  if (!normalizedSearch) {
    return [{ $sort: { createdAt: -1, bookingDate: -1 } }];
  }

  const loweredSearch = normalizedSearch.toLowerCase();
  const bookingNumberSearch = loweredSearch.startsWith('#')
    ? loweredSearch.slice(1)
    : loweredSearch;
  const phoneSearch = normalizedSearch.replace(/\D/g, '');
  const exactRegex = new RegExp(`^${escapeRegex(normalizedSearch)}$`, 'i');
  const prefixRegex = new RegExp(`^${escapeRegex(normalizedSearch)}`, 'i');
  const containsRegex = new RegExp(escapeRegex(normalizedSearch), 'i');
  const bookingExactRegex = new RegExp(`^${escapeRegex(bookingNumberSearch)}$`, 'i');
  const bookingPrefixRegex = new RegExp(`^${escapeRegex(bookingNumberSearch)}`, 'i');
  const phoneExactRegex = phoneSearch
    ? new RegExp(`^${escapeRegex(phoneSearch)}$`, 'i')
    : null;
  const phoneContainsRegex = phoneSearch
    ? new RegExp(escapeRegex(phoneSearch), 'i')
    : null;

  return [
    {
      $addFields: {
        searchRank: {
          $add: [
            {
              $cond: [
                { $regexMatch: { input: { $ifNull: ['$customerName', ''] }, regex: exactRegex } },
                120,
                0,
              ],
            },
            {
              $cond: [
                { $regexMatch: { input: { $ifNull: ['$bookingNumber', ''] }, regex: bookingExactRegex } },
                115,
                0,
              ],
            },
            {
              $cond: [
                phoneExactRegex == null
                  ? false
                  : { $regexMatch: { input: { $ifNull: ['$phone', ''] }, regex: phoneExactRegex } },
                110,
                0,
              ],
            },
            {
              $cond: [
                { $regexMatch: { input: { $ifNull: ['$customerName', ''] }, regex: prefixRegex } },
                80,
                0,
              ],
            },
            {
              $cond: [
                { $regexMatch: { input: { $ifNull: ['$bookingNumber', ''] }, regex: bookingPrefixRegex } },
                75,
                0,
              ],
            },
            {
              $cond: [
                { $regexMatch: { input: { $ifNull: ['$service', ''] }, regex: prefixRegex } },
                55,
                0,
              ],
            },
            {
              $cond: [
                { $regexMatch: { input: { $ifNull: ['$region', ''] }, regex: prefixRegex } },
                45,
                0,
              ],
            },
            {
              $cond: [
                { $regexMatch: { input: { $ifNull: ['$customerName', ''] }, regex: containsRegex } },
                25,
                0,
              ],
            },
            {
              $cond: [
                phoneContainsRegex == null
                  ? false
                  : { $regexMatch: { input: { $ifNull: ['$phone', ''] }, regex: phoneContainsRegex } },
                25,
                0,
              ],
            },
            {
              $cond: [
                { $regexMatch: { input: { $ifNull: ['$service', ''] }, regex: containsRegex } },
                15,
                0,
              ],
            },
            {
              $cond: [
                { $regexMatch: { input: { $ifNull: ['$region', ''] }, regex: containsRegex } },
                10,
                0,
              ],
            },
          ],
        },
      },
    },
    { $sort: { searchRank: -1, createdAt: -1, bookingDate: -1 } },
  ];
};

export const getBookings = async (req, res) => {
  try {
    // Scope to the caller's territory (full-access sees all).
    const geo = await regionScopedMatch(req.user);
    const bookings = await Booking.find(geo).sort({ createdAt: -1 });
    // Stamp each booking with whether it counts toward sales totals, so the
    // app applies the rule from the data itself (no separate list to sync).
    const counts = await makeCountsTowardSales();
    res.json(
      bookings.map((b) => ({ ...b.toJSON(), countsTowardSales: counts(b) })),
    );
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const getBookingById = async (req, res) => {
  try {
    const booking = await Booking.findById(req.params.id);
    if (!booking) {
      return res.status(404).json({ message: 'Booking not found' });
    }
    // Auto-generate 4-digit verification OTP if driver and staff are assigned but OTP was not set
    if (booking.driverId && booking.assignedStaff?.length > 0 && !booking.artistTripOtp) {
      booking.artistTripOtp = generate4DigitOtp();
      await Booking.collection.updateOne(
        { _id: booking._id },
        { $set: { artistTripOtp: booking.artistTripOtp } }
      );
    }
    const counts = await makeCountsTowardSales();
    res.json({ ...booking.toJSON(), countsTowardSales: counts(booking) });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const getPaginatedBookings = async (req, res) => {
  try {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(
      100,
      Math.max(1, Number.parseInt(req.query.limit, 10) || 20)
    );
    const skip = (page - 1) * limit;
    const search = String(req.query.search ?? '').trim();
    const duplicatesOnly =
      String(req.query.duplicatesOnly ?? '').trim().toLowerCase() === 'true';
    const employeeId = String(req.query.employeeId ?? '').trim();
    const financialYear = String(req.query.financialYear ?? '').trim();
    const dateBasis = String(req.query.dateBasis ?? 'event_date').trim().toLowerCase();

    const baseMatch = buildBookingSearchMatch(search);

    // Enforce Employee/Artist filter for solo artist role, or use provided filter for other roles / artist head
    const isArtistHead =
      req.user.role === 'artist_head' ||
      req.user.role === 'regional_artist_head' ||
      req.user.artistHead === true;
    const isArtist = req.user.role === 'artist' && !isArtistHead;
    const isDriver = req.user.role === 'driver';
    
    const effectiveEmployeeId = (isArtist || isDriver)
      ? (req.user.employeeId?.toString() || employeeId)
      : employeeId;

    if (effectiveEmployeeId && mongoose.Types.ObjectId.isValid(effectiveEmployeeId)) {
      const empId = new mongoose.Types.ObjectId(effectiveEmployeeId);
      if (isDriver) {
        baseMatch.driverId = empId;
      } else {
        baseMatch.$or = [
          { 'assignedStaff.employeeId': empId },
          { 'bookingItems.assignedStaff.employeeId': empId },
        ];
      }
    } else if (isArtist || isDriver) {
      // An artist/driver login that isn't linked to an Employee must see NONE of
      // the bookings — never fall through to returning everyone's. (The real fix
      // is to link the login to a staff profile; this is the safety net.)
      baseMatch._id = { $in: [] };
    }

    // Apply Financial Year filter if provided (Format: "2024-25")
    if (financialYear && /^\d{4}-\d{2}$/.test(financialYear)) {
      const parts = financialYear.split('-');
      const startYear = Number.parseInt(parts[0], 10);
      const endYear = 2000 + Number.parseInt(parts[1], 10);

      // Financial year in India: April 1st to March 31st
      // IST calendar days, so an event just after midnight stays in its own FY.
      const fyStart = istStart(`${startYear}-04-01`); // April 1st
      const fyEnd = istEnd(`${endYear}-03-31`); // March 31st

      const dateField = dateBasis === 'booking_date' ? 'createdAt' : 'bookingDate';

      baseMatch[dateField] = {
        $gte: fyStart,
        $lte: fyEnd,
      };
    }

    // Apply Month filter if provided (Format: "YYYY-MM")
    const month = String(req.query.month ?? '').trim();
    if (month && /^\d{4}-\d{2}$/.test(month)) {
      const parts = month.split('-');
      const year = Number.parseInt(parts[0], 10);
      const monthIndex = Number.parseInt(parts[1], 10) - 1;

      // IST calendar month (a 1 Nov event must not land in October).
      const { start: startOfMonth, end: endOfMonth } = istMonthBounds(year, monthIndex + 1);

      const dateField = dateBasis === 'booking_date' ? 'createdAt' : 'bookingDate';

      baseMatch[dateField] = {
        $gte: startOfMonth,
        $lte: endOfMonth,
      };
    }

    // Apply an explicit date range (from / to). Filters on the same field as the
    // basis (event date = bookingDate, booking date = createdAt) and takes
    // precedence over FY / month so a specific date search narrows the results.
    const fromRaw = String(req.query.from ?? '').trim();
    const toRaw = String(req.query.to ?? '').trim();
    if (fromRaw || toRaw) {
      const dateField = dateBasis === 'booking_date' ? 'createdAt' : 'bookingDate';
      // from / to are IST calendar days; `to` includes its whole day.
      const range = rangeCondition(dateField, fromRaw, toRaw)[dateField];
      if (range) baseMatch[dateField] = range;
    }

    // Apply Map Link filter if provided
    const onlyWithMapLink = String(req.query.onlyWithMapLink ?? '').trim().toLowerCase() === 'true';
    if (onlyWithMapLink) {
      baseMatch.mapUrl = { $ne: null, $not: /^\s*$/ };
    }

    // Apply Status filter if provided (Format: "completed" or "upcoming")
    const status = String(req.query.status ?? '').trim().toLowerCase();
    if (status) {
      if (status === 'completed') {
        baseMatch.status = { $regex: /^completed$/i };
      } else if (status === 'upcoming') {
        baseMatch.status = { $nin: ['completed', 'cancelled', 'rejected', 'Completed', 'Cancelled', 'Rejected'] };
      }
    }

    // "Added By" filter — the user who actually ENTERED the booking
    // (Booking.createdBy). Anyone with booking access (sales, CRM, managers,
    // admin) can create bookings, so this lists every enterer — unlike
    // salesPersonId, which is the credited salesperson.
    const createdBy = String(req.query.createdBy ?? '').trim();
    if (createdBy && mongoose.Types.ObjectId.isValid(createdBy)) {
      baseMatch.createdBy = new mongoose.Types.ObjectId(createdBy);
    }
    // Package filter — the booking uses this package on ANY of its lines: by
    // package id, or by name for imported / older bookings that only carry the
    // service name. Added via $and so it never clobbers the date $or above.
    const packageId = String(req.query.packageId ?? '').trim();
    // Set when filtering by package: whether one of a booking's lines IS that
    // package, used below to count how many times it was taken.
    let packageLineCond = null;
    if (packageId && mongoose.Types.ObjectId.isValid(packageId)) {
      const pkgOid = new mongoose.Types.ObjectId(packageId);
      const pkg = await ServicePackage.findById(pkgOid).select('name').lean();
      const anyLine = [{ packageId: pkgOid }, { 'bookingItems.packageId': pkgOid }];
      const lineConds = [{ $eq: ['$$i.packageId', pkgOid] }];
      // Name fallback ("Royal" = "Team N Royal"), only for lines that carry no
      // package id — a line with another package's id is never matched by name.
      const nameRx = packageNameRegex(pkg?.name);
      if (nameRx) {
        const noId = { $in: [null, ''] };
        anyLine.push(
          { service: nameRx, packageId: noId },
          { bookingItems: { $elemMatch: { service: nameRx, packageId: noId } } }
        );
        lineConds.push({
          $and: [
            { $in: [{ $ifNull: ['$$i.packageId', null] }, [null, '']] },
            { $regexMatch: { input: { $ifNull: ['$$i.service', ''] }, regex: nameRx } },
          ],
        });
      }
      packageLineCond = { $or: lineConds };
      baseMatch.$and = [...(baseMatch.$and || []), { $or: anyLine }];
    }
    // "Second look" filter — bookings with a Hindu extra look / Christian
    // Manthrakodi look add-on (booking-level or inside a package line).
    if (String(req.query.secondLook ?? '').trim().toLowerCase() === 'yes') {
      baseMatch.$and = [...(baseMatch.$and || []), secondLookCondition()];
    }
    // (Optional) salesperson-credit filter, kept for report use.
    const salesPersonId = String(req.query.salesPersonId ?? '').trim();
    if (salesPersonId && mongoose.Types.ObjectId.isValid(salesPersonId)) {
      baseMatch.salesPersonId = new mongoose.Types.ObjectId(salesPersonId);
    }

    // Territory scoping. A full-access user (admin/manager) may filter by any
    // geo via query params. A scoped user is LOCKED to their own territory —
    // their query params are ignored and their own region set is enforced.
    if (isFullGeoAccess(req.user)) {
      const zoneId = String(req.query.zoneId ?? '').trim();
      const stateId = String(req.query.stateId ?? '').trim();
      const regionId = String(req.query.regionId ?? '').trim();
      const districtId = String(req.query.districtId ?? '').trim();

      if (districtId && mongoose.Types.ObjectId.isValid(districtId)) {
        baseMatch.districtId = new mongoose.Types.ObjectId(districtId);
      } else if (regionId && mongoose.Types.ObjectId.isValid(regionId)) {
        baseMatch.regionId = new mongoose.Types.ObjectId(regionId);
      } else if (stateId && mongoose.Types.ObjectId.isValid(stateId)) {
        const regions = await mongoose.model('Region').find({ state: stateId }).select('_id').lean();
        baseMatch.regionId = { $in: regions.map((r) => r._id) };
      } else if (zoneId && mongoose.Types.ObjectId.isValid(zoneId)) {
        const states = await mongoose.model('State').find({ zone: zoneId }).select('_id').lean();
        const regions = await mongoose.model('Region').find({ state: { $in: states.map((s) => s._id) } }).select('_id').lean();
        baseMatch.regionId = { $in: regions.map((r) => r._id) };
      }
    } else {
      Object.assign(baseMatch, await regionScopedMatch(req.user));
    }

    const duplicateGroups = await Booking.aggregate(
      buildDuplicateGroupsPipeline(baseMatch)
    );
    const duplicateCountById = new Map();
    const duplicateIds = [];

    for (const group of duplicateGroups) {
      for (const id of group.ids ?? []) {
        duplicateIds.push(id);
        duplicateCountById.set(String(id), Number(group.count) || 0);
      }
    }

    const query = duplicatesOnly ? { _id: { $in: duplicateIds } } : baseMatch;

    const [items, totalItems, summaryResult, packageResult] = await Promise.all([
      Booking.aggregate([
        { $match: query },
        ...buildBookingSortPipeline(search),
        { $skip: skip },
        { $limit: limit },
      ]),
      duplicatesOnly
        ? Promise.resolve(duplicateIds.length)
        : Booking.countDocuments(baseMatch),
      Booking.aggregate([
        { $match: query },
        {
          $group: {
            _id: null,
            totalSales: { $sum: { $ifNull: ['$totalPrice', 0] } },
            totalAdvance: { $sum: { $ifNull: ['$advanceAmount', 0] } },
            completedCount: {
              $sum: {
                $cond: [
                  {
                    $eq: [
                      { $toLower: { $ifNull: ['$status', ''] } },
                      'completed',
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
            cancelledCount: {
              $sum: {
                $cond: [
                  {
                    $eq: [
                      { $toLower: { $ifNull: ['$status', ''] } },
                      'cancelled',
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
          },
        },
      ]),
      // Package filter only: how many times the package was taken across ALL
      // matching bookings (every page). One per matching line, at least 1 per
      // booking (older bookings carry the package on the booking itself).
      packageLineCond
        ? Booking.aggregate([
            { $match: query },
            {
              $project: {
                n: {
                  $max: [
                    1,
                    {
                      $size: {
                        $filter: {
                          input: { $ifNull: ['$bookingItems', []] },
                          as: 'i',
                          cond: packageLineCond,
                        },
                      },
                    },
                  ],
                },
              },
            },
            { $group: { _id: null, packages: { $sum: '$n' } } },
          ])
        : Promise.resolve(null),
    ]);

    const summary = summaryResult[0] ?? {
      totalSales: 0,
      totalAdvance: 0,
      completedCount: 0,
      cancelledCount: 0,
    };
    const totalPages = Math.max(1, Math.ceil(totalItems / limit));
    const counts = await makeCountsTowardSales();
    const enrichedItems = items.map((item) => ({
      ...item,
      duplicateCount: duplicateCountById.get(String(item._id)) || 0,
      countsTowardSales: counts(item),
    }));

    res.json({
      items: enrichedItems,
      page,
      limit,
      totalItems,
      totalPages,
      duplicateItems: duplicateIds.length,
      duplicateGroups: duplicateGroups.length,
      summary: {
        totalSales: Number(summary.totalSales) || 0,
        totalAdvance: Number(summary.totalAdvance) || 0,
        completedCount: Number(summary.completedCount) || 0,
        cancelledCount: Number(summary.cancelledCount) || 0,
        // null unless a package filter is on
        packageCount: packageResult ? Number(packageResult[0]?.packages) || 0 : null,
      },
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const getPublicBookings = async (req, res) => {
  try {
    const bookings = await Booking.find(
      {},
      {
        _id: 1,
        bookingDate: 1,
        selectedDates: 1,
        serviceStart: 1,
        serviceEnd: 1,
        status: 1,
      }
    );
    res.json(bookings);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// The payment screenshot Sales upload when they convert a lead themselves
// (already on Cloudinary — the app sends its link). Kept so Accounts can see it.
export const manualAdvanceScreenshot = (url) => {
  const s = typeof url === 'string' ? url.trim() : '';
  return /^https:\/\/\S+$/i.test(s) && s.length <= 1000 ? { advanceScreenshotUrl: s } : {};
};

export const createBooking = async (req, res) => {
  const {
    bookingItems = [],
    packageId,
    leadId,
    salesPersonId,
    regionId,
    districtId,
    driverId,
    vehicleId,
    customerName,
    phone,
    address,
    pincode,
    email,
    legacyBooking,
    service,
    region,
    district,
    culture,
    driverName,
    status,
    mapUrl,
    dateMaps,
    travelMode,
    travelTime,
    travelDistanceKm,
    eventSlot,
    requiredRoomDetail,
    secondaryContact,
    outfitDetails,
    referenceImages,
    looks,
    captureStaffDetails,
    temporaryStaffDetails,
    staffInstructions,
    internalRemarks,
    contentCreationRequired,
    influencerWork,
    bookingDate,
    serviceStart,
    serviceEnd,
    totalPrice,
    advanceAmount,
    discountAmount,
    discountType,
    discountValue,
    discountReason,
    discountNote,
    assignedStaff = [],
    addons = [],
    selectedDates = [],
    pocId,
    pocName,
    pocPhone,
    createdAt,
    allowDuplicate,
  } = req.body;

  // a Marketing shoot is one shoot run from Marketing → Shoot Planner: its Makeup part makes its booking (services/shootMakeup.js)
  if (req.user && workTypeOf(req.body?.workType) === 'marketing_shoot') return res.status(400).json({ message: MARKETING_SHOOT_FROM_PLANNER });

  try {
    const normalizedStatus = req.user
      ? 'confirmed'
      : String(status ?? 'pending').trim().toLowerCase() || 'pending';
    const requestedEmail = String(email ?? '').trim();
    const isLegacyBooking = Boolean(req.user) && parseLegacyBookingFlag(legacyBooking);
    const normalizedEmail =
      requestedEmail ||
      (isLegacyBooking
        ? generatePlaceholderEmail({ customerName, phone })
        : '');

    if (
      (!req.user || !isLegacyBooking) &&
      (!normalizedEmail || isPlaceholderEmail(normalizedEmail))
    ) {
      return res.status(400).json({ message: 'Client email is required' });
    }

    if (
      (!req.user || !isLegacyBooking) &&
      (!phone || !String(phone).trim())
    ) {
      return res.status(400).json({ message: 'Client phone number is required' });
    }

    const normalizedPackageId = normalizeObjectId(packageId);
    const normalizedRegionId = normalizeObjectId(regionId);
    const normalizedDistrictId = normalizeObjectId(districtId);
    const normalizedDriverId = normalizeObjectId(driverId);
    const normalizedVehicleId = normalizeObjectId(vehicleId);
    const normalizedAssignedStaff = normalizeAssignedStaff(assignedStaff);
    const normalizedAddons = normalizeAddons(addons);
    const schedule = resolveSchedule({
      selectedDates,
      bookingDate,
      serviceStart,
      serviceEnd,
    });
    const normalizedBookingItems = await normalizeBookingItems({
      bookingItems,
      regionId: normalizedRegionId,
      districtId: normalizedDistrictId,
      fallbackSelectedDates: schedule.selectedDates,
      fallbackBookingDate: schedule.bookingDateValue,
    });
    const effectiveSelectedDates = mergeBookingItemDates(
      normalizedBookingItems,
      schedule.selectedDates
    );
    const effectiveSchedule = normalizedBookingItems.length > 0
      ? resolveSchedule({
          selectedDates: effectiveSelectedDates,
          bookingDate: schedule.bookingDateValue,
          serviceStart,
          serviceEnd,
        })
      : schedule;

    // Duplicate guard: an active booking for the same mobile number on any of
    // the same event dates is almost always the same booking saved twice. Ask
    // the client to confirm (it resends with allowDuplicate) before creating
    // another — checked before any side effect (customer upsert, insert).
    const dupKey = phoneKey(phone);
    if (dupKey.length === 10 && !(allowDuplicate === true || allowDuplicate === 'true')) {
      const newDates = new Set(effectiveSchedule.selectedDates);
      const sameNumber = await Booking.find({
        phone: { $regex: `${dupKey}$` },
        status: { $nin: ['cancelled', 'rejected', 'Cancelled', 'Rejected'] },
      })
        .select('bookingNumber customerName phone bookingDate selectedDates')
        .lean();
      const dupe = sameNumber.find(
        (b) =>
          phoneKey(b.phone) === dupKey &&
          normalizeSelectedDates(b.selectedDates, b.bookingDate).some((d) => newDates.has(d))
      );
      if (dupe) {
        return res.status(409).json({
          message: `A booking for this number on the same date already exists (#${dupe.bookingNumber || ''} — ${dupe.customerName || ''}).`,
          duplicateBookingId: dupe._id,
          duplicateBookingNumber: dupe.bookingNumber ?? '',
        });
      }
    }

    const addonsTotal = computeAddonsTotal(normalizedAddons);
    const computedTotalPrice = await computeTotalPrice({
      packageId: normalizedPackageId,
      regionId: normalizedRegionId,
      districtId: normalizedDistrictId,
      fallbackTotalPrice: totalPrice,
      selectedDates: effectiveSchedule.selectedDates,
      addonsTotal,
    });
    const computedAdvanceAmount = await computeAdvanceAmount({
      packageId: normalizedPackageId,
      fallbackAdvanceAmount: advanceAmount,
      selectedDates: effectiveSchedule.selectedDates,
    });
    // The ₹3000-per-package charge is the ADVANCE (see finalAdvanceAmount),
    // NOT an addition to the bill. Total = Σ package base prices + add-ons.
    const finalTotalPrice =
      normalizedBookingItems.length > 0
        ? normalizedBookingItems.reduce(
            (sum, item) =>
              sum +
              (Number(item.totalPrice) || 0) +
              // Only a genuine MULTI-package booking carries add-ons per item; a
              // single-package booking keeps them at the booking level
              // (addonsTotal, below), so counting per-item add-ons here too
              // would double-count them.
              (normalizedBookingItems.length > 1
                ? computeAddonsTotal(item.addons || [])
                : 0),
            0
          ) +
          addonsTotal
        : computedTotalPrice + addonsTotal;
    const finalAdvanceAmount =
      normalizedBookingItems.length > 0
        ? computeBookingItemsAdvanceAmount({
            bookingItems: normalizedBookingItems,
            selectedDates: effectiveSchedule.selectedDates,
          })
        : computedAdvanceAmount;
    // A booking made from the client's booking confirmation form (controllers/bookingFormController.js
    // sets req.bookingForm — never read from the request body): the advance is what she says she paid
    // (Accounts verify it against her screenshot), and the discount brings the final amount to what she
    // confirmed from the quote.
    const fromForm = req.bookingForm || null;
    let advanceToSave = finalAdvanceAmount;
    let discountToSave = discountAmount;
    let discountValueToSave = discountValue;
    if (fromForm) {
      advanceToSave = Math.max(0, Number(fromForm.advanceAmount) || 0);
      if (fromForm.payable != null && Number.isFinite(Number(fromForm.payable))) {
        discountToSave = Math.max(0, finalTotalPrice - Number(fromForm.payable));
        discountValueToSave = discountToSave;
      }
      // Per-package advances add up to her advance (first package takes the remainder).
      if (normalizedBookingItems.length > 0) {
        const n = normalizedBookingItems.length;
        const each = Math.floor(advanceToSave / n);
        normalizedBookingItems.forEach((item, i) => {
          item.advanceAmount = i === 0 ? advanceToSave - each * (n - 1) : each;
        });
      }
    }
    // A no-income work (influencer / marketing shoot / complimentary — utils/workType.js) is chosen by staff
    // only, never on the client's form: its package price is kept as the value given and nothing is charged
    // (no advance, discount, dues, invoice or sales voucher; left out of sales by utils/salesRules.js).
    const workMoney = moneyForWorkType({
      workType: fromForm || !req.user ? 'client' : req.body?.workType,
      totalPrice: finalTotalPrice,
    });
    let totalToSave = finalTotalPrice;
    let itemsToSave = normalizedBookingItems;
    if (!workMoney.charge) {
      totalToSave = 0;
      advanceToSave = 0;
      discountToSave = 0;
      discountValueToSave = 0;
      itemsToSave = zeroItemCharges(normalizedBookingItems);
    }
    // an influencer collaboration's influencer: their handle, tied to their Talent-list entry when there is one
    const influencer = req.user && !fromForm ? await influencerFields(req.body?.influencerHandle) : {};
    if (influencer.error) return res.status(400).json({ message: influencer.error });
    // a marketing shoot / influencer collaboration booked as a work: the shoot plan it is for — picked on the form, else (a marketing
    // shoot, or "Make a new shoot plan") a new draft (services/shootWork.js)
    const shootChoice = req.user && !fromForm && isShootWorkType(workMoney.workType) ? await checkShootChoice(req.body?.shootId) : null;
    if (shootChoice && !shootChoice.ok) return res.status(400).json({ message: shootChoice.message });
    const summaryAssignedStaff =
      normalizedBookingItems.length > 0
        ? summarizeAssignedStaff(normalizedBookingItems, normalizedAssignedStaff)
        : normalizedAssignedStaff;
    const summaryService = summarizeServices(normalizedBookingItems, service);
    const summaryEventSlot = summarizeEventSlots(normalizedBookingItems, eventSlot);
    const summaryPackageId =
      normalizedBookingItems.length > 0
        ? normalizedBookingItems[0].packageId
        : normalizedPackageId;

    // Try to find an existing customer by email OR phone
    const query = [];
    if (normalizedEmail) query.push({ email: normalizedEmail });
    if (phone) query.push({ phone });

    const customerExists = query.length > 0
      ? await Customer.findOne({ $or: query })
      : null;

    // where the place is (pincode / address) — worked out once here, stored on the customer and the booking (services/geographySnapshot.js)
    const placeGeo = await geographyOf({ pincode, address });
    if (!customerExists) {
      await Customer.create({
        name: customerName,
        email: normalizedEmail,
        phone,
        address,
        pincode,
        ...(placeGeo ? { geo: placeGeo } : {}),
        eventDate: effectiveSchedule.bookingDateValue,
        status: 'Active',
      });
    } else {
      // Keep the client record complete so the client profile shows full
      // details: fill in anything this booking captured that the customer is
      // still missing (address/pincode/phone), and replace a placeholder email.
      const updates = {};
      if (address && !String(customerExists.address ?? '').trim()) {
        updates.address = address;
      }
      if (pincode && !String(customerExists.pincode ?? '').trim()) {
        updates.pincode = pincode;
      }
      if (phone && !String(customerExists.phone ?? '').trim()) {
        updates.phone = phone;
      }
      if (customerName && !String(customerExists.name ?? '').trim()) {
        updates.name = customerName;
      }
      if (effectiveSchedule.bookingDateValue && !String(customerExists.eventDate ?? '').trim()) {
        updates.eventDate = effectiveSchedule.bookingDateValue;
      }
      const existingEmail = String(customerExists.email ?? '');
      if (normalizedEmail &&
          (!existingEmail.trim() || existingEmail.includes('@placeholder'))) {
        updates.email = normalizedEmail;
      }
      // the customer's place changed (a pincode / address filled in): its geography follows
      if ((updates.pincode || updates.address) && placeGeo) updates.geo = placeGeo;
      if (Object.keys(updates).length > 0) {
        await Customer.updateOne(
          { _id: customerExists._id },
          { $set: updates }
        );
      }
    }

    // Slot capacity gate: refuse a booking whose date + slot half is full.
    // Fail-OPEN — a capacity-check error must never block a real booking.
    // A FULL date (smart allocation on): an artist whose works that day are close together may still have time for a 4th work —
    // CRM / the Artist Head / a manager can book it (it goes to her, the Artist Head OKs the 4th work); sales are told where and when
    // it is possible and ask CRM. At most `extrasPerDay` bookings past the day's limit.
    let fourthPlan = null;
    if (req.user) {
      try {
        const slot = await slotAvailability(effectiveSchedule.bookingDateValue, summaryEventSlot);
        if (slot.full) {
          const check = slot.blocked
            ? null
            : await safeAllocation(() => fourthWorkCheck({
                _id: new mongoose.Types.ObjectId(), bookingNumber: '', customerName, status: 'confirmed',
                selectedDates: effectiveSchedule.selectedDates, bookingDate: effectiveSchedule.bookingDateValue,
                serviceStart: effectiveSchedule.serviceStartValue, serviceEnd: effectiveSchedule.serviceEndValue,
                pincode, districtId: normalizedDistrictId, mapUrl, eventSlot: summaryEventSlot,
                bookingItems: normalizedBookingItems, assignedStaff: [],
              }));
          const fits = check?.full && check.units.length > 0 && check.units.every((u) => u.fit);
          if (fits && mayAllocate(req.user)) {
            fourthPlan = check;
          } else {
            return res.status(409).json({
              message: check?.full
                ? dayFullMessage(check, { canBook: mayAllocate(req.user) })
                : slot.blocked
                  ? 'This date has been blocked by HR — no bookings can be added. Please choose another date.'
                  : `That date is fully booked — all ${slot.capacity} slots are taken (${slot.booked}/${slot.capacity}). Please choose another date.`,
              code: slot.blocked ? 'DAY_BLOCKED' : 'DAY_FULL',
              ...(check?.full ? { fourthWork: check } : {}),
            });
          }
        }
      } catch (_) {
        // ignore — never prevent booking creation because the check failed
      }
      // Every work date (all packages), not only the first, must be open.
      try {
        const blocked = await blockedDatesAmong([
          effectiveSchedule.bookingDateValue,
          ...(effectiveSchedule.selectedDates || []),
          ...normalizedBookingItems.flatMap((it) => it.selectedDates || []),
        ]);
        if (blocked.length) {
          return res.status(409).json({ message: blockedDatesMessage(blocked), blockedDates: blocked });
        }
      } catch (_) {
        // ignore — same fail-open rule as the capacity check
      }
    }

    // Optional backdated "booking made" date for a late-entered (forgotten)
    // booking. Mongoose respects an explicit createdAt on insert.
    const bookedCreatedAt = createdAt ? new Date(createdAt) : null;
    const hasBookedDate = bookedCreatedAt && !Number.isNaN(bookedCreatedAt.getTime());

    // One driver per artist per day (utils/driverDay.js). A new booking is not held up to ask:
    // unless confirmed, the artist's works that day that have ANOTHER driver are left alone and
    // reported. A failure in the rule itself never blocks the booking.
    let driverDayPending = null;
    if (normalizedDriverId) {
      try {
        const confirmed = isDriverDayConfirmed(req);
        const driverDay = await prepareDriverDay({
          before: null,
          after: {
            driverId: normalizedDriverId,
            vehicleId: normalizedVehicleId,
            driverName,
            status: normalizedStatus,
            selectedDates: effectiveSchedule.selectedDates,
            bookingDate: effectiveSchedule.bookingDateValue,
            serviceStart: effectiveSchedule.serviceStartValue,
            serviceEnd: effectiveSchedule.serviceEndValue,
            assignedStaff: summaryAssignedStaff,
            bookingItems: normalizedBookingItems,
          },
          confirmed,
          skipOtherDrivers: !confirmed,
        });
        driverDayPending = driverDay.pending;
      } catch (driverDayErr) {
        console.error('driver-day rule failed (booking created without it):', driverDayErr);
      }
    }

    const booking = await Booking.create({
      ...(hasBookedDate ? { createdAt: bookedCreatedAt } : {}),
      packageId: summaryPackageId,
      leadId: normalizeObjectId(leadId),
      // Credit the salesperson: an explicit id, else the creating user when they
      // are in sales (sales, sales_executive, sales_manager); reports still fall
      // back to the lead's owner otherwise.
      salesPersonId:
        normalizeObjectId(salesPersonId) ||
        (SALES_TARGET_ROLES.includes(String(req.user?.role ?? '').toLowerCase())
          ? req.user._id
          : null),
      regionId: normalizedRegionId,
      districtId: normalizedDistrictId,
      // the venue's geography (the map link's position when there is one) — read-only, never the pricing district above
      ...(await (async () => {
        const venueGeo = mapUrl ? await geographyOf({ pincode, address, mapUrl }) : placeGeo;
        return venueGeo ? { venueGeo } : {};
      })()),
      driverId: normalizedDriverId,
      tripStatus: normalizedDriverId ? 'assigned' : 'unassigned',
      artistTripOtp: (normalizedDriverId && summaryAssignedStaff?.length > 0) ? generate4DigitOtp() : null,
      vehicleId: normalizedVehicleId,
      customerName,
      email: normalizedEmail,
      legacyBooking: isLegacyBooking,
      phone,
      address,
      pincode,
      service: summaryService,
      region,
      district,
      culture: culture ?? '',
      driverName,
      status: normalizedStatus,
      mapUrl,
      dateMaps: dateMaps || {},
      travelMode,
      travelTime,
      travelDistanceKm,
      eventSlot: summaryEventSlot,
      requiredRoomDetail,
      secondaryContact,
      outfitDetails,
      looks: Array.isArray(looks) ? looks : [],
      referenceImages: Array.isArray(referenceImages) ? referenceImages : [],
      captureStaffDetails,
      temporaryStaffDetails,
      staffInstructions,
      internalRemarks,
      contentCreationRequired,
      influencerWork: workMoney.workType === 'influencer' ? true : influencerWork,
      workType: workMoney.workType,
      valueGiven: workMoney.valueGiven,
      ...(influencer.influencerHandle !== undefined ? { influencerHandle: influencer.influencerHandle } : {}),
      ...(influencer.talentId ? { talentId: influencer.talentId } : {}),
      bookingDate: effectiveSchedule.bookingDateValue,
      selectedDates: effectiveSchedule.selectedDates,
      serviceStart: effectiveSchedule.serviceStartValue,
      serviceEnd: effectiveSchedule.serviceEndValue,
      totalPrice: totalToSave,
      advanceAmount: advanceToSave,
      discountAmount: discountToSave,
      discountType,
      discountValue: discountValueToSave,
      discountReason: (discountReason ?? discountNote ?? '').toString().trim(),
      assignedStaff: summaryAssignedStaff,
      addons: normalizedAddons,
      bookingItems: itemsToSave,
      pocId: pocId ?? '',
      pocName: pocName ?? '',
      pocPhone: pocPhone ?? '',
      createdBy: req.user?._id ?? null,
      createdByName: req.user?.name ?? '',
      // where it came from and its first status, for the CRM figures (utils/crmBookingAudit.js)
      ...creationAudit({ status: normalizedStatus, user: req.user }),
      ...(fromForm
        ? {
            origin: 'client_form',
            bookingFormId: fromForm.formId ?? null,
            advanceScreenshotUrl: String(fromForm.proofUrl || ''),
            advanceScreenshotPublicId: String(fromForm.proofPublicId || ''),
          }
        : manualAdvanceScreenshot(req.body?.advanceScreenshotUrl)),
    });

    // A booking for a known lead's number converts that lead automatically.
    await linkLeadsToBooking(booking);

    // The artist's other works that day get the same driver / vehicle (never throws).
    const driverDay = await applyDriverDay({ saved: booking, pending: driverDayPending });

    // Matrix: Booking Created — notify managers + admins.
    try {
      const managerAdminIds = await getSalesLeadIds();
      await notify({
        recipients: managerAdminIds,
        type: NOTIFICATION_TYPES.BOOKING_CREATED,
        title: 'New booking created',
        body: `Booking ${booking.bookingNumber || ''} for ${customerName} was created${req.user?.name ? ` by ${req.user.name}` : ''}.`.replace(/\s+/g, ' ').trim(),
        bookingId: booking._id,
        leadId: booking.leadId ?? null,
        createdBy: req.user?._id ?? null,
        excludeUserId: req.user?._id ?? null,
      });
    } catch (notifyErr) {
      console.error('booking_created notify failed:', notifyErr.message);
    }

    // If the booking was created with a driver already assigned, tell them.
    try {
      if (normalizedDriverId) {
        const driverUserIds = await getUserIdsByEmployeeIds([normalizedDriverId]);
        await notify({
          recipients: driverUserIds,
          type: 'trip_assigned',
          title: 'New trip assigned',
          body: `You have been assigned a trip for ${customerName}.`,
          link: '/driver/jobs',
          bookingId: booking._id,
          createdBy: req.user?._id ?? null,
          excludeUserId: req.user?._id ?? null,
        });
      }
    } catch (notifyErr) {
      console.error('trip_assigned notify failed:', notifyErr.message);
    }

    // a no-income work is out of the sales figures at once (they cache the list for a minute)
    if (!workMoney.charge) invalidateSalesRules();

    let invoiceEmailSent = false;
    if (
      normalizedStatus === 'confirmed' &&
      workMoney.charge && // a no-income work is charged nothing: no advance invoice to send
      !isLegacyBooking &&
      !isPlaceholderEmail(normalizedEmail)
    ) {
      try {
        invoiceEmailSent = await sendAdvanceInvoiceEmail(booking);
      } catch (emailError) {
        console.error('Failed to send advance invoice email:', emailError);
      }
    }

    // Post the sales invoice to the ledger (best-effort).
    await safePost(() => postDoc('Booking', booking.toObject(), req.user?._id || null));
    // An advance taken now waits for Accounts to verify where it landed.
    await safePost(() => syncBookingAdvance(booking, undefined, req.user?._id || null));
    // the smart allocation (best-effort): slots for staff put on a new booking; in shadow mode, what the ERP would have suggested
    await safeAllocation(() => syncAllocationsForBooking(booking.toObject(), { user: req.user, source: 'create' }));
    bumpCapacity(); // a new booking takes slots: the booking-intelligence grid counts again
    await safeAllocation(() => logShadowSuggestion(booking.toObject()));
    // the Add Booking "Artist" step: the artists chosen (or left for CRM) on the form go on now — re-checked against this moment; a pick
    // that no longer fits is chosen again by its maker (artistPick.repick). An older app sends no choice: the paths below, as before.
    const choice = req.user && req.body?.artistAllocation && typeof req.body.artistAllocation === 'object' ? req.body.artistAllocation : null;
    const artistPick = choice ? await safeAllocation(() => applyBookingTimeChoice(booking.toObject(), choice, req.user)) : null;
    // a 4th work on a full date: straight to the artist found for it (the Artist Head OKs a work past her slots)
    const fourthWork = fourthPlan && !choice
      ? await safeAllocation(async () => (await confirmAllocation({ user: req.user, bookingId: booking._id, bookingUpdatedAt: null /* just made here — the save's own steps touched it since */, picks: fourthPlan.units.map((u) => ({ unitKey: u.unitKey, teamId: u.fit.teamId })), source: 'fourth' })).results)
      : null;
    // automatic allocation (when switched on): a staff-made booking is confirmed — clean matches get their team now
    const allocation = fourthPlan || choice ? null : await safeAllocation(() => autoAllocateBooking(booking.toObject(), { user: req.user, source: 'create' }));
    // its shoot plan (after the artists went on, so the plan's crew has them)
    const linkedShoot = shootChoice ? await afterWorkSaved(booking._id, { user: req.user, choice: shootChoice }) : null;
    const fresh = allocation || fourthWork || artistPick || linkedShoot ? await Booking.findById(booking._id) : null;

    res.status(201).json({
      ...(fresh ?? booking).toObject(),
      invoiceEmailSent,
      driverDay,
      ...(allocation ? { allocation } : {}),
      ...(fourthWork ? { fourthWork } : {}),
      ...(artistPick ? { artistPick } : {}),
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const updateBooking = async (req, res) => {
  try {
    const booking = await Booking.findById(req.params.id);

    if (!booking) {
      return res.status(404).json({ message: 'Booking not found' });
    }
    // To tell whether the advance changed in this edit.
    const previousAdvance = booking.advanceAmount;
    // the booking as it was: for the booking intelligence (dates moved, cancelled, freed slots)
    const intelBefore = booking.toObject();
    // who worked each package before this edit — the allocation tells the artists put on / taken off (services/artistAllocation.js)
    const staffBefore = staffByUnit(booking.toObject());
    // the venue before this edit — its stored geography is worked out again only when it moved
    const geoBefore = { pincode: booking.pincode, address: booking.address, mapUrl: booking.mapUrl };
    // The driver / vehicle before this edit — for the one-driver-per-artist-day rule.
    const previousFleet = { driverId: booking.driverId, vehicleId: booking.vehicleId };

    const {
      bookingItems,
      customerName,
      phone,
      address,
      pincode,
      email,
      legacyBooking,
      packageId,
      regionId,
      districtId,
      driverId,
      vehicleId,
      service,
      region,
      district,
      culture,
      driverName,
      status,
      mapUrl,
      dateMaps,
      travelMode,
      travelTime,
      travelDistanceKm,
      eventSlot,
      requiredRoomDetail,
      secondaryContact,
      outfitDetails,
      referenceImages,
      looks,
      captureStaffDetails,
      temporaryStaffDetails,
      staffInstructions,
      internalRemarks,
      contentCreationRequired,
      influencerWork,
      bookingDate,
      serviceStart,
      serviceEnd,
      totalPrice,
      advanceAmount,
      discountAmount,
      discountType,
      discountValue,
      discountReason,
      discountNote,
      assignedStaff,
      addons,
      selectedDates,
      pocId,
      pocName,
      pocPhone,
      createdAt,
    } = req.body;

    const previousStatus = String(booking.status ?? '').toLowerCase();
    console.log('[DEBUG updateBooking] req.body:', {
      travelDistanceKm: req.body.travelDistanceKm,
      travelMode: req.body.travelMode,
      travelTime: req.body.travelTime,
      keys: Object.keys(req.body)
    });
    const nextLegacyBooking =
      legacyBooking != null
        ? parseLegacyBookingFlag(legacyBooking)
        : Boolean(booking.legacyBooking);
    const normalizedPackageId = normalizeObjectId(packageId);
    const normalizedRegionId = normalizeObjectId(regionId);
    const normalizedDistrictId = normalizeObjectId(districtId);
    const normalizedDriverId = normalizeObjectId(driverId);
    const normalizedVehicleId = normalizeObjectId(vehicleId);
    const normalizedAssignedStaff = normalizeAssignedStaff(assignedStaff);
    const normalizedAddons = normalizeAddons(addons);
    const schedule = resolveSchedule({
      selectedDates,
      bookingDate,
      serviceStart,
      serviceEnd,
      currentBooking: booking,
    });
    const nextDistrictId =
      districtId !== undefined ? normalizedDistrictId : booking.districtId;
    const nextRegionId =
      regionId !== undefined ? normalizedRegionId : booking.regionId;
    const normalizedBookingItems = await normalizeBookingItems({
      bookingItems,
      regionId: nextRegionId,
      districtId: nextDistrictId,
      fallbackSelectedDates: schedule.selectedDates,
      fallbackBookingDate: schedule.bookingDateValue,
      honourZeroAdvance: true,
    });
    const effectiveSelectedDates = bookingItems != null
      ? mergeBookingItemDates(normalizedBookingItems, schedule.selectedDates)
      : schedule.selectedDates;
    const effectiveSchedule = bookingItems != null
      ? resolveSchedule({
          selectedDates: effectiveSelectedDates,
          bookingDate: schedule.bookingDateValue,
          serviceStart,
          serviceEnd,
          currentBooking: booking,
        })
      : schedule;
    const nextEmail =
      email != null ? String(email).trim() : String(booking.email ?? '').trim();
    const effectiveNextEmail =
      nextEmail ||
      (nextLegacyBooking
        ? generatePlaceholderEmail({
            customerName: customerName ?? booking.customerName,
            phone: phone ?? booking.phone,
          })
        : '');
    const nextStatus = String(status ?? booking.status ?? '').toLowerCase();

    // HR-blocked dates: refuse an edit that ADDS a blocked work date. Dates the
    // booking already had stay allowed, so a booking sitting on a day blocked
    // after it was made can still be updated (or cancelled). Fail-open.
    if (!['cancelled', 'rejected', 'postponed'].includes(nextStatus)) {
      try {
        const keyOf = (d) => {
          const k = dayKey(d);
          return Number.isNaN(k.getTime()) ? '' : k.toISOString();
        };
        const previousDays = new Set(
          [
            booking.bookingDate,
            ...(booking.selectedDates || []),
            ...(booking.bookingItems || []).flatMap((it) => it.selectedDates || []),
          ].map(keyOf),
        );
        const nextDates = [
          effectiveSchedule.bookingDateValue,
          ...(effectiveSchedule.selectedDates || []),
          ...(bookingItems != null ? normalizedBookingItems : []).flatMap((it) => it.selectedDates || []),
        ].filter((d) => !previousDays.has(keyOf(d)));
        const blocked = await blockedDatesAmong(nextDates);
        if (blocked.length) {
          return res.status(409).json({ message: blockedDatesMessage(blocked), blockedDates: blocked });
        }
      } catch (_) {
        // ignore — never block an edit because the check itself failed
      }
    }

    const nextPackageId =
      packageId != null ? normalizedPackageId : booking.packageId;
    const effectiveAddons =
      addons != null ? normalizedAddons : booking.addons;
    const addonsTotal = computeAddonsTotal(effectiveAddons);
    const computedTotalPrice = await computeTotalPrice({
      packageId: nextPackageId,
      regionId: nextRegionId,
      districtId: nextDistrictId,
      fallbackTotalPrice: totalPrice ?? booking.totalPrice,
      selectedDates: effectiveSchedule.selectedDates,
      addonsTotal,
    });
    const computedAdvanceAmount = await computeAdvanceAmount({
      packageId: nextPackageId,
      fallbackAdvanceAmount: advanceAmount ?? booking.advanceAmount,
      selectedDates: effectiveSchedule.selectedDates,
      honourZero: true,
    });
    const finalBookingItems =
      bookingItems != null ? normalizedBookingItems : booking.bookingItems ?? [];
    // Total = Σ package base prices + add-ons. The ₹3000/package is the advance
    // (finalAdvanceAmount), never part of the bill.
    const finalTotalPrice =
      bookingItems != null && finalBookingItems.length > 0
        ? finalBookingItems.reduce(
            (sum, item) =>
              sum +
              (Number(item.totalPrice) || 0) +
              // Same rule as createBooking: a MULTI-package booking carries its
              // add-ons per item; a single-package booking keeps them at the
              // booking level (addonsTotal), so don't double-count those.
              (finalBookingItems.length > 1
                ? computeAddonsTotal(item.addons || [])
                : 0),
            0
          ) +
          addonsTotal
        : computedTotalPrice + addonsTotal;
    const finalAdvanceAmount =
      bookingItems != null && finalBookingItems.length > 0
        ? computeBookingItemsAdvanceAmount({
            bookingItems: finalBookingItems,
            selectedDates: effectiveSchedule.selectedDates,
          })
        : computedAdvanceAmount;
    const finalAssignedStaff =
      bookingItems != null && finalBookingItems.length > 0
        ? summarizeAssignedStaff(
            finalBookingItems,
            assignedStaff != null ? normalizedAssignedStaff : booking.assignedStaff,
          )
        : (assignedStaff != null ? normalizedAssignedStaff : booking.assignedStaff);
    const finalService =
      bookingItems != null
        ? summarizeServices(finalBookingItems, service ?? booking.service)
        : service ?? booking.service;
    const finalEventSlot =
      bookingItems != null
        ? summarizeEventSlots(finalBookingItems, eventSlot ?? booking.eventSlot)
        : eventSlot ?? booking.eventSlot;
    const finalPackageId =
      bookingItems != null
        ? (finalBookingItems[0]?.packageId ?? nextPackageId)
        : nextPackageId;

    if (
      nextStatus == 'confirmed' &&
      // a Marketing shoot's makeup booking has no client to send an invoice to (services/shootMakeup.js)
      workTypeOf(booking.workType) !== 'marketing_shoot' &&
      (!effectiveNextEmail ||
        (isPlaceholderEmail(effectiveNextEmail) && !nextLegacyBooking))
    ) {
      return res.status(400).json({
        message: 'Client email is required before confirming a booking',
      });
    }

    booking.customerName = customerName ?? booking.customerName;
    booking.phone = phone ?? booking.phone;
    booking.address = address ?? booking.address;
    booking.pincode = pincode ?? booking.pincode;
    booking.email = effectiveNextEmail;
    booking.legacyBooking = nextLegacyBooking;
    booking.packageId = finalPackageId;
    booking.regionId = nextRegionId;
    booking.districtId = nextDistrictId;
    booking.driverId = driverId != null ? normalizedDriverId : booking.driverId;
    // Keep the trip status in step with the driver assignment until the trip
    // starts (assigning a driver → 'assigned', removing them → 'unassigned').
    // A trip already in progress, completed or in an accident keeps its status.
    if (!booking.tripStatus || ['unassigned', 'assigned'].includes(booking.tripStatus)) {
      booking.tripStatus = booking.driverId ? 'assigned' : 'unassigned';
    }
    // Auto-generate 4-digit verification OTP if driver and staff are assigned and no OTP exists yet
    if (booking.driverId && (finalAssignedStaff?.length > 0 || booking.assignedStaff?.length > 0) && !booking.artistTripOtp) {
      booking.artistTripOtp = generate4DigitOtp();
    }
    booking.vehicleId = vehicleId != null ? normalizedVehicleId : booking.vehicleId;
    booking.service = finalService;
    booking.region = region ?? booking.region;
    booking.district = district ?? booking.district;
    booking.culture = culture ?? booking.culture;
    booking.driverName = driverName ?? booking.driverName;
    booking.status = status ?? booking.status;
    booking.mapUrl = mapUrl ?? booking.mapUrl;
    if (dateMaps !== undefined) booking.dateMaps = dateMaps;
    // Correcting the "booking made" date (createdAt) — e.g. a late entry. It is
    // applied via a raw write AFTER save because Mongoose's timestamps plugin
    // marks createdAt immutable (so booking.createdAt = ... / $set are ignored).
    let bookedAtOverride = null;
    if (createdAt) {
      const d = new Date(createdAt);
      if (!Number.isNaN(d.getTime())) bookedAtOverride = d;
    }
    booking.travelMode = travelMode ?? booking.travelMode;
    booking.travelTime = travelTime ?? booking.travelTime;
    booking.travelDistanceKm = travelDistanceKm ?? booking.travelDistanceKm;
    booking.eventSlot = finalEventSlot;
    booking.requiredRoomDetail =
      requiredRoomDetail ?? booking.requiredRoomDetail;
    booking.secondaryContact = secondaryContact ?? booking.secondaryContact;
    booking.outfitDetails = outfitDetails ?? booking.outfitDetails;
    if (looks !== undefined) {
      booking.looks = Array.isArray(looks) ? looks : [];
    }
    if (referenceImages !== undefined) {
      booking.referenceImages = Array.isArray(referenceImages)
        ? referenceImages.filter((u) => String(u ?? '').trim())
        : [];
    }
    booking.captureStaffDetails =
      captureStaffDetails ?? booking.captureStaffDetails;
    booking.temporaryStaffDetails =
      temporaryStaffDetails ?? booking.temporaryStaffDetails;
    booking.staffInstructions =
      staffInstructions ?? booking.staffInstructions;
    booking.internalRemarks = internalRemarks ?? booking.internalRemarks;
    booking.contentCreationRequired =
      contentCreationRequired ?? booking.contentCreationRequired;
    if (influencerWork !== undefined && influencerWork !== null) {
      booking.influencerWork = influencerWork === true || influencerWork === 'true';
    }
    booking.bookingDate = effectiveSchedule.bookingDateValue;
    booking.selectedDates = effectiveSchedule.selectedDates;
    booking.serviceStart = effectiveSchedule.serviceStartValue;
    booking.serviceEnd = effectiveSchedule.serviceEndValue;
    booking.totalPrice = finalTotalPrice;
    booking.advanceAmount = finalAdvanceAmount;
    booking.discountAmount = discountAmount ?? booking.discountAmount;
    booking.discountType = discountType ?? booking.discountType;
    booking.discountValue = discountValue ?? booking.discountValue;
    if (discountReason !== undefined || discountNote !== undefined) {
      booking.discountReason = (discountReason ?? discountNote ?? '').toString().trim();
    }
    booking.assignedStaff = finalAssignedStaff;
    booking.addons = addons != null ? normalizedAddons : booking.addons;
    booking.bookingItems = bookingItems != null ? finalBookingItems : booking.bookingItems;
    // The work type (utils/workType.js): a no-income work keeps its package price as the value given and is
    // charged nothing — an edit that sends no prices keeps the value saved before.
    const wasWorkType = booking.workType || 'client';
    const workMoney = moneyForWorkType({
      workType: req.body?.workType !== undefined && req.body?.workType !== null ? req.body.workType : booking.workType,
      totalPrice: finalTotalPrice,
      previousValue: booking.valueGiven,
    });
    booking.workType = workMoney.workType;
    booking.valueGiven = workMoney.valueGiven;
    if (!workMoney.charge) {
      booking.totalPrice = 0;
      booking.advanceAmount = 0;
      booking.discountAmount = 0;
      booking.discountValue = 0;
      booking.bookingItems = zeroItemCharges(booking.bookingItems);
      if (workMoney.workType === 'influencer') booking.influencerWork = true;
    }
    const workTypeTouched = wasWorkType !== workMoney.workType || !workMoney.charge;
    const influencer = await influencerFields(req.body?.influencerHandle, { currentTalentId: booking.talentId ?? null });
    if (influencer.error) return res.status(400).json({ message: influencer.error });
    // a marketing shoot / influencer collaboration: a shoot plan picked for it (services/shootWork.js); none sent = the one it has (a
    // marketing shoot with none gets a new one); 'none' = an influencer collaboration's plan lets go
    // a Marketing shoot is made only from Marketing → Shoot Planner (services/shootMakeup.js) — no work becomes one here
    if (wasWorkType !== 'marketing_shoot' && workMoney.workType === 'marketing_shoot') return res.status(400).json({ message: MARKETING_SHOOT_FROM_PLANNER });
    const shootChoice = isShootWorkType(workMoney.workType) ? await checkShootChoice(req.body?.shootId, booking._id) : null;
    if (shootChoice && !shootChoice.ok) return res.status(400).json({ message: shootChoice.message });
    if (influencer.influencerHandle !== undefined) booking.influencerHandle = influencer.influencerHandle;
    if (influencer.talentId) booking.talentId = influencer.talentId;
    booking.pocId = pocId ?? booking.pocId;
    booking.pocName = pocName ?? booking.pocName;
    booking.pocPhone = pocPhone ?? booking.pocPhone;

    // every status change, and the first decision on a request, for the CRM figures (utils/crmBookingAudit.js)
    recordStatusChange(booking, { from: previousStatus, to: booking.status, user: req.user, workDate: workDaysOf(intelBefore)[0] ?? '' });

    // One driver per artist per day (utils/driverDay.js): decided BEFORE saving, so when the
    // artist's other works that day have another driver the person is asked first (409) and
    // nothing is half-saved. A failure in the rule itself never blocks the save.
    let driverDayPending = null;
    try {
      const driverDay = await prepareDriverDay({
        before: previousFleet,
        after: booking,
        confirmed: isDriverDayConfirmed(req),
      });
      if (driverDay.conflict) return res.status(409).json(driverDay.conflict);
      driverDayPending = driverDay.pending;
    } catch (driverDayErr) {
      console.error('driver-day rule failed (booking saved without it):', driverDayErr);
    }
    // a Marketing shoot's makeup booking: its day, time, place, packages, type and cancelling are its shoot's (Marketing → Shoot
    // Planner, services/shootMakeup.js) — here only the artists, vehicle and notes
    const shootOwned = shootOwnedEditMessage(intelBefore, booking.toObject());
    if (shootOwned) return res.status(409).json({ message: shootOwned });
    // the venue moved (pincode / address / map link changed): its stored geography follows — best effort, never blocks the save
    if (geoInputsChanged(geoBefore, booking)) {
      const venueGeo = await geographyOf({ pincode: booking.pincode, address: booking.address, mapUrl: booking.mapUrl });
      booking.venueGeo = venueGeo ?? undefined;
    }
    let updatedBooking = await booking.save();
    if (bookedAtOverride) {
      await Booking.collection.updateOne(
        { _id: booking._id },
        { $set: { createdAt: bookedAtOverride } },
      );
      // Reload: assigning createdAt on a saved document is silently ignored
      // (immutable timestamp), so without this the lead sync, ledger post and
      // response below all carried the OLD booked date — linked enquiries
      // ended up showing a different "booked on" day than the booking.
      updatedBooking = (await Booking.findById(booking._id)) ?? updatedBooking;
    }
    // The artist's other works that day get the same driver / vehicle (never throws).
    const driverDay = await applyDriverDay({ saved: updatedBooking, pending: driverDayPending });
    await syncLinkedLeadDates(updatedBooking);
    // Linking used to run on create only — a number corrected (or a lead
    // added) after booking never converted the lead. Idempotent.
    await linkLeadsToBooking(updatedBooking);
    // the smart allocation's slots follow the staff of a NEW booking; in shadow mode, note what the ERP would have suggested
    await safeAllocation(() => syncAllocationsForBooking(updatedBooking.toObject(), { before: staffBefore, user: req.user, intent: req.body?.allocationIntent ?? null, source: 'manage' }));
    await safeIntel(() => recordBookingChange({ before: intelBefore, after: updatedBooking.toObject(), user: req.user, reason: String(req.body?.cancelReason ?? '') }));
    if (previousStatus === 'pending' && String(updatedBooking.status ?? '').toLowerCase() === 'confirmed') {
      await safeAllocation(() => logShadowSuggestion(updatedBooking.toObject()));
    }
    // automatic allocation (when switched on): the moment a booking becomes confirmed, clean matches get their team
    let allocation = null;
    if (String(previousStatus ?? '').toLowerCase() !== 'confirmed' && String(updatedBooking.status ?? '').toLowerCase() === 'confirmed') {
      allocation = await safeAllocation(() => autoAllocateBooking(updatedBooking.toObject(), { user: req.user, source: 'auto' }));
      if (allocation) updatedBooking = (await Booking.findById(updatedBooking._id)) ?? updatedBooking;
    }
    const shouldSendAdvanceInvoice =
      previousStatus != 'confirmed' &&
      String(updatedBooking.status ?? '').toLowerCase() == 'confirmed';
    const shouldSendCompletionInvoice =
      previousStatus != 'completed' &&
      String(updatedBooking.status ?? '').toLowerCase() == 'completed' &&
      !updatedBooking.completionInvoiceSentAt &&
      !isNonPayingWork(updatedBooking); // a no-income work has no invoice

    // the sales figures cache the no-income works for a minute: a work made / unmade free counts again at once
    if (workTypeTouched) invalidateSalesRules();

    let invoiceEmailSent = false;
    if (shouldSendAdvanceInvoice && !isNonPayingWork(updatedBooking)) {
      try {
        if (
          !updatedBooking.legacyBooking &&
          !isPlaceholderEmail(updatedBooking.email ?? '')
        ) {
          invoiceEmailSent = await sendAdvanceInvoiceEmail(updatedBooking);
        }
      } catch (emailError) {
        console.error('Failed to send advance invoice email:', emailError);
      }
    }

    let completionInvoiceEmailSent = false;
    if (shouldSendCompletionInvoice) {
      // Issue the tax invoice number now (if fully paid) so the completion
      // email carries it. Skipped when this edit changed the advance — its
      // verification status is only settled later by syncBookingAdvance,
      // which issues the number itself.
      if (Number(previousAdvance || 0) === Number(updatedBooking.advanceAmount || 0)) {
        const invoiceNumber = await ensureInvoiceNumber(updatedBooking._id);
        if (invoiceNumber && !updatedBooking.invoiceNumber) {
          updatedBooking.set({ invoiceNumber });
        }
      }
      try {
        if (
          !updatedBooking.legacyBooking &&
          !isPlaceholderEmail(updatedBooking.email ?? '')
        ) {
          completionInvoiceEmailSent = await sendCompletionInvoiceEmail(
            updatedBooking
          );
        }

        if (completionInvoiceEmailSent) {
          updatedBooking.completionInvoiceSentAt = new Date();
          await updatedBooking.save();
        }
      } catch (emailError) {
        console.error('Failed to send completion invoice email:', emailError);
      }
    }

    // Re-post the sales invoice to reflect the update (best-effort).
    await safePost(() => postDoc('Booking', updatedBooking.toObject(), req.user?._id || null));
    await safePost(() => syncBookingAdvance(updatedBooking, previousAdvance, req.user?._id || null));

    // A completed booking gets a client review request; return its public form
    // URL so the app can append it to the completion WhatsApp message. Idempotent
    // (one review per booking), so re-saving a completed booking reuses it.
    let reviewUrl = '';
    // and a link for her own photos / videos of the day (Dropbox's upload page; '' when Dropbox is off or refuses — never fails the save)
    let clientMediaUrl = '';
    if (String(updatedBooking.status ?? '').toLowerCase() === 'completed') {
      try {
        const review = await ensureReviewForBooking(updatedBooking, req.user);
        reviewUrl = reviewFormUrl(req, review.token);
      } catch (reviewErr) {
        console.error('Failed to ensure review request:', reviewErr.message);
      }
      clientMediaUrl = await clientMediaUrlFor(updatedBooking, req.user);
    }

    // a shoot work (marketing shoot, influencer collaboration): its plan follows it (day, time, place, artists, cancelled, done); one
    // that stopped being one lets its plan go
    let linkedShoot = updatedBooking.shootId ?? null;
    if (shootChoice || isShootWorkType(wasWorkType)) {
      linkedShoot = await afterWorkSaved(updatedBooking._id, { user: req.user, choice: shootChoice, before: { workType: wasWorkType } });
    }

    res.json({
      ...updatedBooking.toObject(),
      shootId: linkedShoot,
      invoiceEmailSent,
      completionInvoiceEmailSent,
      reviewUrl,
      clientMediaUrl,
      driverDay,
      ...(allocation ? { allocation } : {}),
    });
  } catch (error) {
    // Never ship the stack trace to the client; the sanitizer humanises message.
    console.error('updateBooking failed:', error);
    res.status(500).json({ message: error.message });
  }
};

export const deleteBooking = async (req, res) => {
  try {
    // only a manager deletes (utils/bookingDelete.js) — everyone else cancels
    if (!mayDeleteBooking(req.user)) return res.status(403).json({ message: DELETE_MANAGERS_ONLY });
    const booking = await Booking.findById(req.params.id);

    if (booking) {
      // a Marketing shoot's makeup booking: its shoot made it and keeps it (removed from Marketing → Shoot Planner)
      const shootOwned = shootMakeupDeleteMessage(booking);
      if (shootOwned) return res.status(409).json({ message: shootOwned });
      const intelBefore = booking.toObject();
      await booking.deleteOne();
      // a shoot plan that named it lets go of it (services/shootWork.js)
      await afterWorkDeleted(booking);
      // its artists' slots are free again, and the freed days are recorded (booking intelligence)
      await safeIntel(() => releaseAllocationsOf(booking._id));
      await safeIntel(() => recordBookingChange({ before: intelBefore, after: null, user: req.user }));
      // Remove its ledger voucher too, so revenue/A/R don't keep an orphan.
      await safePost(() => unpostDoc('Booking', booking._id));
      await unpostBookingAdvance(booking._id);
      // Unlink its leads: a dangling bookingId made the lead form ignore date
      // edits, and the booking-derived dates/status no longer apply.
      await Lead.updateMany(
        { bookingId: booking._id, status: 'Converted' },
        { $set: { status: 'Contacted' } }
      );
      await Lead.updateMany(
        { bookingId: booking._id },
        { $set: { bookingId: null, eventDate: null, bookedDate: null } }
      );
      res.json({ message: 'Booking removed' });
    } else {
      res.status(404).json({ message: 'Booking not found' });
    }
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};
