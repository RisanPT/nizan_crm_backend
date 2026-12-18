// A shoot work ↔ its shoot plan, and a Marketing shoot's makeup booking (utils/shootWork.js) — the pure rules.
//   node --test tests/shootWork.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import * as W from '../utils/shootWork.js';

const work = (over = {}) => ({
  _id: 'b1',
  bookingNumber: 'BK-1001',
  customerName: 'Studio shoot',
  service: 'Airbrush',
  workType: 'marketing_shoot',
  status: 'confirmed',
  selectedDates: ['2026-12-29'],
  serviceStart: new Date('2026-12-29T04:30:00.000Z'), // 10:00 IST
  serviceEnd: new Date('2026-12-29T08:00:00.000Z'), // 13:30 IST
  address: '  Studio 4,\n MG Road  ',
  district: 'Ernakulam',
  assignedStaff: [
    { employeeId: 'e1', artistName: 'Risan', roleType: 'lead' },
    { employeeId: 'd1', artistName: 'Driver', roleType: 'driver' },
  ],
  bookingItems: [{ assignedStaff: [{ employeeId: 'e2', artistName: 'Anu', roleType: 'assistant' }, { employeeId: 'e1', artistName: 'Risan', roleType: 'lead' }] }],
  ...over,
});

test('which works a plan follows', () => {
  assert.equal(W.isMarketingShootWork(work()), true);
  assert.equal(W.isMarketingShootWork(work({ workType: 'influencer' })), false);
  assert.equal(W.isMarketingShootWork(work({ workType: undefined })), false, 'an old booking is a client work');
  assert.equal(W.isLiveShootWork(work({ status: 'cancelled' })), false);
  assert.equal(W.isLiveShootWork(work({ status: 'postponed' })), true, 'postponed is still coming');
  assert.equal(W.isDeadWork({ status: 'Rejected' }), true);
});

test('what a plan takes from its work: the day, IST time, one-line place, the artists (never the driver, each once)', () => {
  const f = W.workFacts(work());
  assert.deepEqual([f.day, f.startTime, f.endTime, f.location], ['2026-12-29', '10:00', '13:30', 'Studio 4, MG Road']);
  assert.deepEqual(f.artists, [
    { employeeId: 'e1', name: 'Risan', roleType: 'lead' },
    { employeeId: 'e2', name: 'Anu', roleType: 'assistant' },
  ]);
  const open = W.workFacts(work({ bookingItems: [{ timeNotFixed: true, assignedStaff: [] }], address: '' }));
  assert.deepEqual([open.startTime, open.endTime, open.location], ['', '', 'Ernakulam'], 'time not fixed → the plan keeps its own; no address → the district');
});

test("the plan's crew: Marketing's own lines stay, the work's artists replace any typed line for them, a removed artist goes", () => {
  const crew = [
    { memberId: 'm1', employeeId: null, name: 'Camera', role: 'DOP' },
    { memberId: null, employeeId: 'e1', name: 'Risan', role: 'Hair' }, // typed before the link
    { memberId: null, employeeId: 'e9', name: 'Old artist', role: 'Makeup Artist', fromWork: true }, // left the work
  ];
  const next = W.crewWithWork(crew, W.workArtists(work()));
  assert.deepEqual(next, [
    { memberId: 'm1', employeeId: null, name: 'Camera', role: 'DOP' },
    { memberId: null, employeeId: 'e1', name: 'Risan', role: 'Makeup Artist', fromWork: true },
    { memberId: null, employeeId: 'e2', name: 'Anu', role: 'Makeup Assistant', fromWork: true },
  ]);
  assert.equal(W.sameCrew(next, W.crewWithWork(next, W.workArtists(work()))), true, 'stable: nothing to save the second time');
});

test("the day, time and place that differ from the work; an influencer collaboration's plan is locked to them while it is on", () => {
  const plan = { shootDate: '2026-12-28', startTime: '10:00', endTime: '', location: 'Studio 4, MG Road' };
  assert.deepEqual(W.planChangesFromWork(plan, W.workFacts(work())), { shootDate: '2026-12-29', endTime: '13:30' });
  const linked = { shootDate: '2026-12-29', startTime: '10:00', endTime: '13:30', location: 'Studio 4, MG Road' };
  const collab = (o = {}) => work({ workType: 'influencer', ...o });
  assert.equal(W.lockedEditMessage(linked, { shootDate: '2026-12-29', title: 'New title' }, collab()), null, 'unchanged parts are fine');
  assert.equal(W.lockedEditMessage(linked, { shootDate: '2026-12-30' }, collab()), "This shoot's day comes from its work BK-1001 — change it on the booking.");
  assert.equal(W.lockedEditMessage(linked, { startTime: '11:00', location: 'Beach' }, collab()), "This shoot's time and place come from its work BK-1001 — change them on the booking.");
  assert.equal(W.lockedEditMessage(linked, { shootDate: '2026-12-30' }, collab({ status: 'cancelled' })), null, 'a cancelled work holds nothing');
  assert.equal(W.lockedEditMessage(linked, { shootDate: '2026-12-30' }, work({ workType: 'client' })), null, "a bride's shoot keeps its own day");
  assert.equal(W.lockedEditMessage(linked, { shootDate: '2026-12-30' }, work()), null, 'a Marketing shoot leads its makeup booking — never locked to it');
  assert.deepEqual([W.bookingLeads(collab()), W.bookingLeads(work()), W.bookingLeads(collab({ status: 'cancelled' }))], [true, false, false]);
});

