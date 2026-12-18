// Bride's one-time Booking confirmation form — the quote on the lead, her
// answers, the pending booking her submission makes, and the endpoints, with
// the models (and createBooking / Cloudinary) stubbed: no database, no network.
//   node --test tests/bookingForm.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import BookingForm from '../models/BookingForm.js';
import Coupon from '../models/Coupon.js';
import Lead from '../models/Lead.js';
import User from '../models/User.js';
import Department from '../models/Department.js';
import Notification from '../models/Notification.js';
import { advanceProofStore } from '../utils/advanceProofImages.js';
import {
  bookingBody,
  bookingDates,
  cleanAnswers,
  cleanQuote,
  dateKey,
  formCheck,
  optionSummary,
  staffNote,
} from '../utils/bookingFormRules.js';
import {
  bookingCreator,
  getBookingFormPage,
  getLeadBookingFormLink,
  retryFormBooking,
  saveQuoteToLead,
  submitBookingForm,
} from '../controllers/bookingFormController.js';

const mongoose = BookingForm.base;
const oid = () => new mongoose.Types.ObjectId();
const PKG = String(oid());
const PKG2 = String(oid());
const DIST = String(oid());
const ADDON = String(oid());

const chain = (value) => {
  const q = {
    select: () => q,
    sort: () => q,
    limit: () => q,
    lean: () => q,
    then: (res, rej) => Promise.resolve(value).then(res, rej),
  };
  return q;
};

const stub = (t, target, name, impl) => {
  const original = target[name];
  target[name] = impl;
  t.after(() => {
    target[name] = original;
  });
};

const mockRes = () => {
  const r = { statusCode: 200, body: undefined, headers: {} };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.send = (b) => { r.body = b; return r; };
  r.set = (k, v) => { r.headers[k] = v; return r; };
  return r;
};

const mockReq = (extra = {}) => ({
  protocol: 'https',
  get: () => 'api.example.com',
  headers: { 'user-agent': 'test' },
  ip: '1.2.3.4',
  user: { _id: oid(), name: 'Sales Exec' },
  params: {},
  body: {},
  ...extra,
});

// A comparison quote: two packages for 12 Jan 2027, a per-person add-on, travel and a discount.
const rawQuote = () => ({
  no: 'Q-101',
  multi: false,
  districtId: DIST,
  district: 'Ernakulam',
  venue: 'Kochi',
  options: [
    {
      key: PKG,
      label: 'Team N Royal',
      recommended: true,
      lines: [{ packageId: PKG, service: 'Team N Royal', event: 'Wedding', date: '2027-01-12', amount: 50000 }],
      addons: [{ addonServiceId: ADDON, service: 'Draping', amount: 1500, persons: 2 }],
      travel: 2000,
      discount: 1000,
      total: 54000,
      advance: 10000,
    },
    {
      key: PKG2,
      label: 'Airbrush',
      lines: [{ packageId: PKG2, service: 'Airbrush', event: 'Wedding', date: '2027-01-12', amount: 35000 }],
      addons: [],
      travel: 2000,
      discount: 1000,
      total: 36000,
      advance: 5000,
    },
  ],
});
const QUOTE = () => cleanQuote(rawQuote()).quote;

const goodBody = (over = {}) => ({
  brideName: 'Akshara Nair',
  events: [{ date: '2027-01-12', readyTime: '07:30', place: 'Grand Hall, Kochi', mapUrl: 'https://maps.app.goo.gl/abc' }],
  optionKey: PKG,
  outfit: 'Red saree',
  advancePaid: '10,000',
  extraContact: '+91 98470 12345',
  pincode: '682016',
  email: 'Akshara@Gmail.com',
  packageConfirmed: true,
  accepted: true,
  ...over,
});

const LEAD = () => ({
  _id: oid(),
  name: 'Akshara',
  phone: '+91 98765 43210',
  assignedTo: oid(),
  districtId: oid(),
  regionId: oid(),
  district: 'Thrissur',
  region: 'Central',
});

// ── Rules ────────────────────────────────────────────────────────────────────

