// CELEBRITIES AND VENDORS — the rules (pure; tests/marketingContacts.test.js).
//
// Portfolio Management keeps two lists the shoots draw on: the celebrities the team works with (models/MarketingCelebrity.js) and the
// vendors it hires (models/MarketingVendor.js). A shoot names them (MarketingShoot.celebrityIds / vendors) and everything else — a
// celebrity's shoots and portfolio, a vendor's jobs and what was agreed with them — is read from the shoots, never typed twice.

import mongoose from 'mongoose';
import { CELEBRITY_PROFESSIONS, CELEBRITY_STATUSES, INTERACTION_KINDS, TALENT_KINDS } from '../models/MarketingCelebrity.js';
import { VENDOR_TYPES, RATE_UNITS } from '../models/MarketingVendor.js';

export { CELEBRITY_PROFESSIONS, CELEBRITY_STATUSES, INTERACTION_KINDS, VENDOR_TYPES, RATE_UNITS };

export const PROFESSION_LABELS = { actress: 'Actress', actor: 'Actor', model: 'Model', influencer: 'Influencer', singer: 'Singer', dancer: 'Dancer', anchor: 'Anchor / Host', sports: 'Sports', other: 'Other' };
export const STATUS_LABELS = { prospect: 'Prospect', in_talks: 'In talks', active: 'Working with us', past: 'Worked with us', do_not_contact: 'Do not contact' };
export const INTERACTION_LABELS = { call: 'Call', meeting: 'Meeting', message: 'Message', shoot: 'Shoot', event: 'Event', gift: 'Gift / PR box', other: 'Other' };
export const VENDOR_TYPE_LABELS = { photographer: 'Photographer', videographer: 'Videographer', jewellery: 'Jewellery', costume: 'Costume', stylist: 'Stylist', makeup: 'Makeup', hair: 'Hair', location: 'Location', decor: 'Decor', props: 'Props', equipment: 'Equipment', other: 'Other' };
export const RATE_UNIT_LABELS = { per_day: 'a day', per_shoot: 'a shoot', per_hour: 'an hour', per_item: 'an item', other: '' };

export const MAX_SHOOT_CELEBRITIES = 20;
export const MAX_SHOOT_VENDORS = 40;
export const MAX_INTERACTIONS = 300;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const PHONE_RE = /^\+?[0-9 ()-]{6,20}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const str = (v, max) => String(v ?? '').trim().slice(0, max);
const fail = (message, field) => ({ ok: false, message, field });
const ok = (value) => ({ ok: true, value });

/** A link as saved: http(s) only ('' when empty; null when it is not a link). */
const linkOf = (v) => {
  const s = str(v, 1000);
  if (!s) return '';
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:' ? s : null;
  } catch {
    return null;
  }
};

/** An Instagram handle or link, kept as typed ("@name" or the link); a bare "name" gets its "@". */
export const instagramOf = (v) => {
  const s = str(v, 200);
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return linkOf(s) ?? '';
  const handle = s.replace(/^@+/, '').trim();
  return /^[A-Za-z0-9._]{1,60}$/.test(handle) ? `@${handle}` : null;
};

/** A money amount (₹, whole rupees, ≥ 0) from the form: '' / null → null; anything else not a number → undefined (refused). */
const moneyOf = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[,₹\s]/g, ''));
  if (!Number.isFinite(n) || n < 0 || n > 1e9) return undefined;
  return Math.round(n);
};

const contactFields = (b, has, out, { phoneKey, emailKey, phoneLabel }) => {
  if (has(phoneKey)) {
    const p = str(b[phoneKey], 20);
    if (p && !PHONE_RE.test(p)) return fail(`${phoneLabel} must be a phone number.`, phoneKey);
    out[phoneKey] = p;
  }
  if (has(emailKey)) {
    const e = str(b[emailKey], 120).toLowerCase();
    if (e && !EMAIL_RE.test(e)) return fail('That email address does not look right.', emailKey);
    out[emailKey] = e;
  }
  return null;
};

