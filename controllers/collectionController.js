import mongoose from 'mongoose';
import Collection from '../models/Collection.js';
import Booking from '../models/Booking.js';
import { postDoc, unpostDoc, safePost } from '../services/posting.js';
import { applyMoneyAccount } from '../utils/moneyAccount.js';
import { ensureInvoiceNumber } from '../utils/invoiceNumber.js';
import { runFinanceList } from '../services/financeList.js';
import { isNewStyleQuery, QueryError, escapeRegex } from '../utils/financeListQuery.js';
import Notification from '../models/Notification.js';
import { notify, notifyRoles, getUserIdsByEmployeeIds } from '../utils/notify.js';
import { addDays, istStart, istEnd, todayIst, parseDayParam } from '../utils/istDate.js';
import { checkRows, checkTotals, checkByArtist, rowHasArtist, accountForMode, responsibleOf, dueDayOf, expectedOf } from '../utils/collectionCheck.js';

// serviceStart/serviceEnd and trialDate = the work's date(s), shown beside the day the collection was entered
const collectionPopulate = [
  { path: 'bookingId', select: 'bookingNumber customerName service totalOverAll status serviceStart serviceEnd' },
  { path: 'trialId', select: 'trialNumber clientName status trialDate' },
  { path: 'employeeId', select: 'name phone artistRole status' },
  { path: 'verifiedBy', select: 'name role' },
];

/**
 * Recalculates the sum of all verified collections for a booking and
 * writes it to Booking.collectedAmount.  Call this after any status change
 * or deletion of a Collection document.
 */
const syncBookingCollectedAmount = async (bookingId) => {
  if (!bookingId) return;
  const verifiedCollections = await Collection.find({
    bookingId,
    status: 'verified',
  }).select('amount');
  const totalCollected = verifiedCollections.reduce(
    (sum, c) => sum + (Number(c.amount) || 0),
    0
  );
  await Booking.findByIdAndUpdate(bookingId, { collectedAmount: totalCollected });
  // The final collection being verified is what completes payment.
  await ensureInvoiceNumber(bookingId);
};

