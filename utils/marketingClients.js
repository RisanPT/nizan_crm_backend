// MARKETING CLIENTS — the client list the Marketing team reads (the user's list, 2026-12-07 item #5 "the client data complete needed in
// the marketing team including the review form data also"; built 2026-12-08 on the design the user OK'd). Pure: services/marketingClients.js
// loads, controllers/marketingClientsController.js answers GET /api/marketing/clients.
//
//  • ONE ROW PER LIVE BOOKING whose EVENT (Booking.bookingDate — the first event day) falls in the period: who (name), where (area,
//    district, pincode — never the street address), culture (utils/bookingCulture.js), when, what (package, value ex-GST), the lead
//    artist(s), how she came (lead source / campaign) and the review form she filled (ratings, NPS, what she liked, what could be better,
//    her testimonial and what she agreed to).
//  • CONTACT IS MASKED unless she agreed to be contacted: the review form's "You may contact me about offers and new looks." tick
//    (Review.contactConsent). Phone 98••••••10, email a•••@gmail.com, Instagram hidden — unless she ticked "contact" (or, for Instagram,
//    "You may tag my social media"). Using her review / photos needs "You may use my review…" (mayUse) — shown on the row, not enforced here.
//  • NOT SHOWN: the street address, the management block of the review (scores staff gave, complaint flags, manager comments), money paid.
//  • Search reads name, booking number, pincode, area and district — never the phone (a masked number must not be findable by typing it).
import { isLiveBooking, bookingMoney } from './marketingOutcomes.js';
import { cultureOfBooking } from './bookingCulture.js';
import { placeOfBooking } from './campaignTargeting.js';
import { maskPhone } from './marketingLeadReportStats.js';
import { sourceKeyOf, sourceLabelOf } from './marketingLeadStages.js';
import { istDay } from './marketingTeamStats.js';
import { bookingBrand } from './marketingRevenue.js';
import { cleanRange } from './marketingLeadReportInput.js';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const round1 = (n) => Math.round(n * 10) / 10;
const fail = (message, field) => ({ ok: false, message, field });
const one = (v) => (v === undefined ? undefined : typeof v === 'string' ? v : null);
const ID_RE = /^[a-f0-9]{24}$/i;

export const REVIEW_FILTERS = ['all', 'submitted', 'not_submitted', 'not_sent'];
export const RATING_FILTERS = ['all', '5', '4plus', '3minus'];
export const CONSENT_FILTERS = ['all', 'contact', 'use', 'tag'];
export const CLIENT_PAGE_SIZES = [10, 25, 50, 100];
/** The most rows one export carries. */
export const EXPORT_CAP = 5000;

/** a•••@gmail.com — the first letter and the domain. '' when there is no email. */
export const maskEmail = (email) => {
  const e = String(email ?? '').trim();
  const at = e.indexOf('@');
  if (!e) return '';
  if (at < 1) return '•••';
  return `${e[0]}•••${e.slice(at)}`;
};

/** The review that speaks for a booking: the latest submitted one, else the latest sent. */
export const reviewOfBooking = (reviews = []) => {
  const t = (d) => (d ? new Date(d).getTime() : 0);
  const submitted = reviews.filter((r) => r.status === 'submitted').sort((a, b) => t(b.submittedAt) - t(a.submittedAt));
  if (submitted.length) return submitted[0];
  return [...reviews].sort((a, b) => t(b.sentAt ?? b.createdAt) - t(a.sentAt ?? a.createdAt))[0] ?? null;
};

/** submitted | not_submitted (sent, waiting or expired) | not_sent. */
export const reviewState = (r) => (!r ? 'not_sent' : r.status === 'submitted' ? 'submitted' : 'not_submitted');

/** The artists who did the work: the lead artists, booking-level and per date (bookingItems); with none marked lead, every non-driver. */
export const artistsOf = (b) => {
  const staff = [...(b?.assignedStaff ?? []), ...(b?.bookingItems ?? []).flatMap((it) => it?.assignedStaff ?? [])];
  const named = (list) => [...new Set(list.map((s) => String(s?.artistName ?? '').trim()).filter(Boolean))];
  const leads = named(staff.filter((s) => s?.roleType === 'lead'));
  return leads.length ? leads : named(staff.filter((s) => s?.roleType !== 'driver'));
};

/** What was booked: the package / service names, the booking's own first, each once. */
export const packageOf = (b) =>
  [...new Set([b?.service, ...(b?.bookingItems ?? []).map((it) => it?.service)].map((x) => String(x ?? '').trim()).filter(Boolean))].join(' + ');

