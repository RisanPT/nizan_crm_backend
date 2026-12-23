// The bride's booking page and what happens with it (rules: utils/bridalDetails.js, page: utils/clientJourneyPage.js).
//   Public (her 48-character link): every upcoming booking of her phone number — check, fill in, upload photos, ask for a change / add-on.
//   CRM team + management: see it, approve or reject, record voice notes for the artists.
//   The booking's own artists: only what was approved + the voice notes, and "I have checked this".
import Booking from '../models/Booking.js';
import BridalDetails from '../models/BridalDetails.js';
import ClientMessage from '../models/ClientMessage.js';
import CrmCase from '../models/CrmCase.js';
import AddonService from '../models/AddonService.js';
import { crmViewerOf } from '../utils/crmAccess.js';
import { mayReadCare } from '../utils/crmCare.js';
import { workDaysOf, workRangeFilter } from '../utils/galleryWorks.js';
import { VERIFY_DAYS, bookingFacts, journeyEligible } from '../utils/clientJourney.js';
import { journeyConfirmPage, journeyPageGone } from '../utils/clientJourneyPage.js';
import { addDays, todayIst } from '../utils/istDate.js';
import {
  CHANGE_TOPICS, MAX_PER_KIND, MAX_UPLOADS, MAX_VOICES, PHOTO_KINDS,
  artistView, crmView, missingOf, parseAnswers, verificationStatus, waitingForCrm,
} from '../utils/bridalDetails.js';
import { bridalStore } from '../utils/bridalMedia.js';
import { openCase } from '../services/crmCases.js';
import { crmHeadIds, crmTeamUsers } from '../services/crmTeam.js';
import { getUserIdsByEmployeeIds, notify, NOTIFICATION_TYPES } from '../utils/notify.js';
import { fail, idOf, isId, mayWrite, route } from './crmHttp.js';

const FIELDS =
  'bookingNumber customerName email phone secondaryContact status workType bookingType influencerWork legacyBooking selectedDates serviceStart bookingDate service bookingItems assignedStaff addons address district mapUrl totalPrice advanceAmount discountAmount crmOwnerId crmOwnerName salesPersonId';

const MAX_BOOKINGS = 10;
const TELL_GAP_MS = 10 * 60 * 1000;
const supportPhone = () => String(process.env.SUPPORT_PHONE || '').trim();
const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** Still hers to fill in: confirmed, paying, and its last day is not over. */
const isOpen = (b) => journeyEligible(b) && workDaysOf(b).at(-1) >= todayIst();

// ── her page ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Her link → { first, bookings }: the booking it was sent for, and every open booking of the same phone number (soonest first). */
const loadLink = async (token) => {
  if (!/^[a-f0-9]{48}$/.test(String(token ?? ''))) return null;
  const msg = await ClientMessage.findOne({ token, kind: 'verification' }).lean();
  const first = msg ? await Booking.findById(msg.booking).select(FIELDS).lean() : null;
  if (!first) return null;
  const digits = String(first.phone ?? '').replace(/\D/g, '').slice(-10);
  const same =
    digits.length === 10
      ? await Booking.find({ $and: [{ phone: { $regex: `${digits.split('').join('\\D*')}\\D*$` } }, { status: { $regex: /^confirmed$/i } }, workRangeFilter(todayIst(), '')] })
          .select(FIELDS)
          .limit(MAX_BOOKINGS)
          .lean()
      : [];
  const all = [first, ...same.filter((b) => idOf(b) !== idOf(first))].filter(isOpen);
  all.sort((a, b) => workDaysOf(a)[0].localeCompare(workDaysOf(b)[0]));
  return { first, bookings: all };
};