// @route GET /api/collections/payments-received?from=&to=&status=verified,pending
// Unified "payments received" over a date range — booking ADVANCES (dated by
// the booked date `createdAt`, matching the Cash Flow report) PLUS logged
// COLLECTIONS (dated by their payment `date`). This is the CRM analog of an
// external Payments-Received report (e.g. Zoho).
export const getPaymentsReceived = async (req, res) => {
  try {
    const { from, to, status } = req.query;
    const range = {};
    if (from) range.$gte = new Date(from);
    if (to) {
      const end = new Date(to);
      end.setHours(23, 59, 59, 999);
      range.$lte = end;
    }
    const hasRange = Boolean(from || to);
    const statuses = (status ? String(status).split(',') : ['verified', 'pending'])
      .map((s) => s.trim())
      .filter(Boolean);

    // Collections (by payment date)
    const colFilter = { status: { $in: statuses } };
    if (hasRange) colFilter.date = range;
    const collections = await Collection.find(colFilter)
      .populate('bookingId', 'bookingNumber customerName')
      .populate('trialId', 'trialNumber clientName')
      .lean();

    // Advances (by booked date = createdAt)
    const bkFilter = { advanceAmount: { $gt: 0 } };
    if (hasRange) bkFilter.createdAt = range;
    const bookings = await Booking.find(bkFilter)
      .select('bookingNumber customerName advanceAmount createdAt')
      .lean();

    const rows = [];
    for (const c of collections) {
      rows.push({
        date: c.date,
        customer: c.bookingId?.customerName || c.trialId?.clientName || '',
        ref: c.bookingId?.bookingNumber || c.trialId?.trialNumber || '',
        amount: Number(c.amount) || 0,
        mode: c.paymentMode || '',
        type: 'collection',
        status: c.status || '',
      });
    }
    for (const b of bookings) {
      rows.push({
        date: b.createdAt,
        customer: b.customerName || '',
        ref: b.bookingNumber || '',
        amount: Number(b.advanceAmount) || 0,
        mode: '',
        type: 'advance',
        status: 'advance',
      });
    }
    rows.sort((a, b) => new Date(a.date) - new Date(b.date));

    const collectionsTotal = collections.reduce((s, c) => s + (Number(c.amount) || 0), 0);
    const advancesTotal = bookings.reduce((s, b) => s + (Number(b.advanceAmount) || 0), 0);
    res.json({
      rows,
      count: rows.length,
      total: collectionsTotal + advancesTotal,
      collectionsTotal,
      advancesTotal,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Collections, newest first. With ?page / ?summary / ?export / ?from / ?search /
//          ?sort … (the Accounts screens) it is filtered, sorted and paged on the server —
//          see services/financeList.js. Without them, the plain list older callers expect.
export const getCollections = async (req, res) => {
  try {
    if (isNewStyleQuery(req.query)) {
      return res.json(await runFinanceList({ kind: 'collection', query: req.query, user: req.user, populate: collectionPopulate }));
    }
    const { status, bookingId, trialId, employeeId, paymentMode, startDate, endDate } = req.query;
    const filter = {};
    if (status) filter.status = status;
    if (bookingId) filter.bookingId = bookingId;
    if (trialId) filter.trialId = trialId;
    
    // Role-based scoping
    if (req.user && (req.user.role === 'artist' || req.user.role === 'driver')) {
      filter.employeeId = req.user.employeeId;
    } else if (employeeId) {
      filter.employeeId = employeeId;
    }

    if (paymentMode) filter.paymentMode = paymentMode;
    
    if (startDate || endDate) {
      filter.date = {};
      if (startDate) filter.date.$gte = new Date(startDate);
      if (endDate) {
        const end = new Date(endDate);
        end.setHours(23, 59, 59, 999);
        filter.date.$lte = end;
      }
    }

    const collections = await Collection.find(filter)
      .populate(collectionPopulate)
      .sort({ date: -1, createdAt: -1 });
    res.json(collections);
  } catch (error) {
    res.status(error instanceof QueryError ? error.status : 500).json({ message: error.message });
  }
};

export const createCollection = async (req, res) => {
  const { bookingId, trialId, employeeId, amount, date, paymentMode, notes, attachmentUrl } = req.body;

  try {
    // A collection must attach to a booking OR a trial.
    if (!bookingId && !trialId) {
      return res
        .status(400)
        .json({ message: 'Select a booking or a trial to collect against.' });
    }

    let finalEmployeeId = employeeId;
    if (req.user && (req.user.role === 'artist' || req.user.role === 'driver')) {
      finalEmployeeId = req.user.employeeId;
    }

    const amountNum = Number(amount) || 0;

    const collection = new Collection({
      bookingId: bookingId || null,
      trialId: trialId || null,
      employeeId: finalEmployeeId,
      amount: amountNum,
      date: date ?? new Date(),
      paymentMode: paymentMode ?? 'cash',
      notes: notes ?? '',
      attachmentUrl: attachmentUrl || null,
    });

    await collection.save();

    // Notify Accounts + Admins that a payment came in.
    await notifyRoles({
      roles: ['accounts', 'finance_head', 'admin'],
      type: 'payment_received',
      title: 'Payment received',
      body: `A payment of ₹${amountNum.toLocaleString('en-IN')} was recorded.`,
      link: '/accounts/artist-collections',
      createdBy: req.user?._id ?? null,
      excludeUserId: req.user?._id ?? null,
    });

    const populated = await Collection.findById(collection._id).populate(collectionPopulate);
    res.status(201).json(populated);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

const VERIFIER_ROLES = new Set(['admin', 'accounts', 'finance_head']);
const canVerify = (user) => !user || VERIFIER_ROLES.has(user.role);

/**
 * Verify or reject one collection: where the money landed (when verified), the booking's collected total, the ledger.
 * [body] { status, verifiedBy?, verifiedAt?, moneyAccountId?, paymentMode?, paymentRef? }. → an error message, or null when done.
 */
const settleCollection = async (collection, body, user) => {
  const { status, verifiedBy, verifiedAt } = body;
  if (!['verified', 'rejected'].includes(status)) return 'Invalid status';

  collection.status = status;
  collection.verifiedBy = verifiedBy || user?._id || null;
  collection.verifiedAt = verifiedAt ? new Date(verifiedAt) : new Date();

  // Where the money landed (approval popup): bank / cash account + mode.
  if (status === 'verified') {
    const err = await applyMoneyAccount(collection, body, {
      modeField: 'paymentMode',
      modes: ['cash', 'upi', 'bank_transfer', 'other'],
    });
    if (err) return err;
  }

  await collection.save();

  // ─── Sync booking.collectedAmount ─────────────────────────────────────────
  // After any status change (verified or rejected), recalculate the total of
  // all *verified* collections for this booking and persist it so the invoice
  // screen always has an accurate balance without a separate query.
  await syncBookingCollectedAmount(collection.bookingId);
  // ──────────────────────────────────────────────────────────────────────────

  // Post to the ledger (verified → receipt voucher; rejected → clear any
  // prior entry). Best-effort — a ledger hiccup never blocks verification.
  await safePost(() => postDoc('Collection', collection.toObject(), user?._id || null));
  return null;
};

export const verifyCollection = async (req, res) => {
  try {
    if (!canVerify(req.user)) {
      return res.status(403).json({ message: 'Not authorized to verify collections' });
    }

    const collection = await Collection.findById(req.params.id);
    if (!collection) {
      return res.status(404).json({ message: 'Collection not found' });
    }

    const err = await settleCollection(collection, req.body ?? {}, req.user);
    if (err) return res.status(400).json({ message: err });

    const populated = await Collection.findById(collection._id).populate(collectionPopulate);
    res.json(populated);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// ── Month check (Artist Finance) ─────────────────────────────────────────────
// Every work of a month and the balance its artists should bring back: logged or not, checked or not, and what is still to
// come. Rules in utils/collectionCheck.js.

const MONTH_CHECK_CAP = 3000;
const BULK_CAP = 500;
const COLLECTION_DUE = 'collection_due';

/// IST days [from, to] from ?month=YYYY-MM, or ?from=&to= (days). → { from, to } or an error message.
const monthCheckRange = (q) => {
  if (q.month) {
    const m = /^(\d{4})-(\d{2})$/.exec(String(q.month));
    if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return { error: 'month must be YYYY-MM' };
    const last = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
    return { from: `${m[1]}-${m[2]}-01`, to: `${m[1]}-${m[2]}-${String(last).padStart(2, '0')}` };
  }
  const from = parseDayParam(q.from);
  const to = parseDayParam(q.to);
  if (!from || !to) return { error: 'Give a month (YYYY-MM), or from and to (YYYY-MM-DD)' };
  if (from > to) return { error: 'from must be on or before to' };
  if (Date.parse(to) - Date.parse(from) > 400 * 86400000) return { error: 'Pick at most about a year' };
  return { from, to };
};

/// When each booking's artists were last reminded to log its balance (one query).
const lastReminders = async (bookingIds) => {
  if (!bookingIds.length) return new Map();
  const rows = await Notification.aggregate([
    { $match: { type: COLLECTION_DUE, bookingId: { $in: bookingIds.map((id) => new mongoose.Types.ObjectId(id)) } } },
    { $group: { _id: '$bookingId', at: { $max: '$createdAt' } } },
  ]);
  return new Map(rows.map((r) => [String(r._id), r.at]));
};

/**
 * @desc   The month check: every work whose balance falls due in the month (its last work day), what was expected, what the artists
 *         logged, what Accounts verified — with the month's totals, the forecast (works still ahead) and a per-artist table.
 *         ?month=YYYY-MM or ?from=&to= (IST days) · &employeeId= (works that artist is on, or logged for) · &search= (client / booking
 *         no. / phone). The state chips are filtered in the app — every row of the month comes back.
 * @route  GET /api/collections/month-check
 * @access Accounts / Finance head / admin
 */
export const getMonthCheck = async (req, res) => {
  try {
    if (!canVerify(req.user)) return res.status(403).json({ message: 'Only Accounts can see the month check' });
    const range = monthCheckRange(req.query);
    if (range.error) return res.status(400).json({ message: range.error });
    const { from, to } = range;
    const { employeeId } = req.query;
    if (employeeId && !mongoose.isValidObjectId(employeeId)) return res.status(400).json({ message: 'That artist is not valid' });

    // Any booking with a day in the range; the due day (its last day) is checked on the rows.
    const toNext = addDays(to, 1);
    const bookings = await Booking.find({
      $or: [
        { selectedDates: { $elemMatch: { $gte: from, $lt: toNext } } },
        { 'bookingItems.selectedDates': { $elemMatch: { $gte: from, $lt: toNext } } },
        { serviceStart: { $gte: istStart(from), $lte: istEnd(to) } },
      ],
    })
      .select('bookingNumber customerName phone service status selectedDates bookingItems.selectedDates bookingItems.assignedStaff assignedStaff serviceStart bookingDate totalPrice discountAmount advanceAmount')
      .limit(MONTH_CHECK_CAP)
      .lean();
    const ids = bookings.map((b) => b._id);
    const [collections, reminded] = await Promise.all([
      Collection.find({ bookingId: { $in: ids } })
        .populate('employeeId', 'name')
        .populate('verifiedBy', 'name')
        .select('bookingId employeeId amount date paymentMode status verifiedBy attachmentUrl notes')
        .lean(),
      lastReminders(ids.map(String)),
    ]);
    const today = todayIst();
    let rows = checkRows({ bookings, collections, from, to, today, reminded });
    if (employeeId) rows = rows.filter((r) => rowHasArtist(r, String(employeeId)));
    const q = String(req.query.search ?? '').trim();
    if (q) {
      const rx = new RegExp(escapeRegex(q), 'i');
      rows = rows.filter((r) => rx.test(r.customerName) || rx.test(r.bookingNumber) || rx.test(r.phone));
    }
    res.json({
      from,
      to,
      today,
      totals: checkTotals(rows),
      byArtist: checkByArtist(rows),
      rows,
      truncated: bookings.length >= MONTH_CHECK_CAP,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

/**
 * @desc   "Verify all": verify many PENDING collections at once. Each goes to the Bank & Cash account chosen for its payment mode, and
 *         is approved on its own payment date unless one date is given.
 *         Body { ids: [...], accounts: { cash, upi, bank_transfer, other }, verifiedAt? }
 *         → { verified: [ids], skipped: [{ id, reason }], amount }
 * @route  POST /api/collections/verify-bulk
 * @access Accounts / Finance head / admin
 */
export const verifyCollectionsBulk = async (req, res) => {
  try {
    if (!canVerify(req.user)) return res.status(403).json({ message: 'Not authorized to verify collections' });
    const raw = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    const ids = [...new Set(raw)].filter((id) => mongoose.isValidObjectId(id));
    if (!ids.length) return res.status(400).json({ message: 'Choose the collections to verify' });
    if (ids.length > BULK_CAP) return res.status(400).json({ message: `At most ${BULK_CAP} at a time` });
    const oneDate = req.body?.verifiedAt ? new Date(req.body.verifiedAt) : null;
    if (oneDate && Number.isNaN(oneDate.getTime())) return res.status(400).json({ message: 'That date is not valid' });

    const found = await Collection.find({ _id: { $in: ids } });
    const byId = new Map(found.map((c) => [String(c._id), c]));
    const verified = [];
    const skipped = [];
    let amount = 0;
    for (const id of ids) {
      const c = byId.get(id);
      if (!c) {
        skipped.push({ id, reason: 'Not found' });
        continue;
      }
      if (c.status !== 'pending') {
        skipped.push({ id, reason: `Already ${c.status}` });
        continue;
      }
      const moneyAccountId = accountForMode(req.body?.accounts, c.paymentMode || 'cash');
      const err = await settleCollection(
        c,
        { status: 'verified', verifiedAt: oneDate ?? c.date ?? new Date(), moneyAccountId: moneyAccountId || undefined, paymentMode: c.paymentMode },
        req.user,
      );
      if (err) {
        skipped.push({ id, reason: err });
        continue;
      }
      verified.push(id);
      amount += Number(c.amount) || 0;
    }
    res.json({ verified, skipped, amount: Math.round(amount * 100) / 100 });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

/**
 * @desc   Remind the artists of works whose balance is not logged: an in-app notice to the lead artist(s) of each booking, once a day
 *         per booking. Body { bookingIds: [...] } → { reminded: n, people: n, skipped: [{ bookingId, reason }] }
 * @route  POST /api/collections/month-check/remind
 * @access Accounts / Finance head / admin
 */
export const remindCollections = async (req, res) => {
  try {
    if (!canVerify(req.user)) return res.status(403).json({ message: 'Only Accounts can send these reminders' });
    const raw = Array.isArray(req.body?.bookingIds) ? req.body.bookingIds.map(String) : [];
    const ids = [...new Set(raw)].filter((id) => mongoose.isValidObjectId(id));
    if (!ids.length) return res.status(400).json({ message: 'Choose the works to remind about' });
    if (ids.length > BULK_CAP) return res.status(400).json({ message: `At most ${BULK_CAP} at a time` });

    const [bookings, sentToday] = await Promise.all([
      Booking.find({ _id: { $in: ids } })
        .select('bookingNumber customerName selectedDates bookingItems.selectedDates bookingItems.assignedStaff assignedStaff serviceStart bookingDate totalPrice discountAmount advanceAmount status')
        .lean(),
      Notification.find({ type: COLLECTION_DUE, bookingId: { $in: ids }, createdAt: { $gte: istStart(todayIst()) } }).select('bookingId').lean(),
    ]);
    const already = new Set(sentToday.map((n) => String(n.bookingId)));
    const byId = new Map(bookings.map((b) => [String(b._id), b]));
    const skipped = [];
    let reminded = 0;
    const people = new Set();
    for (const id of ids) {
      const b = byId.get(id);
      if (!b) {
        skipped.push({ bookingId: id, reason: 'Not found' });
        continue;
      }
      if (already.has(id)) {
        skipped.push({ bookingId: id, reason: 'Already reminded today' });
        continue;
      }
      const who = responsibleOf(b);
      const users = await getUserIdsByEmployeeIds(who.map((a) => a.employeeId));
      if (!users.length) {
        skipped.push({ bookingId: id, reason: who.length ? 'The artist has no login' : 'No artist on this work' });
        continue;
      }
      const due = dueDayOf(b);
      const expected = expectedOf(b);
      await notify({
        recipients: users,
        type: COLLECTION_DUE,
        title: 'Log the balance you collected',
        body: `${b.customerName || 'A client'}${b.bookingNumber ? ` (${b.bookingNumber})` : ''}${due ? ` · work on ${due}` : ''}: ₹${expected.toLocaleString('en-IN')} balance — add it in Finance → Collections.`,
        bookingId: b._id,
        link: '/finance',
        createdBy: req.user?._id ?? null,
        excludeUserId: req.user?._id ?? null,
        copyAdmins: false,
      });
      reminded += 1;
      for (const u of users) people.add(String(u));
    }
    res.json({ reminded, people: people.size, skipped });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const deleteCollection = async (req, res) => {
  try {
    const collection = await Collection.findById(req.params.id);
    if (!collection) {
      return res.status(404).json({ message: 'Collection not found' });
    }

    if (req.user && (req.user.role === 'artist' || req.user.role === 'driver') && String(collection.employeeId) !== String(req.user.employeeId)) {
      return res.status(403).json({ message: 'Not authorized to delete this collection' });
    }

    // Restriction removed as per user request: Admin/Accounts need to be able to delete entries.
    /*
    if (collection.status === 'verified') {
      return res.status(400).json({ message: 'Cannot delete a verified collection' });
    }
    */

    const bookingId = collection.bookingId;
    await collection.deleteOne();
    await safePost(() => unpostDoc('Collection', collection._id));

    // ─── Sync booking.collectedAmount after deletion ───────────────────────────
    // If the deleted collection was verified, the booking balance must be updated.
    await syncBookingCollectedAmount(bookingId);
    // ──────────────────────────────────────────────────────────────────────────

    res.json({ message: 'Collection removed' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

/// Edits a collection. An artist/driver may only edit their OWN pending entry —
/// once Accounts verifies or rejects it the record is locked so the audited
/// figure cannot be changed underneath them. Admin/Accounts can edit any entry.
export const updateCollection = async (req, res) => {
  try {
    const collection = await Collection.findById(req.params.id);
    if (!collection) {
      return res.status(404).json({ message: 'Collection not found' });
    }

    const role = req.user?.role;
    const isOwnerRole = role === 'artist' || role === 'driver';

    if (isOwnerRole) {
      if (String(collection.employeeId) !== String(req.user.employeeId)) {
        return res
          .status(403)
          .json({ message: 'Not authorized to edit this collection' });
      }
      if (collection.status !== 'pending') {
        return res.status(400).json({
          message: `This collection has already been ${collection.status} by Accounts and can no longer be edited.`,
        });
      }
    }

    const { amount, date, paymentMode, notes, attachmentUrl } = req.body;
    if (amount !== undefined) collection.amount = Number(amount) || 0;
    if (date !== undefined) collection.date = date;
    if (paymentMode !== undefined) collection.paymentMode = paymentMode;
    if (notes !== undefined) collection.notes = notes ?? '';
    if (attachmentUrl !== undefined) collection.attachmentUrl = attachmentUrl ?? null;

    await collection.save();

    if (collection.status === 'verified') {
      await syncBookingCollectedAmount(collection.bookingId);
      await safePost(() => postDoc('Collection', collection.toObject(), req.user?._id || null));
    }

    const populated = await Collection.findById(collection._id).populate(collectionPopulate);
    res.json(populated);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};