/** A celebrity from a request body. `existing` set = an update (only what was sent changes). */
export const cleanCelebrityInput = (b = {}, existing = null) => {
  const has = (k) => Object.prototype.hasOwnProperty.call(b, k);
  const out = {};
  if (has('name') || !existing) {
    out.name = str(b.name, 120);
    if (out.name.length < 2) return fail('Type the celebrity’s name.', 'name');
  }
  if (has('profession')) {
    if (!CELEBRITY_PROFESSIONS.includes(b.profession)) return fail('Choose what they do.', 'profession');
    out.profession = b.profession;
  }
  if (has('status')) {
    if (!CELEBRITY_STATUSES.includes(b.status)) return fail('Choose where the relationship stands.', 'status');
    out.status = b.status;
  }
  for (const [k, max] of [['city', 80], ['managerName', 100], ['notes', 2000]]) if (has(k)) out[k] = str(b[k], max);
  if (has('instagram')) {
    const ig = instagramOf(b.instagram);
    if (ig === null) return fail('Instagram must be a handle (@name) or a link.', 'instagram');
    out.instagram = ig;
  }
  if (has('photoUrl')) {
    const u = linkOf(b.photoUrl);
    if (u === null) return fail('The photo must be a link starting with https://.', 'photoUrl');
    out.photoUrl = u;
  }
  if (has('followers')) {
    const n = moneyOf(b.followers);
    if (n === undefined) return fail('Followers must be a number.', 'followers');
    out.followers = n;
  }
  for (const k of ['feeMin', 'feeMax']) {
    if (!has(k)) continue;
    const n = moneyOf(b[k]);
    if (n === undefined) return fail('The fee must be an amount in rupees.', k);
    out[k] = n;
  }
  const lo = has('feeMin') ? out.feeMin : existing?.feeMin ?? null;
  const hi = has('feeMax') ? out.feeMax : existing?.feeMax ?? null;
  if (lo != null && hi != null && hi < lo) return fail('The highest fee is below the lowest.', 'feeMax');
  const bad = contactFields(b, has, out, { phoneKey: 'managerPhone', emailKey: 'managerEmail', phoneLabel: 'The manager’s phone' });
  if (bad) return bad;
  if (has('archived')) out.archived = b.archived === true;
  // ── Talent (2026-12-17): who they are, their birthday, a minor's guardian, their usual fee, their agency, the day to follow up
  if (has('kind')) {
    if (!TALENT_KINDS.includes(b.kind)) return fail('Choose model, celebrity, influencer or other.', 'kind');
    out.kind = b.kind;
  }
  if (has('birthday')) {
    const d = str(b.birthday, 10);
    // MM-DD, or a full date (its year is dropped — only the day is kept)
    const m = /^(?:\d{4}-)?(\d{2})-(\d{2})$/.exec(d);
    if (d && (!m || +m[1] < 1 || +m[1] > 12 || +m[2] < 1 || +m[2] > 31)) return fail('The birthday must be a day (MM-DD).', 'birthday');
    out.birthday = m ? `${m[1]}-${m[2]}` : '';
  }
  if (has('isMinor')) out.isMinor = b.isMinor === true;
  for (const [k, max] of [['guardianName', 100], ['rateCard', 300]]) if (has(k)) out[k] = str(b[k], max);
  if (has('agencyId')) {
    if (b.agencyId && !isId(b.agencyId)) return fail('Choose the agency from Vendors.', 'agencyId');
    out.agencyId = b.agencyId || null;
  }
  if (has('followUpOn')) {
    const d = str(b.followUpOn, 10);
    if (d && !DAY_RE.test(d)) return fail('The follow-up day must be YYYY-MM-DD.', 'followUpOn');
    out.followUpOn = d;
  }
  return ok(out);
};

/** A vendor from a request body. `existing` set = an update (only what was sent changes). */
export const cleanVendorInput = (b = {}, existing = null) => {
  const has = (k) => Object.prototype.hasOwnProperty.call(b, k);
  const out = {};
  if (has('name') || !existing) {
    out.name = str(b.name, 120);
    if (out.name.length < 2) return fail('Type the vendor’s name.', 'name');
  }
  if (has('type') || !existing) {
    if (!VENDOR_TYPES.includes(b.type)) return fail('Choose what kind of vendor this is.', 'type');
    out.type = b.type;
  }
  for (const [k, max] of [['contactName', 100], ['city', 80], ['rateNote', 300], ['notes', 2000]]) if (has(k)) out[k] = str(b[k], max);
  if (has('instagram')) {
    const ig = instagramOf(b.instagram);
    if (ig === null) return fail('Instagram must be a handle (@name) or a link.', 'instagram');
    out.instagram = ig;
  }
  if (has('portfolioUrl')) {
    const u = linkOf(b.portfolioUrl);
    if (u === null) return fail('The website or portfolio must be a link starting with https://.', 'portfolioUrl');
    out.portfolioUrl = u;
  }
  if (has('rate')) {
    const n = moneyOf(b.rate);
    if (n === undefined) return fail('The rate must be an amount in rupees.', 'rate');
    out.rate = n;
  }
  if (has('rateUnit')) {
    if (!RATE_UNITS.includes(b.rateUnit)) return fail('Choose what the rate is for.', 'rateUnit');
    out.rateUnit = b.rateUnit;
  }
  if (has('rating')) {
    const r = Number(b.rating ?? 0);
    if (!Number.isInteger(r) || r < 0 || r > 5) return fail('The rating is 1 to 5 stars (0 = not rated).', 'rating');
    out.rating = r;
  }
  const bad = contactFields(b, has, out, { phoneKey: 'phone', emailKey: 'email', phoneLabel: 'The phone' });
  if (bad) return bad;
  if (has('archived')) out.archived = b.archived === true;
  return ok(out);
};

