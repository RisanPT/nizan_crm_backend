// Pure unit tests: node --test tests/temporaryArtist.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isTemporaryArtist, mayGiveArtistLogin, artistLoginBlock, canUseArtistAccount, temporaryArtistVerdict, workForTemporaryArtist, cleanMyWorks,
} from '../utils/temporaryArtist.js';
import { expiredMessageFor } from '../utils/driverLogin.js';

const END = new Date('2027-01-31T18:29:59.999Z');
const ME = 'a'.repeat(24);
const OTHER = 'b'.repeat(24);
const ID = 'c'.repeat(24);

test('only an artist login with an end date is a temporary artist', () => {
  assert.equal(isTemporaryArtist({ role: 'artist', accessExpiresAt: END }), true);
  assert.equal(isTemporaryArtist({ role: 'Artist ', accessExpiresAt: END }), true);
  assert.equal(isTemporaryArtist({ role: 'artist', accessExpiresAt: null }), false);
  assert.equal(isTemporaryArtist({ role: 'driver', accessExpiresAt: END }), false);
  assert.equal(isTemporaryArtist(null), false);
});

test('who may give one: admin, manager, HR and CRM', () => {
  for (const role of ['admin', 'manager', 'hr', 'crm', 'crm_manager']) assert.equal(mayGiveArtistLogin({ role }), true, role);
  for (const role of ['sales', 'accounts', 'fleet_manager', 'artist', 'artist_head', 'marketing_admin', 'ceo', 'driver', '']) assert.equal(mayGiveArtistLogin({ role }), false, role);
});

test('only an active artist or assistant can have one', () => {
  assert.equal(artistLoginBlock({ artistRole: 'artist', status: 'active' }), '');
  assert.equal(artistLoginBlock({ artistRole: 'assistant', status: 'active', type: 'outsource' }), '');
  assert.match(artistLoginBlock({ artistRole: 'driver', status: 'active' }), /only for an artist/);
  assert.match(artistLoginBlock({ artistRole: 'staff', status: 'active' }), /only for an artist/);
  assert.match(artistLoginBlock({ artistRole: 'artist', status: 'inactive' }), /Inactive/);
  assert.match(artistLoginBlock({ artistRole: 'artist', status: 'active', employmentStatus: 'exited' }), /has left/);
  assert.match(artistLoginBlock(null), /not found/);
});

test('nobody else’s account is taken over, and a normal login never becomes a temporary one', () => {
  assert.deepEqual(canUseArtistAccount({ employeeId: ME }), { ok: true });
  const temp = { role: 'artist', employeeId: ME, accessExpiresAt: END };
  assert.deepEqual(canUseArtistAccount({ byId: temp, mine: temp, employeeId: ME }), { ok: true });
  assert.match(canUseArtistAccount({ mine: { role: 'artist', employeeId: ME, accessExpiresAt: null }, employeeId: ME }).error, /normal login/);
  assert.match(canUseArtistAccount({ byId: { role: 'driver', employeeId: OTHER }, employeeId: ME }).error, /driver account/);
  assert.match(canUseArtistAccount({ byId: { role: 'admin' }, employeeId: ME }).error, /admin account/);
  assert.match(canUseArtistAccount({ byId: { role: 'artist', employeeId: OTHER, accessExpiresAt: END }, employeeId: ME }).error, /someone else/);
  assert.match(canUseArtistAccount({ byId: { role: 'artist', employeeId: null }, employeeId: ME }).error, /someone else/);
});

test('the server answers her own works and the day-of flow only', () => {
  const ok = [
    ['GET', '/api/auth/me'],
    ['GET', '/api/bookings/my-works?view=upcoming&limit=30'],
    ['GET', `/api/bookings/next-work?ids=${ID}`],
    ['GET', `/api/work-visits/booking/${ID}?day=2027-01-02`],
    ['POST', '/api/work-visits/start'],
    ...['arrival-whatsapp', 'arrival', 'bypass', 'complete', 'review-whatsapp', 'close'].map((s) => ['POST', `/api/work-visits/${ID}/${s}`]),
  ];
  for (const [m, u] of ok) assert.equal(temporaryArtistVerdict(m, u).ok, true, `${m} ${u}`);
  assert.equal(temporaryArtistVerdict('GET', '/api/bookings/my-works/').clean, 'my-works', 'a trailing slash is still cleaned');
  assert.equal(temporaryArtistVerdict('GET', '/API/Bookings/My-Works').clean, 'my-works', 'capital letters too (express ignores them)');
});