test('a draft plan from its work; what the work’s status does to its plan', () => {
  const d = W.draftPlanFromWork(work(), 'kerala');
  assert.equal(d.title, 'Studio shoot · Airbrush');
  assert.deepEqual([d.brand, d.status, d.category, d.shootDate, d.startTime, d.location, d.crew.length], ['kerala', 'planned', 'Marketing shoot', '2026-12-29', '10:00', 'Studio 4, MG Road', 2]);
  assert.equal(W.draftPlanFromWork(work({ customerName: '', service: '' })).title, 'Marketing shoot');
  assert.equal(W.planStepForWork({ status: 'planned' }, work({ status: 'cancelled' })), 'cancel');
  assert.equal(W.planStepForWork({ status: 'in_production' }, work({ status: 'completed' })), 'produced');
  assert.equal(W.planStepForWork({ status: 'in_production', autoDone: { production: new Date() } }, work({ status: 'completed' })), null, 'once');
  assert.equal(W.planStepForWork({ status: 'completed' }, work({ status: 'cancelled' })), null, 'a finished plan stays');
  assert.equal(W.planStepForWork({ status: 'planned' }, work({ status: 'postponed' })), null);
  assert.equal(W.planLabel({ code: 'SH-0042', title: 'Saree' }), 'SH-0042 · Saree');
});

test('an influencer collaboration is a shoot work too — but only a marketing shoot always has its plan', () => {
  assert.deepEqual(W.SHOOT_WORK_TYPES, ['marketing_shoot', 'influencer']);
  assert.equal(W.isShootWork(work({ workType: 'influencer' })), true);
  assert.equal(W.isMarketingShootWork(work({ workType: 'influencer' })), false, 'no draft of its own');
  assert.equal(W.isShootWork(work({ workType: 'complimentary' })), false);
  assert.equal(W.isShootWork(work({ workType: 'client' })), false);
  assert.equal(W.isShootWorkType('Influencer'), true);
  assert.equal(W.isLiveShootWork(work({ workType: 'influencer', status: 'cancelled' })), false);
  const linked = { shootDate: '2026-12-29', startTime: '10:00', endTime: '13:30', location: 'Studio 4, MG Road' };
  assert.match(W.lockedEditMessage(linked, { shootDate: '2026-12-30' }, work({ workType: 'influencer' })), /day comes from its work BK-1001/);
  const d = W.draftPlanFromWork(work({ workType: 'influencer', customerName: 'Riya', service: 'Party Makeup' }));
  assert.deepEqual([d.title, d.category], ['Riya · Party Makeup', 'Influencer collab']);
  assert.equal(W.draftPlanFromWork(work({ workType: 'influencer', customerName: '', service: '' })).title, 'Influencer collaboration');
  assert.deepEqual([W.workNoun(work()), W.workNoun(work({ workType: 'influencer' }))], ['A marketing shoot work', 'An influencer collaboration']);
  assert.deepEqual([W.shootNoun(work()), W.shootNoun(work({ workType: 'influencer' }))], ['A marketing shoot', 'An influencer shoot']);
});

const PK1 = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const PK2 = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const DIST = 'cccccccccccccccccccccccc';

test("a shoot's Makeup part: read and checked", () => {
  assert.deepEqual(W.makeupInput(undefined), { value: undefined }, 'not sent: unchanged');
  assert.deepEqual(W.makeupInput(null).value, { needed: false, packageIds: [], districtId: null, pincode: '', startTime: '', endTime: '' });
  assert.deepEqual(W.makeupInput({ needed: true, packageIds: [PK1, { _id: PK1 }, PK2], districtId: DIST, pincode: '682 016', startTime: '07:30', endTime: '10:00' }).value, {
    needed: true,
    packageIds: [PK1, PK2],
    districtId: DIST,
    pincode: '682016',
    startTime: '07:30',
    endTime: '10:00',
  });
  assert.match(W.makeupInput({ needed: true, packageIds: [] }).error, /Pick the makeup package/);
  assert.equal(W.makeupInput({ needed: false, packageIds: [] }).error, undefined, 'off needs no package');
  assert.match(W.makeupInput({ needed: true, packageIds: ['nope'] }).error, /package was not found/);
  assert.match(W.makeupInput({ needed: true, packageIds: [PK1], pincode: '12' }).error, /6 digits/);
  assert.match(W.makeupInput({ needed: true, packageIds: [PK1], startTime: '7am' }).error, /HH:mm/);
  assert.match(W.makeupInput({ needed: true, packageIds: [PK1], startTime: '10:00', endTime: '09:00' }).error, /end after it starts/);
  assert.match(W.makeupInput('yes').error, /could not be read/);
});