/** One contact with a celebrity ({ date, kind, note }); `today` = the IST day now (a contact cannot be in the future). */
export const cleanInteraction = (b = {}, today) => {
  const date = str(b.date, 10) || today;
  if (!DAY_RE.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) return fail('Choose the day it happened.', 'date');
  if (today && date > today) return fail('That day has not come yet.', 'date');
  const kind = b.kind ?? 'other';
  if (!INTERACTION_KINDS.includes(kind)) return fail('Choose what kind of contact it was.', 'kind');
  const note = str(b.note, 1000);
  if (!note) return fail('Write what happened.', 'note');
  return ok({ date, kind, note });
};

/** The interactions newest day first (then the latest added first). */
export const interactionsNewestFirst = (list = []) =>
  [...list].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : new Date(b.at ?? 0) - new Date(a.at ?? 0)));

const isId = (v) => v != null && mongoose.isValidObjectId(String(v)) && /^[a-f0-9]{24}$/i.test(String(v));

/**
 * A shoot's celebrities and vendors from the request ({ celebrityIds, vendors: [{ vendorId, service, amount }] }) → only what was sent.
 * Each celebrity once; a vendor may be on a shoot more than once (two services), but not twice for the same service.
 */
export const cleanShootPeople = (b = {}) => {
  const has = (k) => Object.prototype.hasOwnProperty.call(b, k);
  const out = {};
  if (has('celebrityIds')) {
    if (!Array.isArray(b.celebrityIds)) return fail('The celebrities must be a list.', 'celebrityIds');
    const ids = [...new Set(b.celebrityIds.map(String))];
    if (ids.some((x) => !isId(x))) return fail('That celebrity was not found.', 'celebrityIds');
    if (ids.length > MAX_SHOOT_CELEBRITIES) return fail(`A shoot can name at most ${MAX_SHOOT_CELEBRITIES} celebrities.`, 'celebrityIds');
    out.celebrityIds = ids;
  }
  if (has('vendors')) {
    if (!Array.isArray(b.vendors)) return fail('The vendors must be a list.', 'vendors');
    if (b.vendors.length > MAX_SHOOT_VENDORS) return fail(`A shoot can name at most ${MAX_SHOOT_VENDORS} vendors.`, 'vendors');
    const seen = new Set();
    out.vendors = [];
    for (const [i, v] of b.vendors.entries()) {
      if (!isId(v?.vendorId)) return fail(`Vendor line ${i + 1}: choose the vendor.`, 'vendors');
      const service = str(v.service, 120);
      const amount = moneyOf(v.amount);
      if (amount === undefined) return fail(`Vendor line ${i + 1}: the amount must be in rupees.`, 'vendors');
      const key = `${v.vendorId}|${service.toLowerCase()}`;
      if (seen.has(key)) return fail(`Vendor line ${i + 1} is listed twice.`, 'vendors');
      seen.add(key);
      out.vendors.push({ vendorId: String(v.vendorId), service, amount });
    }
  }
  return ok(out);
};

const idOf = (v) => (v == null ? '' : String(v._id ?? v));

/**
 * Per vendor, from the shoots that name them: how many shoots (not cancelled), the amount agreed on them, the last shoot day.
 * → Map(vendorId → { shoots, amount, lastShoot })
 */
export const vendorTotals = (shoots = []) => {
  const out = new Map();
  for (const s of shoots) {
    if (s.status === 'cancelled') continue;
    const seenHere = new Set();
    for (const v of s.vendors ?? []) {
      const id = idOf(v.vendorId);
      if (!id) continue;
      const t = out.get(id) ?? { shoots: 0, amount: 0, lastShoot: null };
      if (!seenHere.has(id)) {
        t.shoots += 1;
        seenHere.add(id);
        if (!t.lastShoot || s.shootDate > t.lastShoot) t.lastShoot = s.shootDate;
      }
      t.amount += Number(v.amount) || 0;
      out.set(id, t);
    }
  }
  return out;
};

/** Per celebrity: how many shoots name them (not cancelled) and the last shoot day. → Map(celebrityId → { shoots, lastShoot }) */
export const celebrityTotals = (shoots = []) => {
  const out = new Map();
  for (const s of shoots) {
    if (s.status === 'cancelled') continue;
    for (const c of new Set((s.celebrityIds ?? []).map(idOf))) {
      const t = out.get(c) ?? { shoots: 0, lastShoot: null };
      t.shoots += 1;
      if (!t.lastShoot || s.shootDate > t.lastShoot) t.lastShoot = s.shootDate;
      out.set(c, t);
    }
  }
  return out;
};

/** "₹20,000 – ₹50,000", "from ₹20,000", "up to ₹50,000", or '' — a fee range as the app shows it. */
export const feeText = (lo, hi) => {
  const inr = (n) => `₹${Number(n).toLocaleString('en-IN')}`;
  if (lo != null && hi != null) return lo === hi ? inr(lo) : `${inr(lo)} – ${inr(hi)}`;
  if (lo != null) return `from ${inr(lo)}`;
  if (hi != null) return `up to ${inr(hi)}`;
  return '';
};
