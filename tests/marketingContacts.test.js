import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../utils/marketingContacts.js';
import { parseAssetSearch } from '../utils/assetSearch.js';

const ID1 = '64b000000000000000000001';
const ID2 = '64b000000000000000000002';

test('a celebrity: a name is needed; the lists are checked; a handle gets its @; fees are a range', () => {
  assert.equal(C.cleanCelebrityInput({}).ok, false);
  assert.equal(C.cleanCelebrityInput({ name: 'A' }).message, 'Type the celebrity’s name.');
  const v = C.cleanCelebrityInput({ name: '  Nimisha Sajayan ', profession: 'actress', status: 'in_talks', instagram: 'nimisha_sajayan', feeMin: '50,000', feeMax: '₹1,50,000', managerPhone: '+91 98470 00000', managerEmail: 'Manager@Example.com' });
  assert.equal(v.ok, true);
  assert.deepEqual(
    { name: v.value.name, ig: v.value.instagram, lo: v.value.feeMin, hi: v.value.feeMax, email: v.value.managerEmail },
    { name: 'Nimisha Sajayan', ig: '@nimisha_sajayan', lo: 50000, hi: 150000, email: 'manager@example.com' },
  );
  assert.equal(C.cleanCelebrityInput({ name: 'X Y', profession: 'astronaut' }).field, 'profession');
  assert.equal(C.cleanCelebrityInput({ name: 'X Y', status: 'friend' }).field, 'status');
  assert.equal(C.cleanCelebrityInput({ name: 'X Y', feeMin: 90000, feeMax: 10000 }).message, 'The highest fee is below the lowest.');
  assert.equal(C.cleanCelebrityInput({ name: 'X Y', feeMin: 'lots' }).field, 'feeMin');
  assert.equal(C.cleanCelebrityInput({ name: 'X Y', managerPhone: 'call me' }).field, 'managerPhone');
  assert.equal(C.cleanCelebrityInput({ name: 'X Y', managerEmail: 'not-an-email' }).field, 'managerEmail');
  assert.equal(C.cleanCelebrityInput({ name: 'X Y', instagram: 'has spaces in it' }).field, 'instagram');
  assert.equal(C.cleanCelebrityInput({ name: 'X Y', instagram: 'https://instagram.com/someone' }).value.instagram, 'https://instagram.com/someone');
  assert.equal(C.cleanCelebrityInput({ name: 'X Y', photoUrl: 'javascript:alert(1)' }).field, 'photoUrl');
  // an update changes only what is sent, and checks the fee against the saved one
  assert.deepEqual(C.cleanCelebrityInput({ status: 'active' }, { name: 'Old', feeMin: 1000 }).value, { status: 'active' });
  assert.equal(C.cleanCelebrityInput({ feeMax: 500 }, { name: 'Old', feeMin: 1000 }).ok, false);
  assert.equal(C.cleanCelebrityInput({ feeMax: '' }, { name: 'Old', feeMin: 1000 }).value.feeMax, null, 'emptied = no fee');
  assert.equal(C.cleanCelebrityInput({ archived: true }, { name: 'Old' }).value.archived, true);
});

test('a vendor: a name and a type are needed; rate, unit and rating are checked', () => {
  assert.equal(C.cleanVendorInput({ name: 'Lens Studio' }).field, 'type');
  const v = C.cleanVendorInput({ name: 'Lens Studio', type: 'photographer', rate: '15000', rateUnit: 'per_day', rating: 4, portfolioUrl: 'https://lens.example', phone: '9847000000' });
  assert.equal(v.ok, true);
  assert.deepEqual([v.value.rate, v.value.rateUnit, v.value.rating], [15000, 'per_day', 4]);
  assert.equal(C.cleanVendorInput({ name: 'L S', type: 'photographer', rating: 6 }).field, 'rating');
  assert.equal(C.cleanVendorInput({ name: 'L S', type: 'photographer', rating: 3.5 }).field, 'rating');
  assert.equal(C.cleanVendorInput({ name: 'L S', type: 'photographer', rateUnit: 'per_year' }).field, 'rateUnit');
  assert.equal(C.cleanVendorInput({ name: 'L S', type: 'caterer' }).field, 'type');
  assert.equal(C.cleanVendorInput({ name: 'L S', type: 'photographer', portfolioUrl: 'ftp://x' }).field, 'portfolioUrl');
  assert.deepEqual(C.cleanVendorInput({ rating: 0 }, { name: 'Old', type: 'stylist' }).value, { rating: 0 });
  assert.deepEqual(Object.keys(C.VENDOR_TYPE_LABELS), C.VENDOR_TYPES);
  assert.deepEqual(Object.keys(C.PROFESSION_LABELS), C.CELEBRITY_PROFESSIONS);
  assert.deepEqual(Object.keys(C.STATUS_LABELS), C.CELEBRITY_STATUSES);
});

