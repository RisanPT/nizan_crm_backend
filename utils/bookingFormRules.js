// Pure rules for the bride's Booking confirmation form (no database): the
// quote Sales save on the lead, what she is shown to confirm, how her answers
// are cleaned and checked, and the pending booking her submission becomes.
// Tested in tests/bookingForm.test.js.

const IST_OFFSET_MS = 330 * 60 * 1000;

const pad = (n) => String(n).padStart(2, '0');

/// 'YYYY-MM-DD' for a stored date value: a date-only string is kept as is, a
/// Date (or ISO time) is read in India time.
export const dateKey = (value) => {
  if (value == null || value === '') return null;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  const ist = new Date(d.getTime() + IST_OFFSET_MS);
  return `${ist.getUTCFullYear()}-${pad(ist.getUTCMonth() + 1)}-${pad(ist.getUTCDate())}`;
};

/// Every event date of a booking (booking dates, then each package line's),
/// unique and sorted; the booking date when none are listed.
export const bookingDates = (booking) => {
  const keys = new Set();
  for (const d of booking?.selectedDates || []) {
    const k = dateKey(d);
    if (k) keys.add(k);
  }
  for (const item of booking?.bookingItems || []) {
    for (const d of item?.selectedDates || []) {
      const k = dateKey(d);
      if (k) keys.add(k);
    }
  }
  if (keys.size === 0) {
    const k = dateKey(booking?.bookingDate);
    if (k) keys.add(k);
  }
  return [...keys].sort();
};

/// The booking's money as the invoice reads it (gst_invoice_pdf.dart):
/// final = total − discount.
export const bookingMoney = (booking) => {
  const total = Number(booking?.totalPrice) || 0;
  const discount = Number(booking?.discountAmount) || 0;
  return {
    total,
    discount,
    payable: Math.max(0, total - discount),
    advance: Number(booking?.advanceAmount) || 0,
  };
};

export const inr = (n) => {
  if (n == null || !Number.isFinite(Number(n))) return '—';
  const v = Math.round(Number(n));
  return `${v < 0 ? '−' : ''}₹${Math.abs(v).toLocaleString('en-IN')}`;
};

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/// 'Tue, 12 Jan 2027' for 'YYYY-MM-DD' (same on every server locale).
export const longDate = (key) => {
  const [y, m, d] = String(key).split('-').map(Number);
  if (!y || !m || !d) return String(key);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return `${DAYS[dt.getUTCDay()]}, ${d} ${MONTHS[m - 1]} ${y}`;
};

/// '7:30 AM' for 'HH:mm'.
export const shortTime = (hhmm) => {
  const [h, m] = String(hhmm || '').split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return '';
  return `${((h + 11) % 12) + 1}:${pad(m)} ${h < 12 ? 'AM' : 'PM'}`;
};