/** Guard for the POSTs of her page (before any file is read): sets req.bride = { booking } — one of HER open bookings. */
export const brideGuard = async (req, res, next) => {
  try {
    const link = await loadLink(req.params.token);
    if (!link) return res.status(404).json({ message: 'This link is not valid.' });
    const booking = link.bookings.find((b) => idOf(b) === String(req.params.bookingId));
    if (!booking) return res.status(400).json({ message: 'This booking can no longer be changed here. Please call us.' });
    req.bride = { booking };
    next();
  } catch (e) {
    res.status(500).json({ message: 'Something went wrong. Please try again.' });
  }
};

/** Her record for [booking], made when first needed. */
const detailsDoc = async (bookingId) => {
  const make = () => BridalDetails.findOneAndUpdate({ booking: bookingId }, { $setOnInsert: { booking: bookingId } }, { upsert: true, new: true });
  try {
    return await make();
  } catch (e) {
    if (e?.code !== 11000) throw e;
    return make();
  }
};

/** The booking's CRM owner and the CRM Heads; with no owner, the whole CRM team. */
const crmFor = async (booking) => (booking.crmOwnerId ? [booking.crmOwnerId, ...(await crmHeadIds())] : (await crmTeamUsers()).map((u) => u._id));

/** Tells the booking's CRM owner and the CRM Heads (no owner: the whole team) that something waits — at most every 10 minutes. */
const tellCrm = async (booking) => {
  const now = new Date();
  const won = await BridalDetails.updateOne(
    { booking: booking._id, $or: [{ toldAt: null }, { toldAt: { $lt: new Date(now.getTime() - TELL_GAP_MS) } }] },
    { $set: { toldAt: now } }
  );
  if (!won.modifiedCount) return;
  await notify({
    recipients: await crmFor(booking),
    type: NOTIFICATION_TYPES.BRIDAL_DETAILS,
    title: `Bride's details to approve: ${booking.customerName}`,
    body: `#${booking.bookingNumber ?? ''} — she filled in her booking page. Check it and approve it for the artists.`,
    bookingId: booking._id,
    link: `/booking/manage/${idOf(booking)}`,
  });
};

// @route GET /api/client-journey/confirm/:token (public)
export const getConfirmPage = async (req, res) => {
  try {
    const link = await loadLink(req.params.token);
    if (!link) return res.status(404).send(journeyPageGone('This link is not valid.'));
    if (!link.bookings.length) return res.send(journeyPageGone('This booking can no longer be changed here. Please call us.'));
    const [details, addons] = await Promise.all([
      BridalDetails.find({ booking: { $in: link.bookings.map((b) => b._id) } }).lean(),
      AddonService.find({ status: 'active' }).select('name').sort({ name: 1 }).lean(),
    ]);
    res.set('Cache-Control', 'no-store');
    return res.send(
      journeyConfirmPage({
        bookings: link.bookings.map((b) => ({ booking: b, facts: bookingFacts(b), details: details.find((d) => idOf(d.booking) === idOf(b)) ?? null })),
        customerName: link.first.customerName,
        addonNames: [...new Set(addons.map((a) => clean(a.name, 120)).filter(Boolean))],
        supportPhone: supportPhone(),
      })
    );
  } catch (error) {
    console.error('booking page:', error);
    return res.status(500).send(journeyPageGone('Something went wrong. Please try again.'));
  }
};

const saveResponse = (booking, response) =>
  ClientMessage.updateOne({ booking: booking._id, kind: 'verification', key: workDaysOf(booking)[0] }, { $set: response });

// @route POST /api/client-journey/confirm/:token/:bookingId/details { confirmed, days, addons, extraPhone, extension, requirements } (public)
// Accepted only when she confirms the booking details and nothing is missing, photos included.
export const postDetails = route(async (req, res) => {
  const { booking } = req.bride;
  const { answers, error } = parseAnswers(req.body, booking);
  if (error) fail(400, error);
  const doc = await detailsDoc(booking._id);
  const missing = missingOf({ answers, photos: doc.photos }, booking);
  if (missing.length) fail(400, `Please fill in: ${missing.join(', ')}.`);
  if (req.body?.confirmed !== true) fail(400, 'Please tick that your booking details are correct.');
  const now = new Date();
  await BridalDetails.updateOne({ booking: booking._id }, { $set: { answers, submittedAt: now, confirmedKey: workDaysOf(booking)[0], confirmedAt: now }, $inc: { rev: 1 } });
  await saveResponse(booking, { response: { answer: 'correct', note: '', at: now, ip: '' } });
  await tellCrm(booking);
  res.json({ ok: true });
});

