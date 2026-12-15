// Pure unit tests: node --test tests/reviewAccess.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { isClientReviewStaff, mayReadClientReviews, mayReadReviewAnalytics, mayReadArtistReviews, maySendReviewLink, reviewForStaff } from '../utils/reviewAccess.js';

const u = (role, extra = {}) => ({ role, permissions: [], ...extra });

test('the client-facing staff read the reviews: management, CRM (and its head), Sales, Accounts, leadership', () => {
  for (const role of ['admin', 'manager', 'crm', 'crm_manager', 'sales', 'sales_manager', 'sales_executive', 'regional_manager', 'accounts', 'accounts_manager', 'finance_head', 'ceo', 'executive_director']) {
    assert.equal(mayReadClientReviews(u(role)), true, role);
  }
  assert.equal(mayReadClientReviews(u('custom_role', { permissions: ['sales.leads'] })), true, 'a role granted a Sales screen');
  assert.equal(mayReadClientReviews(u('custom_role', { permissions: ['payables'] })), true);
});

test('nobody else reads them: artists, drivers, HR, Marketing, IT, an artist head (figures only)', () => {
  for (const role of ['artist', 'driver', 'hr', 'marketing_manager', 'marketing_executive', 'it', 'employee', '']) {
    assert.equal(mayReadClientReviews(u(role)), false, role);
  }
  assert.equal(mayReadClientReviews(u('artist', { artistHead: true })), false, 'the Artist Head reads figures, not the list with phone numbers');
  assert.equal(mayReadClientReviews(u('artist', { creativeDirector: true })), false);
  assert.equal(isClientReviewStaff(null), false);
  assert.equal(mayReadClientReviews(u('artist', { permissions: ['staff'] })), false);
});

test('the figures: the staff and the Artist Head (role or flag) — not an artist', () => {
  assert.equal(mayReadReviewAnalytics(u('crm')), true);
  assert.equal(mayReadReviewAnalytics(u('artist_head')), true);
  assert.equal(mayReadReviewAnalytics(u('artist', { artistHead: true })), true);
  assert.equal(mayReadReviewAnalytics(u('artist')), false);
  assert.equal(mayReadReviewAnalytics(u('hr')), false);
});

test('one artist\'s reviews: her own, and the staff and the Artist Head for anyone', () => {
  const me = u('artist', { employeeId: 'e1' });
  assert.equal(mayReadArtistReviews(me, 'e1'), true);
  assert.equal(mayReadArtistReviews(me, 'e2'), false, 'never a colleague\'s');
  assert.equal(mayReadArtistReviews(u('artist'), ''), false, 'no linked employee: no match on an empty id');
  assert.equal(mayReadArtistReviews(u('artist', { employeeId: { _id: 'e3' } }), 'e3'), true);
  assert.equal(mayReadArtistReviews(u('artist_head'), 'e2'), true);
  assert.equal(mayReadArtistReviews(u('sales'), 'e2'), true);
  assert.equal(mayReadArtistReviews(u('driver', { employeeId: 'd1' }), 'e1'), false);
});

test('the review link (it lets anyone answer for the client) is not for artists', () => {
  assert.equal(maySendReviewLink(u('crm')), true);
  assert.equal(maySendReviewLink(u('sales')), true);
  assert.equal(maySendReviewLink(u('artist_head')), true);
  assert.equal(maySendReviewLink(u('artist', { employeeId: 'e1' })), false);
  assert.equal(maySendReviewLink(u('driver')), false);
});

test('the form token and the flag history never leave the server; everything the screen reads stays', () => {
  const r = { _id: 'r1', token: 'secret', flagHistory: [{ field: 'complaint' }], customerPhone: '999', managerComments: 'call back', reviewUrl: 'https://x/r/secret', status: 'pending' };
  const out = reviewForStaff(r);
  assert.equal(out.token, undefined);
  assert.equal(out.flagHistory, undefined);
  assert.deepEqual([out.customerPhone, out.managerComments, out.reviewUrl, out.status], ['999', 'call back', 'https://x/r/secret', 'pending']);
  assert.equal(r.token, 'secret', 'the record itself is not changed');
  assert.equal(reviewForStaff(null), null);
});