test('dates: booking dates read in India time', () => {
  assert.deepEqual(
    bookingDates({ selectedDates: ['2027-01-13', '2027-01-12'], bookingItems: [{ selectedDates: ['2027-01-12', '2027-01-15'] }] }),
    ['2027-01-12', '2027-01-13', '2027-01-15']
  );
  assert.equal(dateKey('2027-02-03T00:00:00.000Z'), '2027-02-03');
});

test('quote: priced options kept and cleaned; a quote with no priced option is refused', () => {
  const raw = rawQuote();
  raw.options.push({ key: 'x', label: 'On request', lines: [{ packageId: 'nope', service: 'Custom' }], total: 0 });
  raw.options[0].lines[0].date = '12/01/2027';
  const { quote } = cleanQuote(raw);
  assert.equal(quote.options.length, 2);
  assert.equal(quote.districtId, DIST);
  assert.equal(quote.options[0].lines[0].date, ''); // not a YYYY-MM-DD date → to be confirmed
  assert.equal(quote.options[0].addons[0].persons, 2);
  assert.equal(quote.options[0].recommended, true);
  assert.match(cleanQuote({ options: [] }).error, /no package/);
});

test('summary: package with event and date, add-ons × persons, travel, discount, final, quoted advance, balance after hers', () => {
  const s = optionSummary(QUOTE().options[0], 12000);
  assert.deepEqual(s.packages, [{ label: 'Team N Royal', detail: 'Wedding · Tue, 12 Jan 2027', amount: 50000, was: null }]);
  assert.deepEqual(s.addons.map((a) => [a.label, a.amount]), [['Draping × 2', 3000], ['Travel', 2000]]);
  assert.equal(s.discount, 1000);
  assert.equal(s.finalAmount, 54000);
  assert.equal(s.advance, 10000);
  assert.equal(s.balance, 42000);
});

test('answers: cleaned; option, advance and the first event are required; extra dates optional', () => {
  const { answers, errors, option } = cleanAnswers(goodBody(), QUOTE());
  assert.deepEqual(errors, {});
  assert.equal(option.key, PKG);
  assert.equal(answers.advancePaid, 10000);
  assert.equal(answers.extraContact, '9847012345');
  assert.equal(answers.email, 'akshara@gmail.com');

  const empty = cleanAnswers(goodBody({ events: [...goodBody().events, { date: '', readyTime: '', place: '' }] }), QUOTE());
  assert.deepEqual(empty.errors, {});
  assert.equal(empty.answers.events.length, 1);

  const half = cleanAnswers(goodBody({ events: [...goodBody().events, { date: '2027-01-12' }] }), QUOTE());
  for (const k of ['events.1.date', 'events.1.readyTime', 'events.1.place']) assert.ok(half.errors[k], k);

  const bad = cleanAnswers(
    { brideName: '', events: [{ readyTime: '25:00' }], optionKey: 'zzz', advancePaid: '', extraContact: '123', pincode: '0123', email: 'x@' },
    QUOTE()
  );
  for (const k of ['brideName', 'events.0.date', 'events.0.readyTime', 'events.0.place', 'optionKey', 'advancePaid',
    'extraContact', 'pincode', 'email', 'packageConfirmed', 'accepted']) {
    assert.ok(bad.errors[k], `expected an error for ${k}`);
  }
  assert.ok(cleanAnswers(goodBody({ advancePaid: '60000' }), QUOTE()).errors.advancePaid);

  // One option only: picked for her.
  const one = { ...QUOTE(), options: [QUOTE().options[1]] };
  assert.equal(cleanAnswers(goodBody({ optionKey: '' }), one).option.key, PKG2);
});

test('check: an advance below the quote and a date the quote does not name are flagged; booking amount compared', () => {
  const q = QUOTE();
  const ok = formCheck(cleanAnswers(goodBody(), q).answers, q.options[0]);
  assert.equal(ok.status, 'match');

  const a = cleanAnswers(goodBody({
    advancePaid: '8000',
    events: [{ date: '2027-01-12', readyTime: '07:30', place: 'Hall A' }, { date: '2027-01-20', readyTime: '16:00', place: 'Hall B' }],
  }), q).answers;
  const c = formCheck(a, q.options[0], { totalPrice: 55000, discountAmount: 1000 });
  assert.equal(c.status, 'mismatch');
  const by = Object.fromEntries(c.items.map((i) => [i.key, i]));
  assert.equal(by.dates.result, 'mismatch');
  assert.equal(by.advance.result, 'mismatch');
  assert.equal(by.advance.client, '₹8,000');
  assert.equal(by.amount.result, 'ok'); // 55,000 − 1,000 = 54,000 as confirmed
});