/** A change / add-on request → a CRM case; asked again while that case is open, it is added to it. */
const openRequest = async (booking, { kind, topic, title, note, urgent }) => {
  const doc = await detailsDoc(booking._id);
  const last = [...(doc.requests ?? [])].reverse().find((r) => r.kind === kind && r.caseId);
  let caseId = null;
  if (last) {
    const upd = await CrmCase.updateOne(
      { _id: last.caseId, status: { $in: ['open', 'in_progress'] } },
      { $push: { activities: { type: 'note', text: `Client asked again: ${note}`, at: new Date(), byName: 'Client (booking page)' } }, ...(urgent ? { $set: { priority: 'high' } } : {}) }
    );
    if (upd.modifiedCount) caseId = last.caseId;
  }
  const facts = bookingFacts(booking);
  const opened = caseId
    ? null
    : await openCase(
        {
          kind: 'follow_up',
          origin: 'client_journey',
          priority: urgent ? 'high' : 'normal',
          title: `${title}: ${booking.customerName}`,
          description: `Sent from her booking page:\n${note}\n\nBooking #${facts.bookingNumber} · ${facts.datesText} · ${facts.packagesText} · ${facts.venue}`,
          customerName: booking.customerName ?? '',
          phone: booking.phone ?? '',
          bookingId: booking._id,
          ownerId: booking.crmOwnerId ?? null,
          ownerName: booking.crmOwnerName ?? '',
        },
        null
      );
  caseId = caseId ?? opened._id;
  await BridalDetails.updateOne({ booking: booking._id }, { $push: { requests: { $each: [{ kind, topic, note, caseId, at: new Date() }], $slice: -50 } } });
  // a new case already told its owner (openCase); a second request tells the owner here
  const recipients = [...(await crmFor(booking)), booking.salesPersonId].filter(Boolean);
  await notify({
    recipients: recipients.filter((id) => !opened || idOf(id) !== idOf(booking.crmOwnerId ?? 'none')),
    type: NOTIFICATION_TYPES.CRM_CASE_OPENED,
    title: `${title}: ${booking.customerName}`,
    body: note.slice(0, 180),
    bookingId: booking._id,
    link: `/crm/cases/${caseId}`,
  });
  return caseId;
};

// @route POST /api/client-journey/confirm/:token/:bookingId/change { topic, note } (public)
export const postChange = route(async (req, res) => {
  const { booking } = req.bride;
  const topic = Object.hasOwn(CHANGE_TOPICS, String(req.body?.topic ?? '')) ? String(req.body.topic) : '';
  const note = clean(req.body?.note, 1000);
  if (!topic) fail(400, 'Please choose what should change.');
  if (note.length < 3) fail(400, 'Please tell us what to change.');
  const urgent = topic === 'date' || topic === 'time';
  const caseId = await openRequest(booking, { kind: 'change', topic, title: `${CHANGE_TOPICS[topic]} change request`, note: `${CHANGE_TOPICS[topic]}: ${note}`, urgent });
  await saveResponse(booking, { response: { answer: 'change', note: `${CHANGE_TOPICS[topic]}: ${note}`, at: new Date(), ip: '' }, caseId });
  res.json({ ok: true });
});

