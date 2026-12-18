import crypto from 'crypto';
import BookingForm from '../models/BookingForm.js';
import Coupon from '../models/Coupon.js';
import Booking from '../models/Booking.js';
import Lead from '../models/Lead.js';
import { createBooking } from './bookingController.js';
import { notify, NOTIFICATION_TYPES, getSalesLeadIds } from '../utils/notify.js';
import { TEAM_N_LOGO } from '../assets/teamNLogo.js';
import { deleteAdvanceProof, uploadAdvanceProof } from '../utils/advanceProofImages.js';
import {
  MAX_EVENTS,
  bookingBody,
  cleanAnswers,
  cleanQuote,
  defaultOption,
  formCheck,
  inr,
  optionDates,
  optionOf,
  optionSummary,
  phoneKey,
} from '../utils/bookingFormRules.js';

// The bride's one-time "Booking confirmation form" (see models/BookingForm.js).
// Staff:   POST /api/booking-form/quote                          save the quote on the lead (by phone)
//          GET  /api/booking-form/lead/:leadId                   the lead's form (Convert to booking popup)
//          POST /api/booking-form/lead/:leadId/link              return the link (counted as copied)
//          POST /api/booking-form/lead/:leadId/create-booking    try again when the booking could not be made
//          GET  /api/booking-form/booking/:bookingId             the form behind a booking (Manage booking card)
// Public:  GET  /api/booking-form/:token                         the form page
//          POST /api/booking-form/:token/submit                  one submission only (multipart: data + screenshot)
//          POST /api/booking-form/:token/track                   page opened (no personal data)

const isObjectId = (v) => /^[a-f\d]{24}$/i.test(String(v || ''));

const publicBase = (req) => {
  const env = (process.env.PUBLIC_API_URL || '').replace(/\/+$/, '');
  if (env) return env;
  return `${req.protocol}://${req.get('host')}`;
};

export const formUrl = (req, token) => `${publicBase(req)}/api/booking-form/${token}`;

const newToken = () => crypto.randomBytes(12).toString('base64url'); // 16 chars, unguessable

const serialize = (form, req) => {
  if (!form) return null;
  const f = form.toObject ? form.toObject() : form;
  return {
    id: String(f._id),
    leadId: String(f.lead),
    leadName: f.leadName || '',
    url: formUrl(req, f.token),
    status: f.status,
    quote: f.quote ?? null,
    createdAt: f.createdAt ?? null,
    linkCopiedAt: f.linkCopiedAt ?? null,
    linkCopyCount: f.linkCopyCount || 0,
    openedAt: f.openedAt ?? null,
    lastOpenedAt: f.lastOpenedAt ?? null,
    openCount: f.openCount || 0,
    answers: f.answers ?? null,
    check: f.check ?? null,
    bookingId: f.booking ? String(f.booking) : '',
    bookingNumber: f.bookingNumber || '',
    bookingCreatedAt: f.bookingCreatedAt ?? null,
    bookingError: f.bookingError || '',
  };
};

