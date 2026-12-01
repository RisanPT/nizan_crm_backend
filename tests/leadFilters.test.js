// Pure unit tests: node --test tests/leadFilters.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { advancedLeadConditions, demandBy, demandLabel, demandRows, demandWindow, listParam } from '../utils/leadFilters.js';

const conds = (q, opts) => advancedLeadConditions(q, opts);

test('no advanced filter: no condition', () => {
  assert.deepEqual(conds({}), { conds: [], error: null });
  assert.deepEqual(conds({ priority: 'All', eventType: 'All' }).conds, []);
});

test('event dates are IST days of "Date Enquired For", either end open', () => {
  const r = conds({ eventFrom: '2026-12-14', eventTo: '2026-12-15' });
  assert.equal(r.error, null);
  const c = r.conds[0].enquiryDate;
  assert.equal(c.$gte.toISOString(), '2026-12-13T18:30:00.000Z', 'midnight IST');
  assert.equal(c.$lt.toISOString(), '2026-12-15T18:30:00.000Z', 'the whole of the last day');
  assert.deepEqual(Object.keys(conds({ eventFrom: '2026-12-14' }).conds[0].enquiryDate), ['$gte']);
  assert.match(conds({ eventFrom: '2026-12-15', eventTo: '2026-12-14' }).error, /before/);
  assert.match(conds({ eventFrom: '14/12/2026' }).error, /calendar/);
});

test('several priorities and event types; never an operator smuggled in', () => {
  assert.deepEqual(conds({ priority: 'Hot,Warm' }).conds, [{ priority: { $in: ['Hot', 'Warm'] } }]);
  assert.deepEqual(conds({ priority: ['Hot', 'Cold'] }).conds, [{ priority: { $in: ['Hot', 'Cold'] } }], 'the key twice');
  assert.match(conds({ priority: 'Boiling' }).error, /priority/);
  assert.deepEqual(conds({ priority: { $ne: 'x' } }).conds, [], 'an object is no value at all');
  const t = conds({ eventType: 'wedding, Reception' }).conds[0].eventType.$in;
  assert.equal(t.length, 2);
  assert.ok(t[0].test('Wedding') && t[0].test(' WEDDING ') && !t[0].test('Wedding reception'), 'whole name, any case');
  assert.ok(conds({ district: 'Kozhikode.*' }).conds[0].district.test('kozhikode.*') && !conds({ district: 'Kozhikode.*' }).conds[0].district.test('Kozhikode North'), 'no regex from the user');
});

test('campaign, budget, booked, follow-up', () => {
  const id = new mongoose.Types.ObjectId().toString();
  assert.equal(String(conds({ campaign: id }).conds[0].campaignId), id);
  assert.ok(conds({ campaign: id }).conds[0].campaignId instanceof mongoose.Types.ObjectId, 'an ObjectId: aggregate() does not cast');
  assert.deepEqual(conds({ campaign: 'none' }).conds, [{ campaignId: null }]);
  assert.match(conds({ campaign: 'abc' }).error, /campaign/);
  assert.deepEqual(conds({ budgetMin: '50,000', budgetMax: '₹1,00,000' }).conds, [{ budget: { $gte: 50000, $lte: 100000 } }]);
  assert.match(conds({ budgetMin: 'lots' }).error, /rupees/);
  assert.match(conds({ budgetMin: '9', budgetMax: '1' }).error, /below/);
  assert.deepEqual(conds({ booked: 'yes' }).conds, [{ $or: [{ status: 'Converted' }, { bookingId: { $ne: null } }] }]);
  assert.deepEqual(conds({ booked: 'no' }).conds, [{ status: { $ne: 'Converted' }, bookingId: null }]);
  assert.match(conds({ booked: 'maybe' }).error, /booked/);
  const now = new Date('2026-11-27T06:00:00Z');
  assert.deepEqual(conds({ followUp: 'overdue' }, { now }).conds, [{ status: { $nin: ['Converted', 'Lost'] }, followUpDate: { $lt: now } }]);
  const today = conds({ followUp: 'today' }, { now, today: '2026-11-27' }).conds[0].followUpDate;
  assert.equal(today.$gte.toISOString(), '2026-11-26T18:30:00.000Z');
  assert.deepEqual(conds({ followUp: 'none' }).conds, [{ followUpDate: null }]);
  assert.match(conds({ followUp: 'later' }).error, /follow-up/);
});

test('list params: comma lists, the key twice, at most 20, plain text only', () => {
  assert.deepEqual(listParam(' Hot , Warm,Hot '), ['Hot', 'Warm']);
  assert.deepEqual(listParam(undefined), []);
  assert.equal(listParam(Array.from({ length: 30 }, (_, i) => `t${i}`).join(',')).length, 20);
});

test('the demand window: the next 90 days by default; two years at most', () => {
  assert.deepEqual(demandWindow({}, '2026-11-27'), { from: '2026-11-27', to: '2027-02-24' });
  assert.deepEqual(demandWindow({ from: '2026-12-01', to: '2026-12-31' }, '2026-11-27'), { from: '2026-12-01', to: '2026-12-31' });
  assert.match(demandWindow({ from: '2026-12-31', to: '2026-12-01' }, '2026-11-27').error, /before/);
  assert.match(demandWindow({ from: '2026-01-01', to: '2029-01-01' }, '2026-11-27').error, /two years/);
  assert.match(demandWindow({ from: 'soon' }, '2026-11-27').error, /calendar/);
  assert.equal(demandBy('place'), 'place');
  assert.equal(demandBy('$where'), null);
});

test('demand rows: most leads first, then the nearer date; labels; the places most asked for', () => {
  const rows = demandRows('date', [
    { _id: '2026-12-20', leads: 3, open: 3, hot: 1, converted: 0, lost: 0, places: ['Calicut', 'calicut', 'Kochi'] },
    { _id: '2026-12-14', leads: 3, open: 2, hot: 0, converted: 1, lost: 0, places: ['Kochi', '', 'Thrissur'] },
    { _id: '2026-12-25', leads: 7, open: 5, hot: 4, converted: 1, lost: 1, places: [] },
  ]);
  assert.deepEqual(rows.map((r) => r.key), ['2026-12-25', '2026-12-14', '2026-12-20']);
  assert.equal(rows[1].label, 'Mon 14 Dec 2026');
  assert.deepEqual(rows[2].topPlaces, [{ place: 'Calicut', leads: 2 }, { place: 'Kochi', leads: 1 }], 'one spelling, counted together');
  assert.equal(demandLabel('month', '2026-12'), 'Dec 2026');
  const places = demandRows('place', [{ _id: 'kozhikode', place: 'Kozhikode', leads: 4 }]);
  assert.deepEqual([places[0].label, places[0].topPlaces], ['Kozhikode', undefined]);
  assert.equal(demandRows('date', Array.from({ length: 60 }, (_, i) => ({ _id: `d${i}`, leads: i }))).length, 40);
});