// @route POST /api/client-journey/confirm/:token/:bookingId/addon { service, persons, when, place, note } (public) — a request only
export const postAddon = route(async (req, res) => {
  const { booking } = req.bride;
  const service = clean(req.body?.service, 120);
  if (!service || !(await AddonService.exists({ name: service, status: 'active' }))) fail(400, 'Please choose an add-on.');
  const persons = Math.min(50, Math.max(1, Math.round(Number(req.body?.persons) || 1)));
  const note = [
    `${service} × ${persons}`,
    clean(req.body?.when, 120) && `when: ${clean(req.body.when, 120)}`,
    clean(req.body?.place, 300) && `where: ${clean(req.body.place, 300)}`,
    clean(req.body?.note, 500),
  ].filter(Boolean).join(' · ');
  await openRequest(booking, { kind: 'addon', topic: service, title: 'Add-on request', note, urgent: false });
  res.json({ ok: true });
});

// @route POST /api/client-journey/confirm/:token/:bookingId/photo  multipart: kind, photo (public)
export const postPhoto = route(async (req, res) => {
  const { booking } = req.bride;
  const kind = String(req.body?.kind ?? '');
  if (!Object.hasOwn(PHOTO_KINDS, kind)) fail(400, 'Please choose which photo this is.');
  if (!req.file) fail(400, 'Please choose a photo.');
  const doc = await detailsDoc(booking._id);
  if (doc.photos.filter((p) => p.kind === kind && p.status !== 'rejected').length >= MAX_PER_KIND) fail(400, `Up to ${MAX_PER_KIND} photos here. Remove one first.`);
  // counted before the upload, so the link cannot be used to fill the storage
  const room = await BridalDetails.updateOne({ booking: booking._id, uploads: { $lt: MAX_UPLOADS } }, { $inc: { uploads: 1 } });
  if (!room.modifiedCount) fail(400, 'Too many photos were uploaded here. Please send the rest to us on WhatsApp.');
  let up;
  try {
    up = await bridalStore.uploadPhoto(req.file.buffer);
  } catch (e) {
    console.error('bridal photo upload:', e?.message || e);
    fail(400, 'This photo could not be read. Please try another one.');
  }
  const saved = await BridalDetails.findOneAndUpdate({ booking: booking._id }, { $push: { photos: { kind, ...up, status: 'pending', at: new Date() } } }, { new: true });
  if (saved.submittedAt) await tellCrm(booking); // before that, the CRM is told once: when she submits
  res.json({ ok: true, photo: { id: idOf(saved.photos.at(-1)), url: up.url } });
});

// @route POST /api/client-journey/confirm/:token/:bookingId/photo/remove { id } (public) — not once it is approved
export const postRemovePhoto = route(async (req, res) => {
  const { booking } = req.bride;
  if (!isId(req.body?.id)) fail(400, 'Photo not found.');
  const doc = await BridalDetails.findOneAndUpdate(
    { booking: booking._id, photos: { $elemMatch: { _id: req.body.id, status: { $ne: 'approved' } } } },
    { $pull: { photos: { _id: req.body.id } }, $inc: { __v: 1 } } // __v: an approval saved at the same moment must not hit another photo
  );
  if (!doc) fail(400, 'This photo is approved already. Please ask us to change it.');
  await bridalStore.destroyPhoto(doc.photos.find((p) => idOf(p) === String(req.body.id))?.publicId);
  res.json({ ok: true });
});

// ── the CRM ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const loadStaff = async (req, { write = false } = {}) => {
  const viewer = crmViewerOf(req.user);
  if (viewer === 'none') fail(403, 'This is for the CRM team.');
  if (write && !mayWrite(viewer)) fail(403, 'This login can only look.');
  if (!isId(req.params.bookingId)) fail(404, 'Booking not found.');
  const booking = await Booking.findById(req.params.bookingId).select(FIELDS).lean();
  if (!booking) fail(404, 'Booking not found.');
  return { booking, canWrite: mayWrite(viewer) };
};

const answerCrm = async (res, booking, canWrite) => {
  const doc = await BridalDetails.findOne({ booking: booking._id }).lean();
  res.json({ ...crmView(doc, booking), extraPhone: doc?.approved?.extraPhone ?? '', canWrite });
};