test('a contact with a celebrity: a day not in the future, a known kind, and what happened', () => {
  const today = '2026-12-07';
  assert.deepEqual(C.cleanInteraction({ kind: 'call', note: ' Called the manager ' }, today).value, { date: today, kind: 'call', note: 'Called the manager' });
  assert.equal(C.cleanInteraction({ date: '2026-12-08', kind: 'call', note: 'x' }, today).message, 'That day has not come yet.');
  assert.equal(C.cleanInteraction({ date: '2026-13-40', note: 'x' }, today).field, 'date');
  assert.equal(C.cleanInteraction({ kind: 'party', note: 'x' }, today).field, 'kind');
  assert.equal(C.cleanInteraction({ kind: 'gift' }, today).field, 'note');
  const sorted = C.interactionsNewestFirst([
    { key: 'a', date: '2026-11-01', at: '2026-11-01T10:00:00Z' },
    { key: 'b', date: '2026-12-01', at: '2026-12-01T09:00:00Z' },
    { key: 'c', date: '2026-12-01', at: '2026-12-01T12:00:00Z' },
  ]);
  assert.deepEqual(sorted.map((x) => x.key), ['c', 'b', 'a']);
});

test('a shoot’s celebrities and vendors: ids checked, each celebrity once, a vendor once per service', () => {
  assert.deepEqual(C.cleanShootPeople({}).value, {}, 'nothing sent → nothing changes');
  assert.deepEqual(C.cleanShootPeople({ celebrityIds: [ID1, ID1, ID2] }).value.celebrityIds, [ID1, ID2]);
  assert.equal(C.cleanShootPeople({ celebrityIds: ['nope'] }).ok, false);
  assert.equal(C.cleanShootPeople({ celebrityIds: 'x' }).ok, false);
  const v = C.cleanShootPeople({ vendors: [{ vendorId: ID1, service: 'Stills', amount: '25,000' }, { vendorId: ID1, service: 'Reels', amount: '' }] });
  assert.deepEqual(v.value.vendors, [{ vendorId: ID1, service: 'Stills', amount: 25000 }, { vendorId: ID1, service: 'Reels', amount: null }]);
  assert.equal(C.cleanShootPeople({ vendors: [{ vendorId: ID1, service: 'Stills' }, { vendorId: ID1, service: 'stills' }] }).message, 'Vendor line 2 is listed twice.');
  assert.equal(C.cleanShootPeople({ vendors: [{ service: 'x' }] }).message, 'Vendor line 1: choose the vendor.');
  assert.equal(C.cleanShootPeople({ vendors: [{ vendorId: ID1, amount: 'free' }] }).ok, false);
  assert.equal(C.cleanShootPeople({ celebrityIds: Array.from({ length: 21 }, (_, i) => `64b0000000000000000000${String(i).padStart(2, '0')}`) }).ok, false);
});

test('totals read from the shoots: cancelled shoots never count; a vendor on a shoot twice is one shoot', () => {
  const shoots = [
    { shootDate: '2026-11-02', status: 'completed', celebrityIds: [ID1], vendors: [{ vendorId: ID2, amount: 20000 }, { vendorId: ID2, amount: 5000 }] },
    { shootDate: '2026-12-01', status: 'planned', celebrityIds: [ID1, ID1], vendors: [{ vendorId: ID2, amount: null }] },
    { shootDate: '2026-12-20', status: 'cancelled', celebrityIds: [ID1], vendors: [{ vendorId: ID2, amount: 99999 }] },
  ];
  assert.deepEqual(C.vendorTotals(shoots).get(ID2), { shoots: 2, amount: 25000, lastShoot: '2026-12-01' });
  assert.deepEqual(C.celebrityTotals(shoots).get(ID1), { shoots: 2, lastShoot: '2026-12-01' });
  assert.equal(C.feeText(50000, 150000), '₹50,000 – ₹1,50,000');
  assert.equal(C.feeText(50000, null), 'from ₹50,000');
  assert.equal(C.feeText(null, 9000), 'up to ₹9,000');
  assert.equal(C.feeText(null, null), '');
});

test('the gallery reads the celebrity filter', () => {
  const s = parseAssetSearch({ celebrity: '1', celebrityId: [ID1, 'bad'] });
  assert.equal(s.celebrity, true);
  assert.deepEqual(s.celebrityIds, [ID1]);
  assert.equal(parseAssetSearch({}).celebrity, false);
});
