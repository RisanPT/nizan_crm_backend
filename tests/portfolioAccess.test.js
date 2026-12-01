// Pure unit tests: node --test tests/portfolioAccess.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { isPortfolioArtist, isWorkArtist, canHeadReview, canOpenPortfolio } from '../utils/portfolioAccess.js';

test('a portfolio artist: the artist role (artists and assistants) with a linked employee', () => {
  assert.equal(isPortfolioArtist({ role: 'artist', employeeId: 'e1' }), true);
  assert.equal(isPortfolioArtist({ role: 'Artist', employeeId: { _id: 'e1' } }), true);
  assert.equal(isPortfolioArtist({ role: 'artist' }), false, 'no employee: no works to show');
  assert.equal(isPortfolioArtist({ role: 'driver', employeeId: 'd1' }), false);
  assert.equal(isPortfolioArtist({ role: 'sales', employeeId: 's1' }), false);
  assert.equal(isPortfolioArtist(null), false);
});

const booking = {
  assignedStaff: [
    { employeeId: 'lead', artistName: 'Nihala', roleType: 'artist', role: 'Lead Artist' },
    { employeeId: 'drv', artistName: 'Ravi', roleType: 'driver' },
  ],
  bookingItems: [{ assignedStaff: [{ employeeId: { _id: 'asst' }, artistName: 'Anu', roleType: 'assistant' }] }],
};

test('her work: on the booking or one of its packages — never as the driver', () => {
  assert.equal(isWorkArtist(booking, 'lead'), true);
  assert.equal(isWorkArtist(booking, 'asst'), true, 'a package-level assistant');
  assert.equal(isWorkArtist(booking, { _id: 'asst' }), true);
  assert.equal(isWorkArtist(booking, 'drv'), false, 'the driver is not an artist on the work');
  assert.equal(isWorkArtist(booking, 'someone'), false);
  assert.equal(isWorkArtist(booking, ''), false);
  assert.equal(isWorkArtist({}, 'lead'), false);
});

test('the reviewers above the artists: the Artist Head (role or flag), the Creative Director, management', () => {
  assert.equal(canHeadReview({ role: 'artist_head' }), true);
  assert.equal(canHeadReview({ role: 'artist', artistHead: true }), true);
  assert.equal(canHeadReview({ role: 'artist', creativeDirector: true }), true);
  assert.equal(canHeadReview({ role: 'admin' }), true);
  assert.equal(canHeadReview({ role: 'manager' }), true);
  assert.equal(canHeadReview({ role: 'artist' }), false);
  assert.equal(canHeadReview({ role: 'crm' }), false);
  assert.equal(canHeadReview({ role: 'marketing_manager' }), false);
});

test('who opens the portfolio: artists with a profile and the reviewers', () => {
  assert.equal(canOpenPortfolio({ role: 'artist', employeeId: 'e1' }), true);
  assert.equal(canOpenPortfolio({ role: 'artist_head' }), true);
  assert.equal(canOpenPortfolio({ role: 'driver', employeeId: 'd' }), false);
  assert.equal(canOpenPortfolio({ role: 'sales' }), false);
});