test('everything else is refused, whatever it is', () => {
  const no = [
    ['GET', '/api/bookings'], ['GET', '/api/bookings/paged'], ['GET', `/api/bookings/${ID}`], ['PUT', `/api/bookings/${ID}`], ['DELETE', `/api/bookings/${ID}`],
    ['POST', '/api/bookings'], ['GET', '/api/bookings/day-routes?date=2027-01-02'], ['GET', '/api/bookings/map'],
    ['GET', '/api/customers'], ['GET', '/api/leads'], ['GET', '/api/auth/users'], ['POST', '/api/auth/users/artist-login'],
    ['GET', '/api/employees'], ['GET', `/api/employees/${ME}`], ['GET', '/api/collections'], ['GET', '/api/expenses'], ['POST', '/api/expenses'],
    ['POST', '/api/fuel-expenses'], ['GET', '/api/trials'], ['GET', '/api/packages'], ['GET', '/api/notifications'], ['GET', '/api/mail/threads'],
    ['GET', '/api/community/groups'], ['GET', '/api/work-visits/report'], ['GET', `/api/work-visits/${ID}/close`], ['POST', '/api/work-visits/start/x'],
    ['POST', '/api/bookings/my-works'], ['GET', '/api/bookings/my-works/x'], ['GET', '/api/some-route-made-later'], ['GET', '/'], ['GET', ''],
  ];
  for (const [m, u] of no) {
    const v = temporaryArtistVerdict(m, u);
    assert.equal(v.ok, false, `${m} ${u}`);
    assert.equal(v.status, 403);
    assert.equal(v.code, 'TEMP_ARTIST_ONLY_OWN_WORKS');
  }
});

const staff = (id, name, roleType, extra = {}) => ({ employeeId: id, artistName: name, roleType, phone: '9000000009', works: [`${name} task`], ...extra });
const booking = () => ({
  _id: ID, bookingNumber: '2701000001', customerName: 'Asha', phone: '9895000001', secondaryContact: '9895000002', email: 'asha@client.test',
  address: 'Calicut Beach', pincode: '673001', service: 'Bridal, Reception', status: 'confirmed', workType: 'client',
  totalPrice: 45678, advanceAmount: 12345, discountAmount: 777, collectedAmount: 888, valueGiven: 999, invoiceNumber: 'TN/26/0001',
  internalRemarks: 'office only: difficult client', temporaryStaffDetails: 'paid 4321', salesPersonId: OTHER, leadId: OTHER,
  serviceStart: new Date('2027-01-02T03:30:00Z'), serviceEnd: new Date('2027-01-02T06:30:00Z'), selectedDates: ['2027-01-02', '2027-01-03'],
  dateMaps: { '2027-01-03': 'https://maps.test/day2' }, mapUrl: 'https://maps.test/booking', pocName: 'Office', pocPhone: '9000000001',
  addons: [{ service: 'Hair', amount: 1500, persons: 2, description: '1500 each' }],
  assignedStaff: [staff(ME, 'Mina', 'lead'), staff(OTHER, 'Other', 'lead'), staff('d'.repeat(24), 'Driver', 'driver')],
  bookingItems: [
    { service: 'Bridal', selectedDates: ['2027-01-02'], startTime: '09:00', endTime: '12:00', totalPrice: 30000, advanceAmount: 5151, status: 'confirmed', outfitDetails: 'Red saree', staffInstructions: 'Ring the bell', internalRemarks: 'line remark', addons: [{ service: 'Draping', amount: 2222, persons: 1 }], assignedStaff: [staff(ME, 'Mina', 'lead'), staff('d'.repeat(24), 'Driver', 'driver')] },
    { service: 'Reception', selectedDates: ['2027-01-03'], startTime: '17:00', endTime: '20:00', totalPrice: 15678, status: 'confirmed', outfitDetails: 'Blue lehenga', mapUrl: 'https://maps.test/reception', assignedStaff: [staff(OTHER, 'Other', 'lead')] },
  ],
});

