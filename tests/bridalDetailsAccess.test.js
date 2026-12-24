// Who may do what with the bride's details (controllers/bridalDetailsController.js) — the models are stubbed, no database.
//   node --test tests/bridalDetailsAccess.test.js
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import Booking from '../models/Booking.js';
import BridalDetails from '../models/BridalDetails.js';
import ClientMessage from '../models/ClientMessage.js';
import CrmCase from '../models/CrmCase.js';
import User from '../models/User.js';
import Department from '../models/Department.js';
import Notification from '../models/Notification.js';
import { bridalStore } from '../utils/bridalMedia.js';
import { brideGuard, deleteVoice, postVoice, getWorkDetails, listVerifications, postApprove, postChange, postCheck, postDetails, postPhoto } from '../controllers/bridalDetailsController.js';
import { crmGuard } from '../controllers/crmHttp.js';
import { addDays, todayIst } from '../utils/istDate.js';

const B1 = '64b0000000000000000000b1', B2 = '64b0000000000000000000b2', ART = '64b0000000000000000000e1', DRV = '64b0000000000000000000e2';
const day = addDays(todayIst(), 10);
const booking = (over = {}) => ({
  _id: B1, bookingNumber: 'TN-1', customerName: 'Fathima', phone: '98765 43210', status: 'confirmed', selectedDates: [day], bookingItems: [], service: 'Bridal',
  assignedStaff: [{ employeeId: ART, artistName: 'Anu', roleType: 'lead' }, { employeeId: DRV, artistName: 'Dev', roleType: 'driver' }], ...over,
});
const q = (value) => {
  const c = { select: () => c, limit: () => c, sort: () => c, lean: async () => value, then: (ok, no) => Promise.resolve(value).then(ok, no) };
  return c;
};
const call = async (fn, req) => {
  const out = { status: 200, body: null, nexted: false };
  const res = { status: (s) => ((out.status = s), res), json: (b) => ((out.body = b), res), send: (b) => ((out.body = b), res), set: () => res };
  await fn({ params: {}, body: {}, headers: {}, ...req }, res, () => { out.nexted = true; });
  return out;
};
const notified = [];
test.beforeEach(() => {
  notified.length = 0;
  mock.method(User, 'find', () => q([{ _id: '64b0000000000000000000c1', role: 'crm', name: 'Asha' }]));
  mock.method(Department, 'findOne', () => q(null));
  mock.method(Notification, 'insertMany', async (docs) => notified.push(...docs));
});
test.afterEach(() => mock.restoreAll());

test('her link opens only the bookings of her own phone number', async () => {
  mock.method(ClientMessage, 'findOne', () => q({ booking: B1 }));
  mock.method(Booking, 'findById', () => q(booking()));
  let asked;
  mock.method(Booking, 'find', (f) => ((asked = f), q([booking()])));
  const token = 'a'.repeat(48);
  assert.equal((await call(brideGuard, { params: { token, bookingId: B1 } })).nexted, true);
  assert.ok(new RegExp(asked.$and[0].phone.$regex).test('+91 98765-43210'));
  assert.equal((await call(brideGuard, { params: { token, bookingId: B2 } })).status, 400);
  assert.equal((await call(brideGuard, { params: { token: 'zz', bookingId: B1 } })).status, 404);
  // cancelled or over: closed
  Booking.findById.mock.mockImplementation(() => q(booking({ status: 'cancelled' })));
  Booking.find.mock.mockImplementation(() => q([]));
  assert.equal((await call(brideGuard, { params: { token, bookingId: B1 } })).status, 400);
});

test('the artists: her own work only, approved things only; a driver sees nothing', async () => {
  mock.method(Booking, 'findById', () => q(booking()));
  mock.method(BridalDetails, 'findOne', () => q({ _id: 'd', version: 1, answers: { requirements: 'WAITING' }, approved: { requirements: 'OK' }, photos: [{ _id: 'p', kind: 'hair', url: 'SECRET', status: 'pending' }] }));
  const as = (employeeId, role = 'artist') => call(getWorkDetails, { params: { bookingId: B1 }, user: { role, employeeId } });
  const ok = await as(ART);
  assert.equal(ok.status, 200);
  assert.ok(JSON.stringify(ok.body).includes('OK') && !/WAITING|SECRET/.test(JSON.stringify(ok.body)));
  assert.equal((await as(DRV, 'driver')).status, 403);
  assert.equal((await as('64b0000000000000000000e9')).status, 403);
  // "I have checked" on an older version is refused
  assert.equal((await call(postCheck, { params: { bookingId: B1 }, user: { role: 'artist', employeeId: ART }, body: { version: 9 } })).status, 409);
});