/** The artists of [booking] (drivers left out). */
const artistIdsOf = (booking) => [
  ...new Set(
    [...(booking.assignedStaff ?? []), ...(booking.bookingItems ?? []).flatMap((i) => i.assignedStaff ?? [])]
      .filter((s) => s?.employeeId && s.roleType !== 'driver')
      .map((s) => idOf(s.employeeId))
  ),
];

const tellArtists = async (booking, title, body, user) =>
  notify({
    recipients: await getUserIdsByEmployeeIds(artistIdsOf(booking)),
    type: NOTIFICATION_TYPES.BRIDAL_DETAILS,
    title: `${title}: ${booking.customerName}`,
    body,
    bookingId: booking._id,
    link: '/works',
    createdBy: user?._id ?? null,
    excludeUserId: user?._id ?? null,
  });

/** So a second message goes out as soon as she sends something new after the CRM has looked. */
const clearTold = async (bookingId) => {
  const d = await BridalDetails.findOne({ booking: bookingId }).lean();
  if (d && !waitingForCrm(d)) await BridalDetails.updateOne({ _id: d._id }, { $set: { toldAt: null } });
};

const MAX_LIST = 1000;

/**
 * @route GET /api/client-journey/verifications (CRM team, management; leadership reads) — every coming confirmed booking with where its
 * verification stands (utils/bridalDetails.js verificationStatus), the soonest first. The app filters and searches in it.
 */
export const listVerifications = route(async (req, res) => {
  const today = todayIst();
  const rows = await Booking.find({ $and: [{ status: { $regex: /^confirmed$/i } }, workRangeFilter(today, '')] })
    .select(FIELDS)
    .limit(MAX_LIST)
    .lean();
  const bookings = rows.filter(isOpen);
  const ids = bookings.map((b) => b._id);
  const [details, messages] = await Promise.all([
    BridalDetails.find({ booking: { $in: ids } }).lean(),
    ClientMessage.find({ booking: { $in: ids }, kind: 'verification' }).select('booking status lastTriedAt').lean(),
  ]);
  const detailsOf = new Map(details.map((d) => [idOf(d.booking), d]));
  const messagesOf = new Map();
  for (const m of messages) messagesOf.set(idOf(m.booking), [...(messagesOf.get(idOf(m.booking)) ?? []), m]);
  const items = bookings.map((b) => {
    const d = detailsOf.get(idOf(b)) ?? null;
    const msgs = messagesOf.get(idOf(b)) ?? [];
    const sent = msgs.find((m) => m.status === 'sent');
    const days = workDaysOf(b);
    return {
      bookingId: idOf(b),
      bookingNumber: b.bookingNumber ?? '',
      client: b.customerName ?? '',
      phone: b.phone ?? '',
      day: days[0],
      moreDays: days.length - 1,
      packages: bookingFacts(b).packagesText,
      ownerName: b.crmOwnerName ?? '',
      mine: Boolean(b.crmOwnerId) && idOf(b.crmOwnerId) === idOf(req.user),
      status: verificationStatus({ details: d, booking: b, sent: Boolean(sent), today }),
      sendsOn: addDays(days[0], -VERIFY_DAYS),
      sentAt: sent?.lastTriedAt ?? null,
      failed: !sent && msgs.some((m) => m.status === 'failed'),
      submittedAt: d?.submittedAt ?? null,
      missing: d?.submittedAt ? missingOf(d, b) : [],
    };
  });
  items.sort((x, y) => x.day.localeCompare(y.day) || x.client.localeCompare(y.client));
  const counts = { later: 0, not_sent: 0, pending: 0, review: 0, verified: 0 };
  for (const i of items) counts[i.status] += 1;
  res.json({ items, counts, canWrite: mayWrite(req.crmViewer) });
});