const answers = (r) => {
  const state = reviewState(r);
  if (state !== 'submitted') return { state, sentAt: r?.sentAt ?? null };
  const contact = r.contactConsent === true;
  return {
    state,
    sentAt: r.sentAt ?? null,
    submittedAt: r.submittedAt ?? null,
    overall: r.overall || 0,
    makeup: r.makeup || 0,
    hair: r.hair || 0,
    saree: r.saree || 0,
    score: r.brideScore || 0,
    nps: r.nps ?? null,
    lookMatch: r.lookMatch ?? '',
    comfortable: r.comfortable ?? '',
    recommend: r.recommend ?? '',
    bookAgain: r.bookAgain ?? '',
    likedMost: r.likedMost ?? '',
    couldBeBetter: r.couldBeBetter ?? '',
    testimonial: r.testimonial ?? '',
    mayUse: r.marketingConsent === true,
    mayTag: r.tagConsent === true,
    mayContact: contact,
    // her handle is contact data: shown when she agreed to be tagged or contacted
    instagram: r.tagConsent === true || contact ? r.instagram ?? '' : '',
  };
};

/**
 * One client row. [booking] needs customerName phone email bookingNumber bookingDate createdAt status selectedDates region district
 * districtId pincode venueGeo culture service eventSlot addons bookingItems assignedStaff totalPrice discountAmount leadId;
 * [review] reviewOfBooking's pick (or null); [lead] its lead (or null); [campaignsById] Map for the campaign title and brand.
 */
export const clientRow = ({ booking: b, review = null, lead = null, campaignsById = new Map(), gst = {} }) => {
  const r = answers(review);
  const contact = r.state === 'submitted' && r.mayContact;
  const where = placeOfBooking(b);
  const campaign = lead?.campaignId ? campaignsById.get(idOf(lead.campaignId)) : null;
  const set = String(b.culture ?? '').trim();
  return {
    id: idOf(b),
    bookingNumber: b.bookingNumber ?? '',
    name: String(b.customerName ?? '').trim(),
    phone: contact ? String(b.phone ?? '').trim() : maskPhone(b.phone),
    email: contact ? String(b.email ?? '').trim() : maskEmail(b.email),
    contactShown: contact,
    eventDate: b.bookingDate ? istDay(b.bookingDate) : '',
    days: Math.max((b.selectedDates ?? []).length, 1),
    bookedOn: b.createdAt ? istDay(b.createdAt) : '',
    status: b.status ?? '',
    area: String(b.venueGeo?.area ?? '').trim(),
    district: where.district,
    districtId: where.districtId,
    pincode: where.pincode,
    region: String(b.region ?? b.venueGeo?.regionName ?? '').trim(),
    brand: bookingBrand(b, lead, campaignsById),
    culture: cultureOfBooking(b),
    cultureSet: !!set,
    packageName: packageOf(b),
    value: bookingMoney(b, gst).value,
    artists: artistsOf(b),
    source: lead ? sourceLabelOf(sourceKeyOf(lead.source)) : '',
    campaign: campaign?.title ?? '',
    review: r,
  };
};

/** The rows of the loaded bookings — live ones only, earliest event first. [reviewsByBooking] Map(bookingId → [review]), [leadsById] Map. */
export const clientRows = ({ bookings = [], reviewsByBooking = new Map(), leadsById = new Map(), campaignsById = new Map(), gst = {} }) =>
  bookings
    .filter(isLiveBooking)
    .map((b) =>
      clientRow({ booking: b, review: reviewOfBooking(reviewsByBooking.get(idOf(b)) ?? []), lead: b.leadId ? leadsById.get(idOf(b.leadId)) ?? null : null, campaignsById, gst }),
    )
    .sort((a, b) => a.eventDate.localeCompare(b.eventDate) || a.name.localeCompare(b.name));

const ratingOk = (row, rating) => {
  if (rating === 'all') return true;
  const o = row.review.state === 'submitted' ? row.review.overall : 0;
  if (!o) return false;
  if (rating === '5') return o === 5;
  if (rating === '4plus') return o >= 4;
  return o <= 3;
};

const consentOk = (row, consent) => {
  if (consent === 'all') return true;
  if (row.review.state !== 'submitted') return false;
  return consent === 'contact' ? row.review.mayContact : consent === 'use' ? row.review.mayUse : row.review.mayTag;
};

/** The list's filters (each already checked by cleanClientsQuery). */
export const filterClients = (rows, { brand = 'all', district = 'all', culture = 'all', review = 'all', rating = 'all', consent = 'all', q = '' } = {}) => {
  const needle = String(q ?? '').trim().toLowerCase();
  return rows.filter(
    (r) =>
      (brand === 'all' || r.brand === brand) &&
      (district === 'all' || r.districtId === district) &&
      (culture === 'all' || (culture === 'unknown' ? !r.culture : r.culture === culture)) &&
      (review === 'all' || r.review.state === review) &&
      ratingOk(r, rating) &&
      consentOk(r, consent) &&
      (!needle || [r.name, r.bookingNumber, r.pincode, r.area, r.district].some((x) => String(x ?? '').toLowerCase().includes(needle))),
  );
};

/**
 * The cards: clients, reviewed (and the share of those sent), average overall rating, NPS (promoters 9–10 minus detractors 0–6, of
 * those who answered), and how many agreed to be contacted / to their review being used / to be tagged.
 */