test("the makeup's time; the booking's name; what its booking needs now", () => {
  assert.deepEqual(W.makeupTimes({ startTime: '11:00', endTime: '17:00', makeup: {} }), { start: '11:00', end: '13:00' }, "the shoot's start, two hours — never the shoot's end");
  assert.deepEqual(W.makeupTimes({ startTime: '11:00', makeup: { startTime: '08:00', endTime: '10:30' } }), { start: '08:00', end: '10:30' });
  assert.deepEqual(W.makeupTimes({ makeup: {} }), { start: '', end: '' });
  assert.deepEqual(W.makeupTimes({ makeup: { startTime: '23:00' } }), { start: '23:00', end: '23:59' }, 'never past midnight');
  assert.equal(W.makeupBookingName({ code: 'SH-0042', title: ' Saree editorial ' }), 'SH-0042 · Saree editorial');
  assert.equal(W.makeupBookingName({ title: '' }), 'Marketing shoot');
  const shoot = (o = {}) => ({ status: 'planned', shootDate: '2026-12-29', makeup: { needed: true }, ...o });
  const mine = (o = {}) => work({ shootId: 's1', ...o });
  assert.equal(W.makeupStep(shoot(), null), 'create');
  assert.equal(W.makeupStep(shoot(), mine()), 'update');
  assert.equal(W.makeupStep(shoot(), mine({ status: 'cancelled' })), 'create', 'a cancelled one is not used again');
  assert.equal(W.makeupStep(shoot({ makeup: { needed: false } }), mine()), 'cancel');
  assert.equal(W.makeupStep(shoot({ status: 'cancelled' }), mine()), 'cancel');
  assert.equal(W.makeupStep(shoot({ status: 'cancelled' }), null), 'none');
  assert.equal(W.makeupStep(shoot({ status: 'completed' }), mine()), 'none', 'a completed shoot is left as it is');
  assert.equal(W.makeupStep(shoot({ makeup: { needed: false } }), mine({ status: 'completed' })), 'none', 'a completed booking too');
  assert.equal(W.makeupStep(shoot(), work({ workType: 'client' })), 'none', "a bride's work is never touched");
  assert.equal(W.makeupStep(shoot({ shootDate: null }), null), 'none', 'no day, no booking');
});

test("Manage Booking on a Marketing shoot's makeup booking: only the artists, vehicle and notes are its own", () => {
  const b = work({ shootId: 's1', bookingItems: [{ packageId: PK1, startTime: '09:00', endTime: '11:00', assignedStaff: [] }] });
  const edit = (o) => W.shootOwnedEditMessage(b, { ...b, ...o });
  assert.equal(edit({}), null, 'an unchanged save');
  assert.equal(edit({ staffInstructions: 'Bring the kit', driverId: 'd9', bookingItems: [{ ...b.bookingItems[0], assignedStaff: [{ employeeId: 'e1' }] }] }), null);
  assert.equal(edit({ bookingItems: [{ ...b.bookingItems[0], startTime: '9:00 AM' }] }), null, 'the same time written another way');
  assert.equal(edit({ selectedDates: ['2026-12-30'] }), 'Studio shoot is a Marketing shoot — its day is changed in Marketing → Shoot Planner. Here: artists, vehicle and notes.');
  assert.match(edit({ bookingItems: [{ ...b.bookingItems[0], startTime: '08:00' }] }), /its time is changed/);
  assert.match(edit({ address: 'Beach' }), /its place is changed/);
  assert.match(edit({ bookingItems: [{ ...b.bookingItems[0], packageId: PK2 }] }), /its packages are changed/);
  assert.match(edit({ workType: 'client', status: 'cancelled' }), /its work type and cancelling are changed/);
  assert.match(edit({ status: 'postponed' }), /its postponing is changed/);
  assert.equal(edit({ status: 'completed' }), null, 'the work done is the booking team’s to mark');
  assert.equal(W.shootOwnedEditMessage(work(), { ...work(), selectedDates: ['2026-12-30'] }), null, 'an older one with no shoot is free');
  assert.equal(W.shootOwnedEditMessage(work({ workType: 'influencer', shootId: 's1' }), work({ workType: 'influencer', selectedDates: ['2026-12-30'] })), null, 'an influencer collaboration leads its plan');
  assert.equal(W.shootOwnedEditMessage({ ...b, status: 'cancelled' }, { ...b, status: 'confirmed' }), null, 'a cancelled one holds nothing');
});

test("an older marketing-shoot booking's draft carries its makeup (so the shoot leads from then on); an influencer's does not", () => {
  const d = W.draftPlanFromWork(work({ districtId: DIST, pincode: '682 016', bookingItems: [{ packageId: PK1 }, { packageId: PK1 }, { packageId: null }] }));
  assert.deepEqual(d.makeup, { needed: true, packageIds: [PK1], districtId: DIST, pincode: '682016', startTime: '10:00', endTime: '13:30' });
  assert.equal(W.draftPlanFromWork(work({ workType: 'influencer' })).makeup, undefined);
});