test('only the CRM and management approve', async () => {
  for (const [role, open] of [['artist', false], ['sales', false], ['crm', true], ['admin', true]]) {
    assert.equal((await call(crmGuard, { user: { role } })).nexted, open, role);
  }
  mock.method(Booking, 'findById', () => q(booking()));
  assert.equal((await call(postApprove, { params: { bookingId: B1 }, user: { role: 'artist' } })).status, 403);
});

test('approve: exactly what was on screen; an empty extra number is filled; her artists are told', async () => {
  const doc = BridalDetails.hydrate({
    _id: '64b0000000000000000000d1', booking: B1, __v: 0, submittedAt: new Date(), rev: 2, approvedRev: 0, version: 0, uploads: 2, voices: [], checks: [], requests: [], approvedByName: '', confirmedKey: '',
    answers: { days: [{ day, outfit: 'saree', draping: 'yes', getReady: '05:30' }], addons: [], extraPhone: '9847012345', extension: '', requirements: '' },
    photos: [{ _id: '64b0000000000000000000a1', kind: 'hair', url: 'u1', status: 'pending' }, { _id: '64b0000000000000000000a2', kind: 'hair', url: 'u2', status: 'pending' }],
  });
  doc.save = async () => doc;
  mock.method(Booking, 'findById', () => q(booking()));
  const filled = [];
  mock.method(Booking, 'updateOne', async (f, u) => filled.push([f, u]));
  mock.method(BridalDetails, 'findOne', () => { const c = q(doc); c.lean = async () => doc.toObject(); return c; });
  const as = (body) => call(postApprove, { params: { bookingId: B1 }, user: { _id: '64b0000000000000000000c2', role: 'crm', name: 'Asha' }, body });
  assert.equal((await as({ rev: 1, photoIds: [] })).status, 409);
  const r = await as({ rev: 2, photoIds: ['64b0000000000000000000a1'] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.photos.map((p) => p.status), ['approved', 'pending']);
  assert.equal(r.body.answersWaiting, false);
  assert.equal(doc.version, 1);
  assert.deepEqual(filled, [[{ _id: B1, secondaryContact: { $in: ['', null] } }, { $set: { secondaryContact: '9847012345' } }]]);
  assert.ok(notified.some((n) => n.type === 'bridal_details' && n.link === '/works'));
});

test('a second change request joins the open case; a missing topic is refused', async () => {
  const pushes = [];
  mock.method(BridalDetails, 'findOneAndUpdate', async () => ({ requests: [{ kind: 'change', caseId: '64b0000000000000000000f1' }] }));
  mock.method(BridalDetails, 'updateOne', async (f, u) => (pushes.push(u), { modifiedCount: 1 }));
  mock.method(ClientMessage, 'updateOne', async () => ({}));
  mock.method(CrmCase, 'updateOne', async () => ({ modifiedCount: 1 }));
  const created = mock.method(CrmCase, 'create', async () => assert.fail('no new case'));
  const req = (body) => ({ bride: { booking: booking() }, body });
  assert.equal((await call(postChange, req({ note: 'later please' }))).status, 400);
  assert.equal((await call(postChange, req({ topic: 'date', note: 'one day later' }))).status, 200);
  assert.equal(created.mock.callCount(), 0);
  assert.equal(pushes[0].$push.requests.$each[0].topic, 'date');
  assert.ok(notified.length > 0);
});

test('photos: a wrong kind or no file is refused before anything is stored', async () => {
  const req = (body, file) => ({ bride: { booking: booking() }, body, file });
  assert.equal((await call(postPhoto, req({ kind: 'constructor' }, { buffer: Buffer.from('x') }))).status, 400);
  assert.equal((await call(postPhoto, req({ kind: 'hair' }))).status, 400);
});

const FULL = {
  confirmed: true,
  days: [{ day, outfit: 'saree', draping: 'yes', getReady: '05:30', outfitNote: 'Red', place: 'Home', mapUrl: 'https://maps.app.goo.gl/x' }],
  extraPhone: '9847012345', extension: 'none', requirements: 'None',
};
const PHOTOS = ['bride', 'outfit', 'ornaments', 'hair'].map((kind) => ({ kind, status: 'pending' }));

test('her details are saved only when nothing is missing and she confirmed', async () => {
  let photos = PHOTOS.slice(1);
  const saved = [];
  mock.method(BridalDetails, 'findOneAndUpdate', async () => ({ photos }));
  mock.method(BridalDetails, 'updateOne', async (f, u) => (saved.push(u), { modifiedCount: 1 }));
  mock.method(ClientMessage, 'updateOne', async () => ({}));
  const send = (over = {}) => call(postDetails, { bride: { booking: booking() }, body: { ...FULL, ...over } });
  let r = await send();
  assert.deepEqual([r.status, r.body.message], [400, 'Please fill in: your photo.']);
  photos = PHOTOS;
  r = await send({ extension: '' });
  assert.deepEqual([r.status, r.body.message], [400, 'Please fill in: hair extension.']);
  assert.equal((await send({ confirmed: false })).status, 400);
  assert.equal(saved.length, 0);
  assert.equal((await send()).status, 200);
  assert.equal(saved[0].$set.confirmedKey, day);
  assert.ok(notified.some((n) => n.type === 'bridal_details'));
});

test('the verification list: only coming confirmed work, with its label and counts', async () => {
  const far = booking({ _id: B2, bookingNumber: 'TN-2', selectedDates: [addDays(todayIst(), 300)], legacyBooking: true });
  mock.method(Booking, 'find', () => q([far, booking({ crmOwnerId: ART }), booking({ _id: 'x', selectedDates: [addDays(todayIst(), -1)] })]));
  mock.method(BridalDetails, 'find', () => q([]));
  mock.method(ClientMessage, 'find', () => q([{ booking: B1, status: 'sent', lastTriedAt: new Date() }]));
  const r = await call(listVerifications, { user: { _id: ART }, crmViewer: 'member' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.items.map((i) => [i.bookingNumber, i.status, i.mine]), [['TN-1', 'pending', true], ['TN-2', 'later', false]]);
  assert.equal(r.body.items[1].sendsOn, addDays(todayIst(), 270));
  assert.deepEqual(r.body.counts, { later: 1, not_sent: 0, pending: 1, review: 0, verified: 0 });
});

test('a voice note keeps its file id, and deleting it deletes that file only', async () => {
  mock.method(Booking, 'findById', () => q(booking()));
  const V1 = '64b0000000000000000000a7', V2 = '64b0000000000000000000a8';
  const doc = { voices: [{ _id: V1, url: 'u1', publicId: 'chat_audio/one' }, { _id: V2, url: 'u2', publicId: 'chat_audio/two' }] };
  let saved;
  mock.method(BridalDetails, 'findOne', () => q(null));
  mock.method(BridalDetails, 'updateOne', async (f, u) => (saved = u, { modifiedCount: 1 }));
  mock.method(BridalDetails, 'findOneAndUpdate', (f, u) => (u.$pull ? q(doc) : Promise.resolve({ voices: [] })));
  const gone = [];
  mock.method(bridalStore, 'uploadVoice', async () => ({ url: 'u3', durationMs: 4000, publicId: 'chat_audio/three' }));
  mock.method(bridalStore, 'destroyVoice', async (id) => gone.push(id));
  const user = { _id: '64b0000000000000000000c2', role: 'crm', name: 'Asha' };
  assert.equal((await call(postVoice, { params: { bookingId: B1 }, user, files: [{ mimetype: 'audio/webm', buffer: Buffer.from('x') }] })).status, 200);
  assert.equal(saved.$push.voices.publicId, 'chat_audio/three');
  assert.equal((await call(deleteVoice, { params: { bookingId: B1, voiceId: V2 }, user })).status, 200);
  assert.deepEqual(gone, ['chat_audio/two']);
  assert.equal((await call(deleteVoice, { params: { bookingId: B1, voiceId: V1 }, user: { role: 'artist' } })).status, 403);
  assert.equal(gone.length, 1);
});