test('her work: that day only — no price, payment, email, office note or other artist’s package', () => {
  const w = workForTemporaryArtist(booking(), ME, '2027-01-02');
  assert.equal(w.customerName, 'Asha');
  assert.equal(w.phone, '9895000001');
  assert.equal(w.service, 'Bridal');
  assert.equal(w.outfitDetails, 'Red saree');
  assert.equal(w.staffInstructions, 'Ring the bell');
  assert.equal(w.address, 'Calicut Beach');
  assert.equal(w.mapUrl, 'https://maps.test/booking');
  assert.deepEqual(w.selectedDates, ['2027-01-02']);
  assert.equal(new Date(w.serviceStart).toISOString(), '2027-01-02T03:30:00.000Z');
  assert.deepEqual(w.assignedStaff.map((s) => [s.artistName, s.roleType]), [['Mina', 'lead']], 'the day’s team, no driver, no one of another day');
  assert.deepEqual(w.addons, [{ service: 'Hair', persons: 2, amount: 0 }, { service: 'Draping', persons: 1, amount: 0 }]);
  assert.equal(w.bookingItems, undefined);

  const sent = JSON.stringify(w);
  for (const secret of ['45678', '12345', '777', '888', '999', '30000', '5151', '1500', '2222', '15678', '4321', 'asha@client.test', 'difficult', 'line remark', 'TN/26', 'Reception', 'Blue lehenga', 'Other', '9000000009']) {
    assert.ok(!sent.includes(secret), `"${secret}" must not leave the server`);
  }
});

test('a booking without packages: the day’s own map; a booking of one package reads the booking’s details', () => {
  const b = { ...booking(), bookingItems: [], assignedStaff: [staff(ME, 'Mina', 'assistant'), staff(OTHER, 'Lead', 'lead')], outfitDetails: 'Green' };
  const w = workForTemporaryArtist(b, ME, '2027-01-03');
  assert.equal(w.mapUrl, 'https://maps.test/day2');
  assert.equal(w.service, 'Bridal, Reception');
  assert.equal(w.outfitDetails, 'Green');
  assert.deepEqual(w.assignedStaff.map((s) => s.artistName), ['Lead', 'Mina'], 'the lead first');
  assert.ok(!('phone' in w.assignedStaff[0]), 'names, not numbers');
});

test('a finished day reads completed, the other one does not', () => {
  const b = booking();
  b.bookingItems[0].status = 'completed';
  assert.equal(workForTemporaryArtist(b, ME, '2027-01-02').status, 'completed');
  const both = booking();
  both.bookingItems[1].assignedStaff = [staff(ME, 'Mina', 'lead')];
  both.bookingItems[0].status = 'completed';
  assert.equal(workForTemporaryArtist(both, ME, '2027-01-03').status, 'confirmed');
});

test('My Works: every row cleaned, the booking value gone, the rest as it was', () => {
  const body = { items: [{ booking: booking(), day: '2027-01-02', dayIndex: 1, dayCount: 1, start: '09:00', end: '12:00', autoDone: false }], totalItems: 1, today: '2027-01-01', summary: { total: 1, bookingValue: 45678 } };
  const out = cleanMyWorks(body, { employeeId: ME });
  assert.equal(out.items[0].start, '09:00');
  assert.equal(out.items[0].booking.totalPrice, undefined);
  assert.deepEqual(out.summary, { total: 1 });
  assert.equal(body.summary.bookingValue, 45678, 'the original is not changed');
  assert.deepEqual(cleanMyWorks({ message: 'x' }, {}), { message: 'x' });
});

test('an ended login says who to ask', () => {
  assert.match(expiredMessageFor({ role: 'artist' }), /Ask the office/);
  assert.match(expiredMessageFor({ role: 'driver' }), /fleet manager/);
});