test('booking body: one package on her dates, add-ons + travel, her details, lead owner and quote district', () => {
  const lead = LEAD();
  const q = QUOTE();
  const { answers } = cleanAnswers(goodBody({
    events: [
      { date: '2027-01-12', readyTime: '07:30', place: 'Grand Hall, Kochi', mapUrl: 'https://maps.app.goo.gl/a' },
      { date: '2027-01-13', readyTime: '16:00', place: 'Hotel B', mapUrl: 'https://maps.app.goo.gl/b' },
    ],
  }), q);
  const b = bookingBody({ lead, quote: q, option: q.options[0], answers });
  assert.equal(b.packageId, PKG);
  assert.equal(b.service, 'Team N Royal');
  assert.deepEqual(b.selectedDates, ['2027-01-12', '2027-01-13']);
  assert.deepEqual(b.addons, [
    { addonServiceId: ADDON, service: 'Draping', amount: 1500, persons: 2 },
    { service: 'Travel charge', amount: 2000, persons: 1 },
  ]);
  assert.equal(b.status, 'pending');
  assert.equal(b.phone, lead.phone);
  assert.equal(b.customerName, 'Akshara Nair');
  assert.equal(b.salesPersonId, String(lead.assignedTo));
  assert.equal(b.leadId, String(lead._id));
  assert.equal(b.districtId, DIST);
  assert.equal(b.address, 'Grand Hall, Kochi');
  assert.equal(b.mapUrl, 'https://maps.app.goo.gl/a');
  assert.deepEqual(b.dateMaps, { '2027-01-13': 'https://maps.app.goo.gl/b' });
  assert.equal(b.bookingItems, undefined);
  assert.match(b.internalRemarks, /ready by 7:30 AM at Grand Hall, Kochi/);
  assert.match(staffNote(answers, 'Q-101'), /quote Q-101/);
});

test('booking body: a programme with different packages becomes one package line per package, on her dates', () => {
  const q = cleanQuote({
    multi: true,
    options: [{
      key: 'programme',
      label: 'Your programme',
      lines: [
        { packageId: PKG, service: 'Team N Royal', event: 'Wedding', date: '2027-01-12', amount: 50000 },
        { packageId: PKG2, service: 'Airbrush', event: 'Reception', date: '', amount: 30000 },
      ],
      total: 80000,
      advance: 15000,
    }],
  }).quote;
  const { answers } = cleanAnswers(goodBody({
    optionKey: 'programme',
    events: [
      { date: '2027-01-14', readyTime: '16:00', place: 'Hotel B', mapUrl: 'https://maps.app.goo.gl/b' },
      { date: '2027-01-12', readyTime: '07:30', place: 'Hall A', mapUrl: 'https://maps.app.goo.gl/a' },
    ],
  }), q);
  const b = bookingBody({ lead: LEAD(), quote: q, option: q.options[0], answers });
  assert.equal(b.packageId, undefined);
  assert.deepEqual(
    b.bookingItems.map((i) => [i.packageId, i.selectedDates, i.mapUrl]),
    [[PKG, ['2027-01-12'], 'https://maps.app.goo.gl/a'], [PKG2, ['2027-01-14'], 'https://maps.app.goo.gl/b']]
  );
});

// ── Endpoints ────────────────────────────────────────────────────────────────

const quietNotify = (t, sink = []) => {
  stub(t, Department, 'find', () => chain([]));
  stub(t, User, 'find', () => chain([]));
  stub(t, Notification, 'insertMany', async (docs) => { sink.push(...docs); return docs; });
  return sink;
};

