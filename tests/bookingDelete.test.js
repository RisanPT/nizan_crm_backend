// Deleting a booking: managers only; a Marketing shoot's live makeup booking never (utils/bookingDelete.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mayDeleteBooking, shootMakeupDeleteMessage } from '../utils/bookingDelete.js';

test('only a manager deletes a booking', () => {
  for (const role of ['admin', 'manager', 'sales_manager', 'regional_manager', 'crm_manager', 'Admin ']) assert.equal(mayDeleteBooking({ role }), true, role);
  assert.equal(mayDeleteBooking({ role: 'crm', isDepartmentHead: true }), true, 'a CRM login marked as the department head is the CRM Head');
  for (const role of ['crm', 'sales', 'sales_executive', 'artist', 'artist_head', 'accounts', 'hr', 'marketing_admin', 'ceo', 'driver', '']) {
    assert.equal(mayDeleteBooking({ role }), false, role);
  }
  assert.equal(mayDeleteBooking(null), false);
});

test("a Marketing shoot's makeup booking is removed from its shoot, not deleted — until it is cancelled", () => {
  const b = { workType: 'marketing_shoot', shootId: 's1', status: 'confirmed', customerName: 'SH-0001 · Saree editorial' };
  assert.match(shootMakeupDeleteMessage(b), /^SH-0001 · Saree editorial is a Marketing shoot's makeup — .*Shoot Planner/);
  assert.match(shootMakeupDeleteMessage({ ...b, status: 'completed' }), /Shoot Planner/, 'done, it is still the shoot\'s record');
  assert.equal(shootMakeupDeleteMessage({ ...b, status: 'cancelled' }), null, 'cancelled by its shoot: a manager may tidy it away');
  assert.equal(shootMakeupDeleteMessage({ ...b, shootId: null }), null, 'an older one with no shoot is an ordinary work');
  assert.equal(shootMakeupDeleteMessage({ ...b, workType: 'influencer' }), null, 'an influencer collaboration is a sales booking');
  assert.equal(shootMakeupDeleteMessage({ workType: 'client', status: 'confirmed' }), null);
});