/// Leads whose phone or alternate number ends in these 10 digits.
/** "  Yadhu  TEST " → "yadhu test", for comparing a quote's name with a lead's. */
const nameKey = (v) => String(v ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

const leadsByPhone = async (key) => {
  const rx = new RegExp(`${key.split('').join('[^0-9]*')}[^0-9]*$`);
  const found = await Lead.find({ $or: [{ phone: { $regex: rx } }, { alternateNumber: { $regex: rx } }] })
    .select('name phone alternateNumber status assignedTo updatedAt')
    .sort({ updatedAt: -1 })
    .lean();
  return found.filter((l) => phoneKey(l.phone) === key || phoneKey(l.alternateNumber) === key);
};

// ── Staff ─────────────────────────────────────────────────────────────────────

// @route POST /api/booking-form/quote  (auth)   body: { phone, quote }
// "Save quote to lead" in Quotes: the quote is kept on the lead with this
// number, for the client's booking form. Replaces an earlier quote until she
// has submitted.
export const saveQuoteToLead = async (req, res) => {
  try {
    const key = phoneKey(req.body?.phone);
    if (!key) return res.status(400).json({ message: 'Enter the client\'s phone number in the quote first.' });
    const { quote, error } = cleanQuote(req.body?.quote);
    if (error) return res.status(400).json({ message: error });
    // A coupon must be one made in Services → Coupons, still active, at its %.
    const codes = [...new Set(quote.options.map((o) => o.coupon?.code).filter(Boolean))];
    if (codes.length) {
      const active = await Coupon.find({ code: { $in: codes }, status: 'active' }).select('code percent packageIds').lean();
      const byCode = new Map(active.map((c) => [c.code, c.percent]));
      const pkgsByCode = new Map(active.map((c) => [c.code, c.packageIds || []]));
      for (const o of quote.options) {
        if (!o.coupon) continue;
        if (!byCode.has(o.coupon.code)) {
          return res.status(400).json({ message: `Coupon ${o.coupon.code} is not active. Remove it from the quote or switch it on in Services → Coupons.` });
        }
        if (byCode.get(o.coupon.code) !== o.coupon.percent) {
          return res.status(400).json({ message: `Coupon ${o.coupon.code} is now ${byCode.get(o.coupon.code)}% off. Apply it again in the quote, then save.` });
        }
        // A coupon limited to some packages may only discount those packages.
        const allowed = pkgsByCode.get(o.coupon.code) || [];
        if (allowed.length) {
          const bad = (o.lines || []).find((l) => l.listAmount != null && l.listAmount > l.amount && !allowed.includes(String(l.packageId)));
          if (bad) {
            return res.status(400).json({ message: `Coupon ${o.coupon.code} is not valid for ${bad.service || 'one of the packages'}. Remove it from the quote or add the package to the coupon in Services → Coupons.` });
          }
        }
      }
    }

    // The number finds the lead; the name must agree, or staff confirm it.
    // (A number already on another client's lead — e.g. a test lead from
    // yesterday — must not silently take this client's quote.)
    const leads = await leadsByPhone(key);
    if (!leads.length) {
      return res.status(404).json({ message: 'No lead with this number yet. Tap "Create lead from this quote" first.' });
    }
    const wantId = String(req.body?.leadId || '');
    const wantName = nameKey(req.body?.name);
    const lead = (wantId && leads.find((l) => String(l._id) === wantId))
      || (wantName ? leads.find((l) => nameKey(l.name) === wantName) : leads[0]);
    if (!lead) {
      const other = leads[0];
      return res.status(409).json({
        code: 'LEAD_NAME_MISMATCH',
        leadId: String(other._id),
        leadName: other.name || '',
        message: `This number is already on ${other.name || 'another'}'s lead, not ${String(req.body?.name || '').trim()}. ` +
          'Check the phone number, or save the quote to that lead.',
      });
    }
    Object.assign(quote, { savedAt: new Date(), savedBy: req.user?._id ?? null, savedByName: req.user?.name || '' });

    let form = await BookingForm.findOne({ lead: lead._id });
    let created = false;
    if (form?.status === 'submitted') {
      return res.status(409).json({ message: 'The client already submitted her booking form for this lead. The quote can no longer change.' });
    }
    if (!form) {
      try {
        form = await BookingForm.create({
          token: newToken(),
          lead: lead._id,
          leadName: lead.name || '',
          phone: lead.phone || '',
          quote,
          createdBy: req.user?._id ?? null,
          createdByName: req.user?.name || '',
        });
        created = true;
      } catch (e) {
        if (e?.code !== 11000) throw e;
        // Two saves at once for this lead: update the other one's form. Any
        // other duplicate (e.g. the old one-form-per-booking unique index
        // "booking_1" left in the database) is not "already submitted".
        if (!(await BookingForm.exists({ lead: lead._id }))) {
          const index = Object.keys(e?.keyPattern || {}).join(', ') || 'unknown';
          return res.status(500).json({
            message: `The quote could not be saved: the database still has an old booking-form rule (${index}). ` +
              'Run scripts/fixBookingFormIndexes.js to remove it.',
          });
        }
        form = null;
      }
    }
    if (!created) {
      form = await BookingForm.findOneAndUpdate(
        { lead: lead._id, status: 'pending' },
        { $set: { quote, leadName: lead.name || '', phone: lead.phone || '' } },
        { new: true }
      );
      if (!form) return res.status(409).json({ message: 'The client already submitted her booking form for this lead.' });
    }
    return res.json({ leadId: String(lead._id), leadName: lead.name || '', form: serialize(form, req) });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

// @route GET /api/booking-form/lead/:leadId  (auth)
export const getLeadBookingForm = async (req, res) => {
  try {
    if (!isObjectId(req.params.leadId)) return res.status(400).json({ message: 'Invalid lead.' });
    const form = await BookingForm.findOne({ lead: req.params.leadId });
    return res.json({ form: serialize(form, req) });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

// @route POST /api/booking-form/lead/:leadId/link  (auth)
// The link to send the client; each call counts as "link copied".
export const getLeadBookingFormLink = async (req, res) => {
  try {
    if (!isObjectId(req.params.leadId)) return res.status(400).json({ message: 'Invalid lead.' });
    const form = await BookingForm.findOneAndUpdate(
      { lead: req.params.leadId, 'quote.options.0': { $exists: true } },
      { $set: { linkCopiedAt: new Date() }, $inc: { linkCopyCount: 1 } },
      { new: true }
    );
    if (!form) {
      return res.status(400).json({ message: 'Save her quote to this lead first (Quotes → "Save quote to lead").' });
    }
    return res.json({ url: formUrl(req, form.token), form: serialize(form, req) });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

// @route POST /api/booking-form/lead/:leadId/create-booking  (auth)
// Her form was submitted but the booking could not be made (e.g. a booking
// already exists for her number on that date): try again, allowing it.
export const retryFormBooking = async (req, res) => {
  try {
    if (!isObjectId(req.params.leadId)) return res.status(400).json({ message: 'Invalid lead.' });
    const form = await BookingForm.findOne({ lead: req.params.leadId });
    if (!form || form.status !== 'submitted' || !form.answers) {
      return res.status(409).json({ message: 'The client has not submitted the form yet.' });
    }
    if (form.booking) return res.json({ form: serialize(form, req) });
    const done = await makeBooking(form, { allowDuplicate: true });
    if (!done.ok) return res.status(409).json({ message: done.error, form: serialize(done.form, req) });
    return res.json({ form: serialize(done.form, req) });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

// @route GET /api/booking-form/booking/:bookingId  (auth)
export const getBookingFormForBooking = async (req, res) => {
  try {
    if (!isObjectId(req.params.bookingId)) return res.status(400).json({ message: 'Invalid booking.' });
    const form = await BookingForm.findOne({ booking: req.params.bookingId });
    return res.json({ form: serialize(form, req) });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

// ── The pending booking ───────────────────────────────────────────────────────

// Kept on an object so tests can swap it out (the real one needs the database).
export const bookingCreator = { create: createBooking };

/// Runs a controller with an in-memory response; resolves { status, body }.
const runController = (handler, req) =>
  new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      set() { return this; },
      json(b) { resolve({ status: this.statusCode, body: b }); return this; },
      send(b) { resolve({ status: this.statusCode, body: b }); return this; },
    };
    Promise.resolve(handler(req, res)).catch(reject);
  });

/**
 * Creates the pending booking for a submitted form through the normal
 * createBooking (same customer record, lead conversion, notifications and
 * Accounts' advance list). Saves the outcome on the form.
 * Returns { ok, form, booking?, error? }.
 */
export const makeBooking = async (form, { allowDuplicate = false } = {}) => {
  const answers = form.answers?.toObject ? form.answers.toObject() : form.answers;
  const quote = form.quote?.toObject ? form.quote.toObject() : form.quote;
  const option = optionOf(quote, answers.optionKey);
  const lead = await Lead.findById(form.lead).lean();
  let error = '';
  let booking = null;
  if (!lead) error = 'The lead was deleted.';
  else if (!option) error = 'The package she chose is no longer in the quote.';
  else {
    const body = bookingBody({ lead, quote, option, answers });
    if (allowDuplicate) body.allowDuplicate = true;
    const out = await runController(bookingCreator.create, {
      body,
      user: undefined,
      headers: {},
      protocol: 'https',
      get: () => '',
      bookingForm: {
        formId: form._id,
        advanceAmount: answers.advancePaid,
        payable: option.total,
        proofUrl: answers.advanceProofUrl,
        proofPublicId: answers.advanceProofPublicId,
      },
    });
    if (out.status === 201 && out.body?._id) booking = out.body;
    else error = String(out.body?.message || 'The booking could not be created.');
  }
  const set = booking
    ? {
        booking: booking._id,
        bookingNumber: booking.bookingNumber || '',
        bookingCreatedAt: new Date(),
        bookingError: '',
        check: formCheck(answers, option, booking),
      }
    : { bookingError: error };
  const saved = await BookingForm.findByIdAndUpdate(form._id, { $set: set }, { new: true });
  return { ok: Boolean(booking), form: saved, booking, error, lead, option };
};

const notifySales = async ({ form, lead, option, booking, error }) => {
  try {
    const answers = form.answers;
    const check = form.check;
    const mismatch = check?.status === 'mismatch';
    const owner = lead?.assignedTo ? [lead.assignedTo] : [];
    // A clean submission tells the lead's salesperson; a booking that could not
    // be made, or something to check, tells the Sales leaders too.
    const recipients = error || mismatch ? [...owner, ...(await getSalesLeadIds())] : owner;
    const issues = (check?.items || []).filter((i) => i.result === 'mismatch')
      .map((i) => `${i.label}: she gave ${i.client}, expected ${i.expected}`);
    await notify({
      recipients,
      type: NOTIFICATION_TYPES.BOOKING_FORM_SUBMITTED,
      title: error
        ? 'Booking form: booking not created'
        : mismatch
          ? 'Booking form: please check'
          : 'New booking from the client\'s form',
      body: error
        ? `${answers.brideName} submitted her booking form, but the booking could not be made: ${error} Open the lead to try again.`
        : `${answers.brideName} booked ${option?.label || ''} (${inr(option?.total)}), advance ${inr(answers.advancePaid)} with screenshot. ` +
          `Booking #${booking?.bookingNumber || ''} is pending — please check and confirm.` +
          (issues.length ? ` Check: ${issues.join('; ')}.` : ''),
      bookingId: booking?._id ?? null,
      leadId: lead?._id ?? form.lead ?? null,
      ...(booking ? { link: `/booking/manage/${booking._id}` } : {}),
    });
  } catch (e) {
    console.error('booking form notify failed:', e.message);
  }
};

// ── Public ────────────────────────────────────────────────────────────────────

const notFound = (res, text) =>
  res.status(404).send(pageShell('Link not found', messageCard('Link not found', text)));

// @route GET /api/booking-form/:token  (public)
export const getBookingFormPage = async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.set('X-Robots-Tag', 'noindex, nofollow');
    const form = await BookingForm.findOne({ token: req.params.token }).lean();
    if (!form) return notFound(res, 'This link is not valid. Please contact your Team N Makeovers coordinator.');
    if (form.status === 'submitted') return res.send(pageShell('Details received', submittedCard(form)));
    if (!form.quote?.options?.length) {
      return notFound(res, 'This form is not ready yet. Please contact your Team N Makeovers coordinator.');
    }
    return res.send(renderForm(form));
  } catch (error) {
    return res.status(500).send(pageShell('Something went wrong', messageCard('Something went wrong',
      'Please try again in a minute.')));
  }
};

/// The form fields: multipart sends them as one JSON text field `data`.
const readData = (body) => {
  if (typeof body?.data === 'string') {
    try {
      return JSON.parse(body.data);
    } catch {
      return {};
    }
  }
  return body || {};
};

// @route POST /api/booking-form/:token/submit  (public)  multipart: data (JSON) + screenshot (image)
export const submitBookingForm = async (req, res) => {
  try {
    const form = await BookingForm.findOne({ token: req.params.token }).lean();
    if (!form) return res.status(404).json({ message: 'This link is not valid.' });
    if (form.status === 'submitted') {
      return res.status(409).json({ message: 'These details were already submitted.' });
    }
    if (!form.quote?.options?.length) return res.status(409).json({ message: 'This form is not ready yet.' });

    const { answers, errors, option } = cleanAnswers(readData(req.body), form.quote);
    if (req.uploadError) errors.advanceProof = req.uploadError;
    else if (!req.file?.buffer?.length) errors.advanceProof = 'Please upload the payment screenshot.';
    if (Object.keys(errors).length) {
      return res.status(422).json({ message: 'Please check the highlighted fields.', errors });
    }

    let proof;
    try {
      proof = await uploadAdvanceProof(req.file.buffer);
    } catch (e) {
      console.error('advance proof upload failed:', e.message);
      return res.status(502).json({ message: 'Could not upload the screenshot. Please try again.' });
    }
    answers.advanceProofUrl = proof.url;
    answers.advanceProofPublicId = proof.publicId;
    answers.submittedAt = new Date();
    answers.ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim().slice(0, 64);
    answers.userAgent = String(req.headers['user-agent'] || '').slice(0, 300);
    // The package and amounts she confirmed, exactly as shown to her.
    answers.confirmedSummary = optionSummary(option, answers.advancePaid);

    // Only a pending form can be submitted — two taps (or two phones) at once
    // still give exactly one submission.
    const saved = await BookingForm.findOneAndUpdate(
      { _id: form._id, status: 'pending' },
      { $set: { status: 'submitted', answers, check: formCheck(answers, option) } },
      { new: true }
    );
    if (!saved) {
      await deleteAdvanceProof(proof.publicId);
      return res.status(409).json({ message: 'These details were already submitted.' });
    }

    const done = await makeBooking(saved);
    await notifySales(done.ok ? done : { ...done, form: done.form || saved });
    return res.json({ ok: true });
  } catch (error) {
    return res.status(500).json({ message: 'Could not save. Please try again.' });
  }
};

// @route POST /api/booking-form/:token/track  (public)  body: { event: 'open' }
export const trackBookingForm = async (req, res) => {
  try {
    if (String(req.body?.event || '') !== 'open') return res.status(400).json({ message: 'Unknown event' });
    const now = new Date();
    const pending = { token: req.params.token, status: 'pending' };
    await BookingForm.updateOne({ ...pending, openedAt: null }, { $set: { openedAt: now } });
    const r = await BookingForm.updateOne(pending, { $set: { lastOpenedAt: now }, $inc: { openCount: 1 } });
    return res.json({ ok: r.matchedCount > 0 });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

// ── HTML ──────────────────────────────────────────────────────────────────────

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const BRAND = '#7A1220';
const BRAND_DK = '#4A0B14';
const GOLD = '#C9A66B';

export function pageShell(title, inner) {
  return `<!doctype html><html lang="en"><head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/>
<meta name="theme-color" content="${BRAND}"/>
<meta name="robots" content="noindex,nofollow"/>
<title>${esc(title)} · Team N Makeovers</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Playfair+Display:wght@600;700&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
:root{--brand:${BRAND};--brand-dk:${BRAND_DK};--gold:${GOLD};--ink:#2a1d20;--muted:#85777b;--line:#ebe1e3;--soft:#fbf3f4;--bg:#f7f2ef;--ok:#1f7a4d;--err:#b3261e}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;background:var(--bg);color:var(--ink);line-height:1.5}
h1,h2,.serif{font-family:'Playfair Display',Georgia,'Times New Roman',serif}
.hero{position:relative;background:radial-gradient(120% 90% at 50% 0%,#9a1a2c 0%,var(--brand) 45%,var(--brand-dk) 100%);color:#fff;text-align:center;padding:30px 20px 80px;overflow:hidden}
.hero:after{content:'';position:absolute;inset:auto -20% -60px;height:120px;background:var(--bg);border-radius:50% 50% 0 0/100% 100% 0 0}
.logo{width:84px;height:84px;margin:0 auto 12px;background:#fff;border-radius:50%;padding:6px;box-shadow:0 10px 30px rgba(0,0,0,.28),0 0 0 4px rgba(201,166,107,.45)}
.logo img{width:100%;height:100%;object-fit:contain;border-radius:50%;display:block}
.eyebrow{display:inline-block;font-size:11px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:var(--gold);margin-bottom:6px}
.hero h1{margin:0;font-size:clamp(24px,6vw,34px);line-height:1.15}
.hero p{margin:10px auto 0;max-width:460px;font-size:14.5px;opacity:.92}
.wrap{max-width:640px;margin:-56px auto 0;padding:0 16px 56px;position:relative;z-index:1}
.card{background:#fff;border-radius:18px;padding:20px 18px;margin-top:14px;border:1px solid var(--line);box-shadow:0 2px 10px rgba(74,11,20,.05)}
.card h2{margin:0 0 4px;font-size:19px;color:var(--ink)}
.card .sub{margin:0 0 14px;font-size:13px;color:var(--muted)}
.field{margin-top:14px}
.field:first-of-type{margin-top:0}
label.lb{display:block;font-size:14px;font-weight:600;margin-bottom:6px}
label.lb small{font-weight:500;color:var(--muted)}
input[type=text],input[type=tel],input[type=email],input[type=time],input[type=date],input[type=url],select,textarea{width:100%;font:inherit;font-size:16px;color:var(--ink);background:#fff;border:1.5px solid var(--line);border-radius:12px;padding:12px 13px;outline:none;transition:border-color .2s,box-shadow .2s;-webkit-appearance:none;appearance:none}
select{background-image:linear-gradient(45deg,transparent 50%,var(--muted) 50%),linear-gradient(135deg,var(--muted) 50%,transparent 50%);background-position:calc(100% - 18px) 52%,calc(100% - 13px) 52%;background-size:5px 5px;background-repeat:no-repeat;padding-right:34px}
textarea{min-height:76px;resize:vertical}
input:focus,select:focus,textarea:focus{border-color:var(--brand);box-shadow:0 0 0 3px rgba(122,18,32,.12)}
.money{position:relative}
.money span{position:absolute;left:13px;top:50%;transform:translateY(-50%);color:var(--muted);font-weight:600}
.money input{padding-left:30px}
.row2{display:grid;grid-template-columns:1fr 1fr;gap:12px}
@media(max-width:420px){.row2{grid-template-columns:1fr}}
.event{border:1px solid var(--line);border-radius:14px;padding:14px;margin-top:12px;background:var(--soft)}
.event:first-of-type{margin-top:0}
.event .when{display:flex;align-items:center;gap:8px;font-weight:700;color:var(--brand);margin-bottom:10px;font-size:14.5px}
.event .when i{font-style:normal;display:inline-grid;place-items:center;width:24px;height:24px;border-radius:50%;background:var(--brand);color:#fff;font-size:12px}
.locbtn{margin-top:8px;display:inline-flex;align-items:center;gap:6px;font:inherit;font-size:13.5px;font-weight:600;color:var(--brand);background:#fff;border:1.5px solid var(--line);border-radius:999px;padding:7px 12px;cursor:pointer}
.when{display:flex;align-items:center;gap:8px}
.rm{margin-left:auto;font:inherit;font-size:13px;font-weight:600;color:var(--brand);background:none;border:0;padding:4px 6px;cursor:pointer}
.addbtn{display:block;width:100%;margin:4px 0 14px;font:inherit;font-size:14.5px;font-weight:600;color:var(--brand);background:#fff;border:1.5px dashed var(--brand);border-radius:12px;padding:12px;cursor:pointer}
.summary{border:1.5px solid var(--line);border-radius:12px;padding:4px 14px;margin-bottom:12px}
s{color:#9b8f8a;font-weight:500;text-decoration-thickness:1.5px;margin-right:4px}
.cpn{display:inline-block;margin-top:4px;padding:2px 8px;border-radius:999px;background:#e9f6ee;color:#1d7a46!important;font-weight:600}
.srow{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;padding:10px 0;border-top:1px dashed var(--line);font-size:14.5px}
.srow:first-child{border-top:0}
.srow small{display:block;color:var(--muted);font-size:12.5px;margin-top:2px}
.srow b{white-space:nowrap}
.srow.total{border-top:1.5px solid var(--line);font-weight:700;color:var(--brand)}
.srow.paid{color:#1e7a46}
.srow.bal{font-weight:700}
.opt{border:1.5px solid var(--line);border-radius:14px;margin-top:10px;overflow:hidden}
.opt:first-child{margin-top:0}
.opt.on{border-color:var(--brand);box-shadow:0 0 0 3px rgba(122,18,32,.08)}
.opt-head{display:flex;align-items:center;gap:10px;padding:12px 14px;cursor:pointer;font-size:15px}
.opt-head input{width:20px;height:20px;margin:0;accent-color:var(--brand);flex:none}
.opt-name{flex:1;font-weight:600}
.opt-name em{font-style:normal;font-size:11px;font-weight:700;color:#fff;background:var(--gold);border-radius:999px;padding:2px 8px;margin-left:6px;vertical-align:middle}
.opt .summary{margin:0 12px 12px;display:none}
.opt.on .summary{display:block}
.opt:only-child .summary{display:block;margin:12px}
.hint{font-size:13px;color:var(--muted);margin-top:6px}
.upload{display:block;border:1.5px dashed var(--brand);border-radius:12px;padding:14px;text-align:center;color:var(--brand);font-weight:600;font-size:14.5px;cursor:pointer;background:#fff}
.upload input{display:none}
.preview{display:none;max-width:100%;max-height:260px;margin:10px auto 0;border-radius:10px;border:1px solid var(--line)}
.field.bad .upload{border-color:var(--err)}
.err{display:none;color:var(--err);font-size:12.5px;margin-top:5px}
.field.bad input,.field.bad select,.field.bad textarea{border-color:var(--err)}
.field.bad .err{display:block}
.note{background:#fff8ec;border:1px solid #f0dfbf;border-radius:14px;padding:13px 14px;font-size:13.5px;color:#5b4520}
.note p{margin:0}
.note p+p{margin-top:6px}
.tick{display:flex;gap:10px;align-items:flex-start;margin-top:12px;font-size:14px;cursor:pointer}
.tick input{width:22px;height:22px;flex:none;margin:0;accent-color:var(--brand)}
.btn{display:block;width:100%;margin-top:18px;font:inherit;font-size:16px;font-weight:700;color:#fff;background:linear-gradient(135deg,var(--brand),var(--brand-dk));border:none;border-radius:14px;padding:15px;cursor:pointer;box-shadow:0 10px 24px rgba(122,18,32,.25)}
.btn[disabled]{opacity:.6;cursor:default}
.formerr{display:none;margin-top:12px;color:var(--err);font-size:13.5px;text-align:center}
.center{text-align:center}
.center .big{font-size:44px;line-height:1;margin-bottom:8px}
.foot{text-align:center;font-size:12px;color:var(--muted);margin-top:22px}
</style></head><body>
<div class="hero">
  <div class="logo"><img src="${TEAM_N_LOGO}" alt="Team N Makeovers"></div>
  <div class="eyebrow">Team N Makeovers</div>
  <h1>${esc(title)}</h1>
</div>
<div class="wrap">${inner}
<div class="foot">Team N Makeovers · Your details are used only for your booking.</div>
</div>
</body></html>`;
}

const messageCard = (title, text) =>
  `<div class="card center"><div class="big">🔗</div><h2>${esc(title)}</h2><p class="sub" style="margin:6px 0 0">${esc(text)}</p></div>`;

const submittedCard = (form) => {
  const at = form.answers?.submittedAt
    ? new Date(form.answers.submittedAt).toLocaleString('en-IN', {
        day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata',
      })
    : '';
  return `<div class="card center"><div class="big">💐</div><h2>Thank you!</h2>
<p class="sub" style="margin:6px 0 0">Your booking confirmation details were received${at ? ` on ${esc(at)}` : ''}.<br>
This form can be submitted only once. To change anything, please contact your Team N Makeovers coordinator.</p></div>`;
};

function eventBlock(i, date, required) {
  return `<div class="event" data-i="${i}">
  <div class="when"><i>${i + 1}</i><span>${required ? 'Event date' : 'Another date'}</span>${
    required ? '' : '<button type="button" class="rm" data-rm aria-label="Remove this date">✕ Remove</button>'}</div>
  <div class="field" data-f="events.${i}.date"><label class="lb">Date of the event</label>
    <input type="date" name="date" value="${esc(date || '')}"><div class="err"></div></div>
  <div class="field" data-f="events.${i}.readyTime"><label class="lb">By what time do you need to be ready?</label>
    <input type="time" name="readyTime"><div class="err"></div></div>
  <div class="field" data-f="events.${i}.place"><label class="lb">Place <small>(venue name and address)</small></label>
    <textarea name="place" rows="2" maxlength="300" placeholder="e.g. Grand Hall, MG Road, Kochi"></textarea><div class="err"></div></div>
  <div class="field"><label class="lb">Google Maps location <small>(paste the link)</small></label>
    <input type="url" name="mapUrl" inputmode="url" placeholder="https://maps.app.goo.gl/…">
    <button type="button" class="locbtn" data-loc>📍 Use my current location</button></div>
</div>`;
}

/// "₹45,000", or "<s>₹50,000</s> ₹45,000" when a coupon brought it down.
const priceHtml = (amount, was = null) =>
  amount == null ? '' : `${was != null && was > amount ? `<s>${esc(inr(was))}</s> ` : ''}${esc(inr(amount))}`;

function summaryRows(s) {
  const row = (label, detail, amount, cls = '', was = null, extra = '') =>
    `<div class="srow ${cls}"><div><b>${esc(label)}</b>${detail ? `<small>${esc(detail)}</small>` : ''}${extra}</div><span>${priceHtml(amount, was)}</span></div>`;
  const c = s.coupon;
  const badge = c?.code
    ? `<small class="cpn">Coupon ${esc(c.code)} · ${esc(String(c.percent))}% off${c.amount > 0 ? ` · you save ${esc(inr(c.amount))}` : ''}</small>`
    : '';
  return [
    ...s.packages.map((p, i) => row(p.label, p.detail, p.amount, '', p.was, i === 0 ? badge : '')),
    ...s.addons.map((a) => row(a.label, '', a.amount)),
    s.discount > 0 ? row('Discount', '', -s.discount) : '',
    row('Final amount', '', s.finalAmount, 'total'),
    s.advance > 0 ? row('Advance to pay', 'as in your quote', s.advance, 'paid') : '',
  ].join('');
}

function optionBlock(o, picked, several) {
  const s = optionSummary(o);
  const head = several
    ? `<label class="opt-head"><input type="radio" name="optionKey" value="${esc(o.key)}"${picked ? ' checked' : ''}>
  <span class="opt-name">${esc(o.label)}${o.recommended ? ' <em>Recommended</em>' : ''}</span><b>${priceHtml(o.total, o.coupon?.amount > 0 ? o.total + o.coupon.amount : null)}</b></label>`
    : `<input type="hidden" name="optionKey" value="${esc(o.key)}">`;
  return `<div class="opt${picked ? ' on' : ''}" data-opt="${esc(o.key)}" data-total="${o.total}" data-adv="${o.advance}" data-dates="${esc(optionDates(o).join(','))}">
  ${head}
  <div class="summary">${summaryRows(s)}</div>
</div>`;
}

function renderForm(form) {
  const quote = form.quote;
  const first = defaultOption(quote);
  const several = quote.options.length > 1;
  const firstDate = optionDates(first)[0] || '';

  const inner = `
<form id="f" novalidate>
<div class="card">
  <h2>Bride details</h2>
  <p class="sub">You are just a few steps away from confirming your slot. Please fill this once — it cannot be edited after you submit.</p>
  <div class="field" data-f="brideName"><label class="lb">Bride name</label>
    <input type="text" name="brideName" maxlength="120" autocomplete="name" placeholder="Enter the bride's full name"><div class="err"></div></div>
</div>

<div class="card">
  <h2>Your package</h2>
  <p class="sub">${several
    ? 'Choose the package you are booking. The amounts are as quoted to you.'
    : 'Please check the package and amounts we agreed.'} If anything is wrong, contact your Team N coordinator before submitting.</p>
  <div class="field" data-f="optionKey">
    <div id="opts">${quote.options.map((o) => optionBlock(o, o.key === first.key, several)).join('')}</div>
    <div class="err"></div>
  </div>
  <div class="field" data-f="packageConfirmed">
    <label class="tick"><input type="checkbox" name="packageConfirmed"><span>The package and amounts shown above are correct.</span></label>
    <div class="err"></div>
  </div>
</div>

<div class="card">
  <h2>Your event</h2>
  <p class="sub">Please fill the date, time and place. Booked for more than one day? Tap “Add another date”.</p>
  <div id="events">${eventBlock(0, firstDate, true)}</div>
  <button type="button" class="addbtn" id="add">＋ Add another date</button>
  <div class="field"><label class="lb">Outfit <small>(optional)</small></label>
    <textarea name="outfit" rows="2" maxlength="500" placeholder="e.g. Red Kanjivaram saree"></textarea></div>
</div>

<div class="card">
  <h2>Advance payment</h2>
  <p class="sub">Enter the advance you paid and upload the payment screenshot.</p>
  <div class="field" data-f="advancePaid"><label class="lb">Advance amount you paid</label>
    <div class="money"><span>₹</span><input type="text" name="advancePaid" inputmode="numeric" maxlength="9" placeholder="0"></div>
    <div class="hint" id="balance"></div><div class="err"></div></div>
  <div class="field" data-f="advanceProof"><label class="lb">Payment screenshot</label>
    <label class="upload" id="upl"><input type="file" name="screenshot" accept="image/*"><span id="uplText">📎 Tap to upload the screenshot</span></label>
    <img id="preview" class="preview" alt="">
    <div class="err"></div></div>
</div>

<div class="card">
  <h2>Contact</h2>
  <div class="field" data-f="extraContact"><label class="lb">Extra contact number <small>(parent's number)</small></label>
    <input type="tel" name="extraContact" inputmode="tel" maxlength="16" placeholder="10-digit mobile"><div class="err"></div></div>
  <div class="row2">
    <div class="field" data-f="pincode"><label class="lb">PIN code <small>(of the event place)</small></label>
      <input type="text" name="pincode" inputmode="numeric" maxlength="6"><div class="err"></div></div>
    <div class="field" data-f="email"><label class="lb">Gmail ID</label>
      <input type="email" name="email" inputmode="email" autocomplete="email" maxlength="120" placeholder="name@gmail.com"><div class="err"></div></div>
  </div>
</div>

<div class="card">
  <div class="note">
    <p><b>NB:</b> The advance payment is not refundable.</p>
    <p>For add-on services (extra looks), please check our availability first. Add-ons have additional charges.</p>
  </div>
  <div class="field" data-f="accepted">
    <label class="tick"><input type="checkbox" name="accepted"><span>I have read and agree to the notes above, and the details I entered are correct.</span></label>
    <div class="err"></div>
  </div>
  <button class="btn" type="submit" id="go">Submit details</button>
  <div class="formerr" id="formerr"></div>
</div>
</form>
<template id="tpl">${eventBlock(1, '', false)}</template>`;

  const script = `<script>
(function(){
  var TOKEN=${JSON.stringify(form.token)},MAX=${MAX_EVENTS},MAXB=8*1024*1024;
  var f=document.getElementById('f'),box=document.getElementById('events'),add=document.getElementById('add');
  try{fetch('/api/booking-form/'+TOKEN+'/track',{method:'POST',keepalive:true,headers:{'Content-Type':'application/json'},body:JSON.stringify({event:'open'})}).catch(function(){});}catch(e){}
  function inr(n){return '₹'+Math.round(n).toLocaleString('en-IN');}
  function current(){var o=f.querySelector('input[name=optionKey]:checked')||f.querySelector('input[name=optionKey]');return o?f.querySelector('[data-opt="'+o.value+'"]'):null;}
  var adv=f.querySelector('[name=advancePaid]'),bal=document.getElementById('balance');
  function balance(){
    var o=current();if(!o){bal.textContent='';return;}
    var paid=Number(String(adv.value).replace(/[^\\d.]/g,''))||0,total=Number(o.getAttribute('data-total'))||0,ask=Number(o.getAttribute('data-adv'))||0;
    bal.textContent=paid>0?'Balance to pay after this advance: '+inr(Math.max(0,total-paid)):(ask>0?'Advance as in your quote: '+inr(ask):'');
  }
  adv.addEventListener('input',balance);
  Array.prototype.forEach.call(f.querySelectorAll('input[name=optionKey][type=radio]'),function(r){
    r.addEventListener('change',function(){
      Array.prototype.forEach.call(f.querySelectorAll('.opt'),function(o){o.classList.toggle('on',o.getAttribute('data-opt')===r.value);});
      var d=(current().getAttribute('data-dates')||'').split(',')[0],first=box.querySelector('input[name=date]');
      if(d&&first&&!first.value)first.value=d;
      balance();
    });
  });
  balance();
  var file=f.querySelector('[name=screenshot]'),prev=document.getElementById('preview'),uplText=document.getElementById('uplText');
  file.addEventListener('change',function(){
    var x=file.files&&file.files[0];
    if(!x){prev.style.display='none';uplText.textContent='📎 Tap to upload the screenshot';return;}
    uplText.textContent='✓ '+x.name+' — tap to change';
    try{prev.src=URL.createObjectURL(x);prev.style.display='block';}catch(e){}
  });
  function renumber(){
    Array.prototype.forEach.call(box.querySelectorAll('.event'),function(ev,i){
      ev.setAttribute('data-i',i);ev.querySelector('.when i').textContent=i+1;
      Array.prototype.forEach.call(ev.querySelectorAll('[data-f]'),function(fl){fl.setAttribute('data-f',fl.getAttribute('data-f').replace(/^events\\.\\d+\\./,'events.'+i+'.'));});
    });
    add.style.display=box.querySelectorAll('.event').length>=MAX?'none':'block';
  }
  function wire(ev){
    var loc=ev.querySelector('[data-loc]');
    loc.addEventListener('click',function(){
      var input=ev.querySelector('input[name=mapUrl]');
      if(!navigator.geolocation){alert('Location is not available on this phone. Please paste the Google Maps link.');return;}
      loc.textContent='Finding your location…';
      navigator.geolocation.getCurrentPosition(function(p){
        input.value='https://www.google.com/maps?q='+p.coords.latitude.toFixed(6)+','+p.coords.longitude.toFixed(6);
        loc.textContent='📍 Location added';
      },function(){loc.textContent='📍 Use my current location';alert('Could not get your location. Please paste the Google Maps link.');},{enableHighAccuracy:true,timeout:15000});
    });
    var rm=ev.querySelector('[data-rm]');
    if(rm)rm.addEventListener('click',function(){ev.parentNode.removeChild(ev);renumber();});
  }
  wire(box.querySelector('.event'));
  add.addEventListener('click',function(){
    var tmp=document.createElement('div');tmp.innerHTML=document.getElementById('tpl').innerHTML.trim();
    var ev=tmp.firstChild;box.appendChild(ev);wire(ev);renumber();
    ev.querySelector('input[name=date]').focus();
  });
  function clearErrors(){Array.prototype.forEach.call(f.querySelectorAll('.field.bad'),function(el){el.classList.remove('bad');});}
  function showErrors(errs){
    var first=null;
    Object.keys(errs).forEach(function(k){
      var el=f.querySelector('[data-f="'+k+'"]');
      if(!el)return;
      el.classList.add('bad');
      el.querySelector('.err').textContent=errs[k];
      if(!first)first=el;
    });
    if(first)first.scrollIntoView({behavior:'smooth',block:'center'});
  }
  function val(n,root){var el=(root||f).querySelector('[name='+n+']');return el?el.value:'';}
  function checked(n){return f.querySelector('[name='+n+']').checked;}
  f.addEventListener('submit',function(e){
    e.preventDefault();
    clearErrors();
    var fe=document.getElementById('formerr');fe.style.display='none';
    var x=file.files&&file.files[0];
    if(x&&x.size>MAXB){showErrors({advanceProof:'This picture is too large (over 8 MB). Please upload a screenshot.'});return;}
    var events=Array.prototype.map.call(box.querySelectorAll('.event'),function(ev){
      return{date:val('date',ev),readyTime:val('readyTime',ev),place:val('place',ev),mapUrl:val('mapUrl',ev)};
    });
    var o=current();
    var data={brideName:val('brideName'),events:events,optionKey:o?o.getAttribute('data-opt'):'',outfit:val('outfit'),
      advancePaid:val('advancePaid'),extraContact:val('extraContact'),pincode:val('pincode'),email:val('email'),
      packageConfirmed:checked('packageConfirmed'),accepted:checked('accepted')};
    var fd=new FormData();fd.append('data',JSON.stringify(data));if(x)fd.append('screenshot',x);
    var go=document.getElementById('go');go.disabled=true;go.textContent='Submitting…';
    fetch('/api/booking-form/'+TOKEN+'/submit',{method:'POST',body:fd})
      .then(function(r){return r.json().then(function(j){return{s:r.status,j:j};});})
      .then(function(res){
        if(res.s===200||res.s===409){location.reload();return;}
        go.disabled=false;go.textContent='Submit details';
        if(res.j&&res.j.errors){showErrors(res.j.errors);}
        fe.textContent=(res.j&&res.j.message)||'Could not submit. Please try again.';fe.style.display='block';
      })
      .catch(function(){go.disabled=false;go.textContent='Submit details';fe.textContent='No internet? Please try again.';fe.style.display='block';});
  });
})();
</script>`;

  return pageShell('Booking Confirmation', inner + script);
}