test('save quote: needs a lead with that number; creates the form once; refused after she submitted', async (t) => {
  stub(t, Lead, 'find', () => chain([]));
  const none = mockRes();
  await saveQuoteToLead(mockReq({ body: { phone: '98765 43210', quote: rawQuote() } }), none);
  assert.equal(none.statusCode, 404);

  const lead = LEAD();
  stub(t, Lead, 'find', () => chain([{ ...lead, phone: '9876543210' }, { _id: oid(), phone: '9999943210' }]));
  stub(t, BookingForm, 'findOne', async () => null);
  let created = null;
  stub(t, BookingForm, 'create', async (doc) => { created = { _id: oid(), status: 'pending', ...doc }; return created; });
  stub(t, BookingForm, 'findOneAndUpdate', async () => assert.fail('a new form needs no second write'));
  const ok = mockRes();
  await saveQuoteToLead(mockReq({ body: { phone: '+91 98765-43210', quote: rawQuote() } }), ok);
  assert.equal(ok.statusCode, 200);
  assert.equal(String(created.lead), String(lead._id));
  assert.equal(created.quote.options.length, 2);
  assert.equal(created.quote.savedByName, 'Sales Exec');
  assert.match(ok.body.form.url, /^https:\/\/api\.example\.com\/api\/booking-form\/[A-Za-z0-9_-]{16}$/);

  stub(t, BookingForm, 'findOne', async () => ({ _id: oid(), status: 'submitted' }));
  const late = mockRes();
  await saveQuoteToLead(mockReq({ body: { phone: '9876543210', quote: rawQuote() } }), late);
  assert.equal(late.statusCode, 409);

  const badQuote = mockRes();
  await saveQuoteToLead(mockReq({ body: { phone: '9876543210', quote: { options: [] } } }), badQuote);
  assert.equal(badQuote.statusCode, 400);
});

test('save quote: an old unique index is reported as such, not as "already submitted"', async (t) => {
  const lead = LEAD();
  stub(t, Lead, 'find', () => chain([{ ...lead, phone: '9876543210' }]));
  stub(t, BookingForm, 'findOne', async () => null);
  stub(t, BookingForm, 'create', async () => { throw Object.assign(new Error('E11000'), { code: 11000, keyPattern: { booking: 1 } }); });
  stub(t, BookingForm, 'exists', async () => null);
  stub(t, BookingForm, 'findOneAndUpdate', async () => assert.fail('nothing to update'));
  const res = mockRes();
  await saveQuoteToLead(mockReq({ body: { phone: '9876543210', quote: rawQuote() } }), res);
  assert.equal(res.statusCode, 500);
  assert.match(res.body.message, /old booking-form rule \(booking\).*fixBookingFormIndexes/);
});