// @route GET /api/client-journey/booking/:bookingId/details (CRM team, management; leadership reads)
export const getDetails = route(async (req, res) => {
  const { booking, canWrite } = await loadStaff(req);
  await answerCrm(res, booking, canWrite);
});

// @route POST /api/client-journey/booking/:bookingId/details/approve { rev, photoIds } — her answers as shown (rev) + the photos shown
export const postApprove = route(async (req, res) => {
  const { booking, canWrite } = await loadStaff(req, { write: true });
  const doc = await BridalDetails.findOne({ booking: booking._id });
  if (!doc) fail(400, 'The client has not filled in anything yet.');
  if (Number(req.body?.rev) !== doc.rev) fail(409, 'The client has just changed her answers. Reload and check them again.');
  const now = new Date();
  const ids = new Set((Array.isArray(req.body?.photoIds) ? req.body.photoIds : []).map(String));
  const newAnswers = doc.rev > doc.approvedRev;
  let photos = 0;
  for (const p of doc.photos) {
    if (p.status !== 'pending' || !ids.has(idOf(p))) continue;
    p.status = 'approved';
    p.reason = '';
    p.reviewedAt = now;
    p.reviewedByName = req.user?.name ?? '';
    photos += 1;
  }
  if (!newAnswers && !photos) fail(400, 'Nothing is waiting for approval.');
  if (newAnswers) {
    doc.approved = doc.answers?.toObject?.() ?? doc.answers;
    doc.approvedRev = doc.rev;
  }
  doc.approvedAt = now;
  doc.approvedByName = req.user?.name ?? '';
  doc.$inc('version', 1);
  doc.toldAt = null;
  try {
    await doc.save();
  } catch (e) {
    if (e?.name === 'VersionError' || e?.name === 'DocumentNotFoundError') fail(409, 'The client has just changed something. Reload and check again.');
    throw e;
  }
  // her extra number goes on the booking only when it has none — nothing staff typed is replaced
  const extra = newAnswers ? doc.approved.extraPhone : '';
  if (extra) await Booking.updateOne({ _id: booking._id, secondaryContact: { $in: ['', null] } }, { $set: { secondaryContact: extra } });
  await tellArtists(booking, "Bride's details to check", `#${booking.bookingNumber ?? ''} — the CRM approved her details and photos. Open the work in My Works, check them and press "I have checked".`, req.user);
  await answerCrm(res, booking, canWrite);
});

// @route POST /api/client-journey/booking/:bookingId/details/photos/:photoId { status: 'approved'|'rejected', reason }
export const postPhotoStatus = route(async (req, res) => {
  const { booking, canWrite } = await loadStaff(req, { write: true });
  const status = String(req.body?.status ?? '');
  if (!['approved', 'rejected'].includes(status) || !isId(req.params.photoId)) fail(400, 'Choose approve or reject.');
  const before = await BridalDetails.findOneAndUpdate(
    { booking: booking._id, photos: { $elemMatch: { _id: req.params.photoId, status: { $ne: status } } } },
    {
      $set: {
        'photos.$.status': status,
        'photos.$.reason': status === 'rejected' ? clean(req.body?.reason, 200) : '',
        'photos.$.reviewedAt': new Date(),
        'photos.$.reviewedByName': req.user?.name ?? '',
      },
    }
  ).lean();
  const was = before?.photos.find((p) => idOf(p) === String(req.params.photoId))?.status;
  // the artists' view changed: a photo came in, or one they had was taken away
  if (was && (status === 'approved' || was === 'approved')) {
    await BridalDetails.updateOne({ booking: booking._id }, { $inc: { version: 1 } });
    if (status === 'approved') await tellArtists(booking, 'New bride photo', `#${booking.bookingNumber ?? ''} — a photo was approved. Open the work in My Works and check it.`, req.user);
  }
  await clearTold(booking._id);
  await answerCrm(res, booking, canWrite);
});