const str = (v, max = 300) => (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim().slice(0, max);
const money = (v) => {
  const n = Number(String(v ?? '').replace(/[^\d.]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};
const isObjectId = (v) => /^[a-f\d]{24}$/i.test(String(v || ''));
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/// The last 10 digits of a phone number ('' when shorter).
export const phoneKey = (v) => {
  const d = String(v ?? '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : '';
};

/// Indian mobile as 10 digits (+91 / 0 dropped); null when it isn't one.
export const cleanPhone = (v) => {
  let d = String(v ?? '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : null;
};

// ── The quote saved on the lead ───────────────────────────────────────────────

export const MAX_OPTIONS = 10;

/**
 * Cleans the quote the app sends from Quotes ("Save quote to lead"). Each
 * option is one way to book (a package, the programme, or add-ons only) with
 * its final amount and advance. Returns { quote } or { error }.
 */
/// The coupon on a quote option: { code, percent, amount } or null.
export const cleanCoupon = (c) => {
  const code = str(c?.code, 30).toUpperCase().replace(/\s+/g, '');
  const percent = Number(c?.percent);
  if (!code || !Number.isFinite(percent) || percent <= 0 || percent > 100) return null;
  return { code, percent: Math.round(percent * 100) / 100, amount: money(c?.amount) };
};

export const cleanQuote = (raw) => {
  const q = raw && typeof raw === 'object' ? raw : {};
  const options = [];
  const keys = new Set();
  for (const o of (Array.isArray(q.options) ? q.options : []).slice(0, MAX_OPTIONS)) {
    const key = str(o?.key, 60) || `o${options.length + 1}`;
    if (keys.has(key)) continue;
    const lines = (Array.isArray(o?.lines) ? o.lines : []).slice(0, 20).map((l) => ({
      packageId: isObjectId(l?.packageId) ? String(l.packageId) : '',
      service: str(l?.service, 120),
      event: str(l?.event, 60),
      date: DATE_RE.test(String(l?.date || '')) ? String(l.date) : '',
      amount: money(l?.amount),
      // the price before the coupon, kept only when it really was higher
      listAmount: money(l?.listAmount) > money(l?.amount) ? money(l?.listAmount) : null,
    }));
    const addons = (Array.isArray(o?.addons) ? o.addons : []).slice(0, 30)
      .map((a) => ({
        addonServiceId: isObjectId(a?.addonServiceId) ? String(a.addonServiceId) : '',
        service: str(a?.service, 120),
        amount: money(a?.amount),
        persons: Math.max(1, Math.min(50, Math.round(Number(a?.persons) || 1))),
      }))
      .filter((a) => a.service);
    const total = money(o?.total);
    const coupon = cleanCoupon(o?.coupon);
    if (!lines.length && !addons.length) continue;
    if (!(total > 0)) continue;
    keys.add(key);
    options.push({
      key,
      label: str(o?.label, 120) || lines.map((l) => l.service).filter(Boolean).join(' + ') || 'Add-on services',
      recommended: o?.recommended === true,
      lines,
      addons,
      travel: money(o?.travel),
      discount: money(o?.discount),
      coupon,
      total,
      advance: money(o?.advance),
    });
  }
  if (!options.length) return { error: 'The quote has no package with a price. Pick a package (with a price) and try again.' };
  return {
    quote: {
      no: str(q.no, 40),
      multi: q.multi === true,
      districtId: isObjectId(q.districtId) ? String(q.districtId) : '',
      district: str(q.district, 80),
      venue: str(q.venue, 200),
      options,
    },
  };
};

/// The option she picked ('' → the only / recommended one).
export const optionOf = (quote, key) => {
  const options = quote?.options || [];
  return options.find((o) => o.key === key) || null;
};

/// The option shown first: the recommended one, else the first.
export const defaultOption = (quote) => {
  const options = quote?.options || [];
  return options.find((o) => o.recommended) || options[0] || null;
};

/// Dates the quote names for an option, sorted ('' lines left out).
export const optionDates = (option) =>
  [...new Set((option?.lines || []).map((l) => l.date).filter(Boolean))].sort();

/**
 * What the bride is shown for an option (she cannot change it): each package
 * with its event and date, add-ons, travel, discount, the final amount and
 * the advance asked for. With [advancePaid] the balance is after her advance.
 */
export const optionSummary = (option, advancePaid = null) => {
  if (!option) return null;
  const packages = option.lines.map((l) => ({
    label: l.service || 'Package',
    detail: [l.event, l.date ? longDate(l.date) : 'Date to be confirmed'].filter(Boolean).join(' · '),
    amount: l.amount,
    was: l.listAmount != null && l.listAmount > l.amount ? l.listAmount : null,
  }));
  const addons = option.addons.map((a) => ({
    label: `${a.service}${a.persons > 1 ? ` × ${a.persons}` : ''}`,
    detail: '',
    amount: a.amount * a.persons,
  }));
  if (option.travel > 0) addons.push({ label: 'Travel', detail: '', amount: option.travel });
  const paid = advancePaid == null ? option.advance : advancePaid;
  return {
    optionLabel: option.label,
    packages,
    addons,
    discount: option.discount,
    coupon: option.coupon?.code ? option.coupon : null,
    finalAmount: option.total,
    advance: option.advance,
    balance: Math.max(0, option.total - (Number(paid) || 0)),
  };
};

// ── Cleaning what she sent ────────────────────────────────────────────────────

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const MAX_EVENTS = 10;

/// A real calendar day 'YYYY-MM-DD' within a year back and five years ahead.
const validDay = (s, now) => {
  if (!DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return false;
  const year = now.getUTCFullYear();
  return y >= year - 1 && y <= year + 5;
};

/// A link the client may give for her place: Google Maps / goo.gl short links
/// or any https link (shown to staff as text, never fetched).
const cleanUrl = (v) => {
  const s = str(v, 600);
  if (!s) return '';
  const m = s.match(/https?:\/\/\S+/i);
  return m ? m[0] : '';
};

/**
 * Validates a submission against the lead's [quote]. The first event (date,
 * ready time, place) is required; further events are optional ("Add another
 * date") but each one added must be complete. She must pick one of the quoted
 * options and give the advance she paid. Returns { answers, errors } — errors
 * maps field → message (empty = valid). The screenshot is checked by the
 * controller (it arrives as a file).
 */
export const cleanAnswers = (body, quote, { now = new Date() } = {}) => {
  const b = body || {};
  const errors = {};

  const brideName = str(b.brideName, 120);
  if (brideName.length < 2) errors.brideName = 'Please enter the bride\'s name.';

  const sent = (Array.isArray(b.events) ? b.events : []).slice(0, MAX_EVENTS);
  const events = [];
  const seen = new Set();
  sent.forEach((e, i) => {
    const date = str(e?.date, 10);
    const readyTime = str(e?.readyTime, 5);
    const place = str(e?.place, 300);
    const mapUrl = cleanUrl(e?.mapUrl);
    // An extra block left completely empty is just ignored.
    if (i > 0 && !date && !readyTime && !place && !mapUrl) return;
    if (!validDay(date, now)) errors[`events.${i}.date`] = 'Please choose the event date.';
    else if (seen.has(date)) errors[`events.${i}.date`] = 'This date is already added.';
    if (!TIME_RE.test(readyTime)) errors[`events.${i}.readyTime`] = 'Please choose the time you need to be ready.';
    if (place.length < 3) errors[`events.${i}.place`] = 'Please enter the place.';
    seen.add(date);
    events.push({ date, readyTime: TIME_RE.test(readyTime) ? readyTime : '', place, mapUrl });
  });
  if (!sent.length) {
    errors['events.0.date'] = 'Please choose the event date.';
    errors['events.0.readyTime'] = 'Please choose the time you need to be ready.';
    errors['events.0.place'] = 'Please enter the place.';
  }

  const option = optionOf(quote, str(b.optionKey, 60)) || ((quote?.options || []).length === 1 ? quote.options[0] : null);
  if (!option) errors.optionKey = 'Please choose the package you are booking.';

  const advancePaid = money(b.advancePaid);
  if (!(advancePaid > 0)) errors.advancePaid = 'Please enter the advance amount you paid.';
  else if (option && advancePaid > option.total) errors.advancePaid = 'The advance is more than the final amount. Please check.';

  const extraContact = cleanPhone(b.extraContact);
  if (!extraContact) errors.extraContact = 'Please enter a 10-digit mobile number.';
  const pincode = str(b.pincode, 6);
  if (!/^[1-9]\d{5}$/.test(pincode)) errors.pincode = 'Please enter a 6-digit PIN code.';
  const email = str(b.email, 120).toLowerCase();
  if (!EMAIL_RE.test(email)) errors.email = 'Please enter a valid email ID.';

  const yes = (v) => v === true || v === 'true' || v === 'on';
  const packageConfirmed = yes(b.packageConfirmed);
  if (!packageConfirmed) errors.packageConfirmed = 'Please confirm the package and amounts.';
  const accepted = yes(b.accepted);
  if (!accepted) errors.accepted = 'Please tick to confirm you have read the notes.';

  return {
    errors,
    option,
    answers: {
      brideName,
      events,
      optionKey: option?.key || '',
      outfit: str(b.outfit, 500),
      extraContact: extraContact || '',
      pincode,
      email,
      advancePaid,
      packageConfirmed,
      accepted,
    },
  };
};

// ── Checks shown to Sales ─────────────────────────────────────────────────────

/**
 * What Sales should look at (never blocks anything): an advance below what
 * the quote asked for, an event date the quote does not name, and — once the
 * booking exists — a booking final amount that differs from what she
 * confirmed.
 */
export const formCheck = (answers, option, booking = null) => {
  const items = [];
  const quoted = optionDates(option);
  const hers = (answers.events || []).map((e) => e.date).filter(Boolean).sort();
  if (quoted.length) {
    const off = hers.filter((d) => !quoted.includes(d));
    items.push({
      key: 'dates',
      label: 'Event dates',
      client: hers.map(longDate).join(', ') || '—',
      expected: quoted.map(longDate).join(', '),
      result: off.length ? 'mismatch' : 'ok',
    });
  }
  if (option) {
    items.push({
      key: 'advance',
      label: 'Advance paid',
      client: inr(answers.advancePaid),
      expected: option.advance > 0 ? inr(option.advance) : '—',
      result: option.advance > 0 && answers.advancePaid < option.advance ? 'mismatch' : 'ok',
    });
  }
  if (booking && option) {
    const m = bookingMoney(booking);
    items.push({
      key: 'amount',
      label: 'Final amount',
      client: inr(option.total),
      expected: inr(m.payable),
      result: Math.round(m.payable) === Math.round(option.total) ? 'ok' : 'mismatch',
    });
  }
  return {
    status: items.some((i) => i.result === 'mismatch') ? 'mismatch' : 'match',
    items,
    checkedAt: new Date(),
  };
};

// ── The pending booking ───────────────────────────────────────────────────────

/// Her ready times and places for the booking's internal remarks (ready times
/// are not put in the schedule — they drive artist planning, Sales set it).
export const staffNote = (answers, quoteNo = '', option = null) => {
  const lines = [`From the client's booking confirmation form${quoteNo ? ` (quote ${quoteNo})` : ''}:`];
  const c = option?.coupon;
  if (c?.code) lines.push(`• Coupon ${c.code} (${c.percent}% off the package${c.amount > 0 ? `, ${inr(c.amount)}` : ''}) — included in the discount`);
  for (const e of answers.events || []) {
    lines.push(`• ${longDate(e.date)} — ready by ${shortTime(e.readyTime)} at ${e.place}${e.mapUrl ? ` (${e.mapUrl})` : ''}`);
  }
  return lines.join('\n');
};

/**
 * The createBooking body for her submission: the option she picked (packages,
 * add-ons, travel) on HER dates, her details, and the lead's owner, phone and
 * district. A single package goes on the booking itself; a programme with
 * different packages becomes one package line per package, each on the dates
 * she gave for it (a date the quote names, else in quote order).
 */
export const bookingBody = ({ lead, quote, option, answers }) => {
  const dates = (answers.events || []).map((e) => e.date);
  const mapOf = Object.fromEntries((answers.events || []).map((e) => [e.date, e.mapUrl]));
  const first = answers.events?.[0] || {};

  const addons = option.addons.map((a) => ({
    addonServiceId: a.addonServiceId || undefined,
    service: a.service,
    amount: a.amount,
    persons: a.persons,
  }));
  if (option.travel > 0) addons.push({ service: 'Travel charge', amount: option.travel, persons: 1 });

  const body = {
    leadId: String(lead._id),
    salesPersonId: lead.assignedTo ? String(lead.assignedTo) : undefined,
    customerName: answers.brideName,
    phone: lead.phone,
    email: answers.email,
    secondaryContact: answers.extraContact,
    pincode: answers.pincode,
    address: first.place || '',
    mapUrl: first.mapUrl || '',
    outfitDetails: answers.outfit,
    districtId: quote.districtId || (lead.districtId ? String(lead.districtId) : undefined),
    regionId: lead.regionId ? String(lead.regionId) : undefined,
    district: quote.district || lead.district || undefined,
    region: lead.region || undefined,
    status: 'pending',
    selectedDates: dates,
    bookingDate: dates[0],
    addons,
    discountType: 'inr',
    internalRemarks: staffNote(answers, quote.no, option),
  };

  const withPackage = option.lines.filter((l) => l.packageId);
  const distinct = [...new Set(withPackage.map((l) => l.packageId))];
  if (distinct.length <= 1) {
    const l = withPackage[0] || option.lines[0];
    if (l?.packageId) body.packageId = l.packageId;
    body.service = l?.service || option.label;
    const extra = {};
    for (const d of dates.slice(1)) if (mapOf[d]) extra[d] = mapOf[d];
    if (Object.keys(extra).length) body.dateMaps = extra;
    return body;
  }

  // Programme with different packages: give each of her dates to a quote line.
  const lines = withPackage;
  const byLine = lines.map(() => []);
  const free = [];
  for (const d of dates) {
    const i = lines.findIndex((l) => l.date === d);
    if (i >= 0) byLine[i].push(d);
    else free.push(d);
  }
  for (const d of free) {
    const i = byLine.findIndex((ds) => ds.length === 0);
    byLine[i >= 0 ? i : byLine.length - 1].push(d);
  }
  body.bookingItems = lines
    .map((l, i) => ({
      packageId: l.packageId,
      service: l.service,
      selectedDates: byLine[i],
      totalPrice: l.amount,
      mapUrl: mapOf[byLine[i][0]] || '',
    }))
    .filter((it) => it.selectedDates.length);
  return body;
};