test('save quote: the name must match the lead on that number, or staff pick that lead', async (t) => {
  const adithya = { _id: oid(), name: 'Adithya Test', phone: '7356824950' };
  stub(t, Lead, 'find', () => chain([adithya]));
  stub(t, BookingForm, 'findOne', async () => null);
  let created = null;
  stub(t, BookingForm, 'create', async (doc) => { created = { _id: oid(), status: 'pending', ...doc }; return created; });

  // A different client on the same number: not saved, staff are told whose lead it is.
  const other = mockRes();
  await saveQuoteToLead(mockReq({ body: { phone: '7356824950', name: 'YADHU TEST', quote: rawQuote() } }), other);
  assert.equal(other.statusCode, 409);
  assert.equal(other.body.code, 'LEAD_NAME_MISMATCH');
  assert.equal(other.body.leadName, 'Adithya Test');
  assert.match(other.body.message, /already on Adithya Test's lead, not YADHU TEST/);
  assert.equal(created, null);

  // Same name, other spacing/case: saved.
  const same = mockRes();
  await saveQuoteToLead(mockReq({ body: { phone: '7356824950', name: '  adithya   TEST ', quote: rawQuote() } }), same);
  assert.equal(same.statusCode, 200);
  assert.equal(String(created.lead), String(adithya._id));

  // Staff confirmed that lead: saved there.
  created = null;
  const picked = mockRes();
  await saveQuoteToLead(mockReq({ body: { phone: '7356824950', name: 'YADHU TEST', leadId: String(adithya._id), quote: rawQuote() } }), picked);
  assert.equal(picked.statusCode, 200);
  assert.equal(String(created.lead), String(adithya._id));
});

test('link: only once a quote is saved; each copy is counted', async (t) => {
  stub(t, BookingForm, 'findOneAndUpdate', async () => null);
  const res = mockRes();
  await getLeadBookingFormLink(mockReq({ params: { leadId: String(oid()) } }), res);
  assert.equal(res.statusCode, 400);

  let upd = null;
  stub(t, BookingForm, 'findOneAndUpdate', async (filter, u) => {
    assert.ok(filter['quote.options.0']);
    upd = u;
    return { _id: oid(), lead: oid(), token: 'abcDEF1234567890', status: 'pending', linkCopyCount: 1 };
  });
  const ok = mockRes();
  await getLeadBookingFormLink(mockReq({ params: { leadId: String(oid()) } }), ok);
  assert.equal(ok.statusCode, 200);
  assert.equal(upd.$inc.linkCopyCount, 1);
  assert.equal(ok.body.url, 'https://api.example.com/api/booking-form/abcDEF1234567890');
});

const pendingForm = (lead) => ({ _id: oid(), token: 'tok123', lead: lead._id, leadName: lead.name, status: 'pending', quote: QUOTE() });

test('submit: needs the screenshot; field errors come back and nothing is saved or uploaded', async (t) => {
  const lead = LEAD();
  stub(t, BookingForm, 'findOne', () => chain(pendingForm(lead)));
  stub(t, BookingForm, 'findOneAndUpdate', async () => assert.fail('must not save'));
  stub(t, advanceProofStore, 'upload', async () => assert.fail('must not upload'));
  const res = mockRes();
  await submitBookingForm(mockReq({ params: { token: 'tok123' }, body: { data: JSON.stringify(goodBody({ pincode: '12' })) } }), res);
  assert.equal(res.statusCode, 422);
  assert.ok(res.body.errors.advanceProof);
  assert.ok(res.body.errors.pincode);

  const wrongFile = mockRes();
  await submitBookingForm(mockReq({ params: { token: 'tok123' }, uploadError: 'Please upload a picture', body: { data: JSON.stringify(goodBody()) } }), wrongFile);
  assert.equal(wrongFile.statusCode, 422);
  assert.match(wrongFile.body.errors.advanceProof, /picture/);
});

test('submit: saves once, uploads the screenshot, makes the pending booking from the quote and tells the salesperson', async (t) => {
  const lead = LEAD();
  const form = pendingForm(lead);
  const sink = quietNotify(t);
  stub(t, BookingForm, 'findOne', () => chain(form));
  stub(t, Lead, 'findById', () => chain(lead));
  stub(t, advanceProofStore, 'upload', async () => ({ secure_url: 'https://res.cloudinary.com/x/image/upload/p.jpg', public_id: 'p1' }));
  let claim = null;
  stub(t, BookingForm, 'findOneAndUpdate', async (filter, upd) => {
    assert.equal(filter.status, 'pending'); // only a pending form can be submitted
    claim = upd.$set;
    return { ...form, status: 'submitted', answers: upd.$set.answers, check: upd.$set.check };
  });
  let finalSet = null;
  stub(t, BookingForm, 'findByIdAndUpdate', async (_id, upd) => {
    finalSet = upd.$set;
    return { ...form, status: 'submitted', answers: claim.answers, ...upd.$set };
  });
  let createReq = null;
  const bookingId = oid();
  stub(t, bookingCreator, 'create', async (req, res) => {
    createReq = req;
    res.status(201).json({ _id: bookingId, bookingNumber: 'B-500', totalPrice: 55000, discountAmount: 1000, advanceAmount: 10000 });
  });

  const res = mockRes();
  await submitBookingForm(mockReq({
    params: { token: 'tok123' },
    user: undefined,
    file: { buffer: Buffer.from('img'), mimetype: 'image/jpeg' },
    body: { data: JSON.stringify(goodBody()) },
  }), res);
  assert.equal(res.statusCode, 200);

  // her submission: screenshot, what she confirmed
  assert.equal(claim.status, 'submitted');
  assert.equal(claim.answers.advanceProofUrl, 'https://res.cloudinary.com/x/image/upload/p.jpg');
  assert.equal(claim.answers.confirmedSummary.finalAmount, 54000);
  assert.equal(claim.answers.confirmedSummary.balance, 44000);
  assert.equal(claim.answers.ip, '1.2.3.4');

  // the pending booking: public (no login), her advance, the quoted final amount, the screenshot
  assert.equal(createReq.user, undefined);
  assert.equal(createReq.body.status, 'pending');
  assert.equal(createReq.body.packageId, PKG);
  assert.equal(createReq.bookingForm.advanceAmount, 10000);
  assert.equal(createReq.bookingForm.payable, 54000);
  assert.equal(createReq.bookingForm.proofUrl, 'https://res.cloudinary.com/x/image/upload/p.jpg');
  assert.equal(String(createReq.bookingForm.formId), String(form._id));
  assert.equal(createReq.body.allowDuplicate, undefined);

  assert.equal(String(finalSet.booking), String(bookingId));
  assert.equal(finalSet.bookingNumber, 'B-500');
  assert.equal(finalSet.check.status, 'match');

  assert.equal(sink.length, 1);
  assert.equal(String(sink[0].recipient), String(lead.assignedTo));
  assert.equal(sink[0].type, 'booking_form_submitted');
  assert.match(sink[0].body, /#B-500 is pending/);
});

test('submit: when the booking cannot be made her answers are kept, Sales leaders are told, and staff can try again', async (t) => {
  const lead = LEAD();
  const form = pendingForm(lead);
  const sink = quietNotify(t);
  const leader = oid();
  stub(t, Department, 'find', () => chain([{ _id: oid() }]));
  stub(t, User, 'find', (q) => chain(q?.$or ? [{ _id: leader }] : []));
  stub(t, BookingForm, 'findOne', () => chain(form));
  stub(t, Lead, 'findById', () => chain(lead));
  stub(t, advanceProofStore, 'upload', async () => ({ secure_url: 'https://res.cloudinary.com/x/p.jpg', public_id: 'p1' }));
  let saved = null;
  stub(t, BookingForm, 'findOneAndUpdate', async (_f, upd) => {
    saved = { ...form, status: 'submitted', answers: upd.$set.answers, check: upd.$set.check };
    return saved;
  });
  stub(t, BookingForm, 'findByIdAndUpdate', async (_id, upd) => ({ ...saved, ...upd.$set }));
  stub(t, bookingCreator, 'create', async (req, res) =>
    res.status(409).json({ message: 'A booking for this number on the same date already exists (#B-9 — Akshara).' }));

  const res = mockRes();
  await submitBookingForm(mockReq({
    params: { token: 'tok123' },
    file: { buffer: Buffer.from('img') },
    body: { data: JSON.stringify(goodBody()) },
  }), res);
  assert.equal(res.statusCode, 200); // she is done; Sales sort it out
  const to = sink.map((n) => String(n.recipient)).sort();
  assert.deepEqual(to, [String(lead.assignedTo), String(leader)].sort());
  assert.match(sink[0].title, /not created/);

  // Staff "Try again" allows the duplicate.
  stub(t, BookingForm, 'findOne', async () => ({ ...saved, booking: null }));
  let again = null;
  stub(t, bookingCreator, 'create', async (req, r) => {
    again = req;
    r.status(201).json({ _id: oid(), bookingNumber: 'B-501', totalPrice: 54000, discountAmount: 0 });
  });
  const retry = mockRes();
  await retryFormBooking(mockReq({ params: { leadId: String(lead._id) } }), retry);
  assert.equal(retry.statusCode, 200);
  assert.equal(again.body.allowDuplicate, true);
  assert.equal(retry.body.form.bookingNumber, 'B-501');
});

test('submit: a second submission is refused and its upload removed', async (t) => {
  const lead = LEAD();
  stub(t, BookingForm, 'findOne', () => chain(pendingForm(lead)));
  stub(t, advanceProofStore, 'upload', async () => ({ secure_url: 'https://res.cloudinary.com/x/p.jpg', public_id: 'p9' }));
  const removed = [];
  stub(t, advanceProofStore, 'destroy', async (id) => removed.push(id));
  stub(t, BookingForm, 'findOneAndUpdate', async () => null); // someone else submitted first
  stub(t, bookingCreator, 'create', async () => assert.fail('no booking for a refused submission'));
  const res = mockRes();
  await submitBookingForm(mockReq({ params: { token: 'tok123' }, file: { buffer: Buffer.from('i') }, body: { data: JSON.stringify(goodBody()) } }), res);
  assert.equal(res.statusCode, 409);
  assert.deepEqual(removed, ['p9']);
});

test('page: the quoted options read-only, the first date filled, advance + screenshot asked; submitted shows thank-you only', async (t) => {
  const lead = LEAD();
  stub(t, BookingForm, 'findOne', () => chain(pendingForm(lead)));
  const res = mockRes();
  await getBookingFormPage(mockReq({ params: { token: 'tok123' } }), res);
  assert.equal(res.statusCode, 200);
  assert.match(res.body, /Team N Royal/);
  assert.match(res.body, /Airbrush/);
  assert.match(res.body, /Recommended/);
  assert.match(res.body, /₹54,000/);
  assert.match(res.body, /₹36,000/);
  assert.match(res.body, /value="2027-01-12"/);
  assert.match(res.body, /name="screenshot"/);
  assert.match(res.body, /name="advancePaid"/);
  assert.match(res.body, /Add another date/);
  assert.match(res.body, /advance payment is not refundable/);
  assert.equal(res.headers['Cache-Control'], 'no-store');

  stub(t, BookingForm, 'findOne', () =>
    chain({ ...pendingForm(lead), status: 'submitted', answers: { submittedAt: new Date() } }));
  const done = mockRes();
  await getBookingFormPage(mockReq({ params: { token: 'tok123' } }), done);
  assert.match(done.body, /submitted only once/);
  assert.doesNotMatch(done.body, /<form/);

  stub(t, BookingForm, 'findOne', () => chain(null));
  const missing = mockRes();
  await getBookingFormPage(mockReq({ params: { token: 'zzz' } }), missing);
  assert.equal(missing.statusCode, 404);
});

test('manual lead conversion keeps the advance screenshot link (https only)', async () => {
  const { manualAdvanceScreenshot } = await import('../controllers/bookingController.js');
  assert.deepEqual(manualAdvanceScreenshot(' https://res.cloudinary.com/x/a.jpg '), { advanceScreenshotUrl: 'https://res.cloudinary.com/x/a.jpg' });
  assert.deepEqual(manualAdvanceScreenshot(''), {});
  assert.deepEqual(manualAdvanceScreenshot('javascript:alert(1)'), {});
  assert.deepEqual(manualAdvanceScreenshot(undefined), {});
});

test('public form does not prefill the bride name', async () => {
  const { getBookingFormPage } = await import('../controllers/bookingFormController.js');
  const lead = { _id: oid(), name: 'Akshara' };
  const restore = BookingForm.findOne;
  BookingForm.findOne = () => ({ lean: async () => pendingForm(lead), then: (r) => r(pendingForm(lead)) });
  let html = '';
  const res = { status() { return this; }, set() { return this; }, type() { return this; }, send(h) { html = h; return this; } };
  try { await getBookingFormPage({ params: { token: 'tok123' } }, res); } finally { BookingForm.findOne = restore; }
  assert.match(html, /name="brideName"[^>]*placeholder=/);
  assert.doesNotMatch(html, /name="brideName"[^>]*value="Akshara"/);
});

// ── Coupons ──────────────────────────────────────────────────────────────────

const couponQuote = () => {
  const q = rawQuote();
  q.options[0].lines[0] = { ...q.options[0].lines[0], amount: 45000, listAmount: 50000 };
  q.options[0].coupon = { code: 'teamn10', percent: 10, amount: 5000 };
  q.options[0].total = 49000;
  return q;
};

test('coupon: kept on the quote; the summary strikes the old package price; staff note mentions it', () => {
  const { quote } = cleanQuote(couponQuote());
  const o = quote.options[0];
  assert.deepEqual(o.coupon, { code: 'TEAMN10', percent: 10, amount: 5000 });
  assert.equal(o.lines[0].listAmount, 50000);
  assert.equal(quote.options[1].coupon, null);
  assert.equal(quote.options[1].lines[0].listAmount, null);
  const s = optionSummary(o);
  assert.equal(s.packages[0].amount, 45000);
  assert.equal(s.packages[0].was, 50000);
  assert.equal(s.coupon.code, 'TEAMN10');
  assert.match(staffNote({ events: [] }, 'Q-101', o), /Coupon TEAMN10 \(10% off the package, ₹5,000\)/);
  // a "list price" below the price is ignored (no fake strike)
  const q2 = couponQuote();
  q2.options[0].lines[0].listAmount = 100;
  assert.equal(cleanQuote(q2).quote.options[0].lines[0].listAmount, null);
});

test('coupon: save to lead refused when the coupon is not active or its % changed', async (t) => {
  const lead = LEAD();
  stub(t, Lead, 'find', () => chain([{ ...lead, phone: '9876543210' }]));
  stub(t, BookingForm, 'findOne', async () => null);
  stub(t, BookingForm, 'create', async (doc) => ({ _id: oid(), status: 'pending', ...doc }));

  stub(t, Coupon, 'find', () => chain([]));
  const off = mockRes();
  await saveQuoteToLead(mockReq({ body: { phone: '9876543210', quote: couponQuote() } }), off);
  assert.equal(off.statusCode, 400);
  assert.match(off.body.message, /TEAMN10 is not active/);

  stub(t, Coupon, 'find', () => chain([{ code: 'TEAMN10', percent: 15 }]));
  const changed = mockRes();
  await saveQuoteToLead(mockReq({ body: { phone: '9876543210', quote: couponQuote() } }), changed);
  assert.equal(changed.statusCode, 400);
  assert.match(changed.body.message, /now 15% off/);

  stub(t, Coupon, 'find', () => chain([{ code: 'TEAMN10', percent: 10 }]));
  const ok = mockRes();
  await saveQuoteToLead(mockReq({ body: { phone: '9876543210', quote: couponQuote() } }), ok);
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.body.form.quote.options[0].coupon.code, 'TEAMN10');
});

test('coupon: the client page shows the old price struck through and the coupon', async () => {
  const { getBookingFormPage } = await import('../controllers/bookingFormController.js');
  const lead = { _id: oid(), name: 'A' };
  const form = { ...pendingForm(lead), quote: cleanQuote(couponQuote()).quote };
  const restore = BookingForm.findOne;
  BookingForm.findOne = () => ({ lean: async () => form, then: (r) => r(form) });
  let html = '';
  const res = { status() { return this; }, set() { return this; }, type() { return this; }, send(h) { html = h; return this; } };
  try { await getBookingFormPage({ params: { token: 'tok123' } }, res); } finally { BookingForm.findOne = restore; }
  assert.match(html, /<s>₹50,000<\/s> ₹45,000/);
  assert.match(html, /<s>₹54,000<\/s> ₹49,000/);
  assert.match(html, /Coupon TEAMN10 · 10% off · you save ₹5,000/);
  assert.doesNotMatch(html, /<s>₹35,000<\/s>/);
  assert.doesNotMatch(html, /<s>—<\/s>/); // discount and other rows are never struck
});

test('coupons: code and % are checked', async () => {
  const { cleanCoupon, normalizeCode } = await import('../controllers/couponController.js');
  assert.equal(normalizeCode(' teamn 10 '), 'TEAMN10');
  assert.deepEqual(cleanCoupon({ code: 'wed-15', percent: '15' }).coupon, { code: 'WED-15', percent: 15, description: '', status: 'active', packageIds: [] });
  assert.deepEqual(cleanCoupon({ code: 'R20', percent: 20, packageIds: ['a', 'a', ' b ', ''] }).coupon.packageIds, ['a', 'b']);
  assert.match(cleanCoupon({ code: 'ab', percent: 10 }).error, /3–30/);
  assert.match(cleanCoupon({ code: 'OK10', percent: 0 }).error, /between 1 and 100/);
  assert.match(cleanCoupon({ code: 'OK10', percent: 101 }).error, /between 1 and 100/);
  assert.equal(cleanCoupon({ code: 'OK10', percent: 10, status: 'inactive' }).coupon.status, 'inactive');
});