// @route POST /api/client-journey/booking/:bookingId/voices  multipart: files (one voice note), durationMs, day
export const postVoice = route(async (req, res) => {
  const { booking, canWrite } = await loadStaff(req, { write: true });
  const file = (req.files ?? []).find((f) => /^audio\//.test(f.mimetype));
  if (!file || req.files.length !== 1) fail(400, 'Record one voice note.');
  const day = String(req.body?.day ?? '').trim();
  if (day && !workDaysOf(booking).includes(day)) fail(400, "That day is not one of this booking's work days.");
  const doc = await detailsDoc(booking._id);
  if (doc.voices.length >= MAX_VOICES) fail(400, `Up to ${MAX_VOICES} voice notes. Delete an old one first.`);
  const up = await bridalStore.uploadVoice(file, req.body?.durationMs);
  await BridalDetails.updateOne(
    { booking: booking._id },
    { $push: { voices: { url: up.url, publicId: up.publicId, durationMs: up.durationMs, day, by: req.user?._id ?? null, byName: req.user?.name ?? '', at: new Date() } }, $inc: { version: 1 } }
  );
  await tellArtists(booking, 'New voice note', `#${booking.bookingNumber ?? ''} — ${req.user?.name || 'The CRM'} recorded a voice note about this work. Open it in My Works.`, req.user);
  await answerCrm(res, booking, canWrite);
});

// @route DELETE /api/client-journey/booking/:bookingId/voices/:voiceId — the note and its audio file
export const deleteVoice = route(async (req, res) => {
  const { booking, canWrite } = await loadStaff(req, { write: true });
  if (!isId(req.params.voiceId)) fail(404, 'Voice note not found.');
  const before = await BridalDetails.findOneAndUpdate({ booking: booking._id }, { $pull: { voices: { _id: req.params.voiceId } } }).lean(); // as it was, with the note
  await bridalStore.destroyVoice(before?.voices?.find((v) => idOf(v) === String(req.params.voiceId))?.publicId);
  await answerCrm(res, booking, canWrite);
});

// ── the artists ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

const loadForArtist = async (req) => {
  if (!isId(req.params.bookingId)) fail(404, 'Booking not found.');
  const booking = await Booking.findById(req.params.bookingId).select(FIELDS).lean();
  if (!booking) fail(404, 'Booking not found.');
  const me = idOf(req.user?.employeeId);
  const onTeam = Boolean(me) && artistIdsOf(booking).includes(me);
  if (!onTeam && !mayReadCare({ viewer: crmViewerOf(req.user), employeeId: null, booking })) fail(403, 'Only the artists of this work can see this.');
  return { booking, me, onTeam };
};

// @route GET /api/client-journey/booking/:bookingId/work-details — the booking's artists: approved only
export const getWorkDetails = route(async (req, res) => {
  const { booking, me, onTeam } = await loadForArtist(req);
  const doc = await BridalDetails.findOne({ booking: booking._id }).lean();
  res.json({ ...artistView(doc, me), canCheck: onTeam });
});

// @route POST /api/client-journey/booking/:bookingId/work-details/check { version } — "I have checked this"
export const postCheck = route(async (req, res) => {
  const { booking, me, onTeam } = await loadForArtist(req);
  if (!onTeam) fail(403, 'Only the artists of this work confirm this.');
  const version = Number(req.body?.version);
  const doc = await BridalDetails.findOne({ booking: booking._id }).select('version').lean();
  if (!doc || !version || version !== doc.version) fail(409, 'The details have just changed. Please look at them again.');
  await BridalDetails.updateOne({ _id: doc._id }, { $pull: { checks: { employeeId: me } } });
  await BridalDetails.updateOne({ _id: doc._id }, { $push: { checks: { employeeId: me, name: req.user?.name ?? '', version, at: new Date() } } });
  const now = await BridalDetails.findOne({ _id: doc._id }).lean();
  res.json({ ...artistView(now, me), canCheck: true });
});