export const clientKpis = (rows) => {
  const sent = rows.filter((r) => r.review.state !== 'not_sent').length;
  const done = rows.filter((r) => r.review.state === 'submitted').map((r) => r.review);
  const rated = done.filter((r) => r.overall > 0);
  const nps = done.filter((r) => r.nps != null);
  const promoters = nps.filter((r) => r.nps >= 9).length;
  const detractors = nps.filter((r) => r.nps <= 6).length;
  return {
    clients: rows.length,
    reviewsSent: sent,
    reviewed: done.length,
    responseRate: sent ? round1((done.length / sent) * 100) : null,
    avgRating: rated.length ? round1(rated.reduce((t, r) => t + r.overall, 0) / rated.length) : null,
    nps: nps.length ? Math.round(((promoters - detractors) / nps.length) * 100) : null,
    npsAnswers: nps.length,
    promoters,
    detractors,
    mayContact: done.filter((r) => r.mayContact).length,
    mayUse: done.filter((r) => r.mayUse).length,
    mayTag: done.filter((r) => r.mayTag).length,
  };
};

/** Clients by culture and by district (top 10), with the average overall rating of those who reviewed. */
export const clientBreakdowns = (rows) => {
  const group = (keyOf, labelOf) => {
    const m = new Map();
    for (const r of rows) {
      const k = keyOf(r);
      const g = m.get(k) ?? { key: k, label: labelOf(r), clients: 0, rated: 0, ratingSum: 0 };
      g.clients += 1;
      if (r.review.state === 'submitted' && r.review.overall > 0) {
        g.rated += 1;
        g.ratingSum += r.review.overall;
      }
      m.set(k, g);
    }
    return [...m.values()]
      .map(({ ratingSum, rated, ...g }) => ({ ...g, reviewed: rated, avgRating: rated ? round1(ratingSum / rated) : null }))
      .sort((a, b) => b.clients - a.clients || a.label.localeCompare(b.label));
  };
  return {
    cultures: group((r) => r.culture || 'unknown', (r) => r.culture || 'Not known'),
    districts: group((r) => r.districtId || r.district.toLowerCase() || 'unknown', (r) => r.district || 'Not known').slice(0, 10),
  };
};

/**
 * ?from=&to=&brand= (the event dates; this week by default) &district= (id | all) &culture= (Hindu… | unknown | all) &review= &rating=
 * &consent= &q= &page= &size= &all=1 (every row, for the export) → { ok, value } | { ok: false, message, field }.
 */
export const cleanClientsQuery = (query = {}, today) => {
  const range = cleanRange(query, today);
  if (!range.ok) return range;
  const pick = (name, allowed, dflt = 'all') => {
    const v = one(query[name]);
    if (v === null) return fail(`Send ${name} once.`, name);
    const s = v === undefined || v === '' ? dflt : v;
    return allowed(s) ? { ok: true, value: s } : fail(`That ${name} filter is not one of the choices.`, name);
  };
  const out = { ...range.value };
  const checks = {
    district: pick('district', (s) => s === 'all' || ID_RE.test(s)),
    culture: pick('culture', (s) => ['all', 'unknown', 'Hindu', 'Muslim', 'Christian', 'Other'].includes(s)),
    review: pick('review', (s) => REVIEW_FILTERS.includes(s)),
    rating: pick('rating', (s) => RATING_FILTERS.includes(s)),
    consent: pick('consent', (s) => CONSENT_FILTERS.includes(s)),
  };
  for (const [k, v] of Object.entries(checks)) {
    if (!v.ok) return v;
    out[k] = v.value;
  }
  const q = one(query.q);
  if (q === null) return fail('Send the search once.', 'q');
  out.q = String(q ?? '').trim().slice(0, 80);
  const page = one(query.page);
  const size = one(query.size);
  if (page === null || size === null) return fail('Send the page once.', 'page');
  if (page !== undefined && page !== '' && !/^\d{1,5}$/.test(page)) return fail('The page must be a whole number.', 'page');
  out.page = Math.max(Number(page) || 1, 1);
  const n = Number(size) || 25;
  out.size = CLIENT_PAGE_SIZES.includes(n) ? n : 25;
  out.all = one(query.all) === '1';
  return { ok: true, value: out };
};

/** The answer: the cards and breakdowns of everything that matches, then one page of rows (or every row, up to EXPORT_CAP, for an export). */
export const clientsReport = (rows, q) => {
  const matched = filterClients(rows, q);
  const items = q.all ? matched.slice(0, EXPORT_CAP) : matched.slice((q.page - 1) * q.size, q.page * q.size);
  return {
    from: q.from,
    to: q.to,
    brand: q.brand,
    kpis: clientKpis(matched),
    breakdowns: clientBreakdowns(matched),
    total: matched.length,
    page: q.all ? 1 : q.page,
    pageSize: q.all ? items.length : q.size,
    exportCapped: q.all && matched.length > EXPORT_CAP,
    items,
  };
};
