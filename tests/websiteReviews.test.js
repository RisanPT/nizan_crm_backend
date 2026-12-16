// Website testimonials — pure rules, the public route and the CRM approval.
// Stubbed models only; no database connection is made.
// node --test tests/websiteReviews.test.js
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import Review from '../models/Review.js';
import websitePublicRoutes from '../routes/websitePublicRoutes.js';
import { clearPublicCache } from '../controllers/website/publicController.js';
import { updateReview } from '../controllers/reviewController.js';
import {
  WEBSITE_REVIEW_FILTER,
  displayName,
  toPublicReview,
  websiteBlockReason,
} from '../utils/websiteReviews.js';

test('displayName: first name + last initial, nothing else', () => {
  assert.equal(displayName('anjana  krishnan'), 'Anjana K.');
  assert.equal(displayName('ANJANA'), 'Anjana');
  assert.equal(displayName('Fathima Nasrin P'), 'Fathima P.');
  assert.equal(displayName('  '), 'Team N Bride');
  assert.equal(displayName(null), 'Team N Bride');
  assert.equal(displayName('Riya 9876543210'), 'Riya'); // digits never leak
});

test('toPublicReview sends only safe fields', () => {
  const out = toPublicReview({
    _id: 'abc',
    brideName: 'Anjana Krishnan',
    overall: 5,
    weddingDate: new Date('2026-11-30T20:00:00Z'), // 1 Dec in IST
    testimonial: '  Lovely team!  ',
    customerPhone: '9999999999',
    venue: 'Secret Hall',
    bookingNumber: 'TN-1',
    complaint: true,
  });
  assert.deepEqual(out, { id: 'abc', name: 'Anjana K.', rating: 5, month: '2026-12', text: 'Lovely team!' });
  assert.equal(toPublicReview({ _id: 'x', overall: 0 }).rating, null);
});

test('websiteBlockReason needs submitted + consent + testimonial', () => {
  const ok = { status: 'submitted', marketingConsent: true, testimonial: 'Great' };
  assert.equal(websiteBlockReason(ok), '');
  assert.match(websiteBlockReason({ ...ok, status: 'pending' }), /submitted/);
  assert.match(websiteBlockReason({ ...ok, marketingConsent: false }), /marketing/);
  assert.match(websiteBlockReason({ ...ok, testimonial: '   ' }), /testimonial/);
});

// ── Public route ──
const app = express();
app.use('/api/website/public', websitePublicRoutes);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api/website/public`;
after(() => server.close());

let lastFilter;
beforeEach(() => {
  clearPublicCache();
  lastFilter = null;
  Review.find = (filter) => {
    lastFilter = filter;
    const q = {
      sort: () => q,
      limit: () => q,
      select: () => q,
      lean: async () => [
        { _id: 'r1', brideName: 'Meera Nair', overall: 4, weddingDate: new Date('2026-10-10'), testimonial: 'Beautiful', customerPhone: '123' },
      ],
    };
    return q;
  };
});

test('GET /reviews returns approved, consented testimonials only', async () => {
  const r = await fetch(`${base}/reviews`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-cache');
  const body = await r.json();
  assert.deepEqual(lastFilter, WEBSITE_REVIEW_FILTER);
  assert.equal(lastFilter.showOnWebsite, true);
  assert.equal(lastFilter.marketingConsent, true);
  assert.equal(lastFilter.status, 'submitted');
  assert.deepEqual(body, { reviews: [{ id: 'r1', name: 'Meera N.', rating: 4, month: '2026-10', text: 'Beautiful' }] });
  assert.ok(!JSON.stringify(body).includes('123'));
});

// ── CRM approval (PUT /api/reviews/:id) ──
const fakeRes = () => {
  const res = { code: 200, body: null };
  res.status = (c) => { res.code = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
};
const fakeReview = (over = {}) => ({
  status: 'submitted',
  marketingConsent: true,
  testimonial: 'Great work',
  showOnWebsite: false,
  complaint: false,
  followUpRequired: false,
  flagHistory: [],
  saved: 0,
  async save() { this.saved += 1; },
  toObject() { return { ...this }; },
  ...over,
});
const admin = { _id: 'u1', name: 'Admin', role: 'admin' };

test('approving a consented review sets showOnWebsite and records who', async () => {
  const doc = fakeReview();
  Review.findById = async () => doc;
  const res = fakeRes();
  await updateReview({ params: { id: 'x' }, body: { showOnWebsite: true }, user: admin }, res);
  assert.equal(res.code, 200);
  assert.equal(doc.showOnWebsite, true);
  assert.equal(doc.websiteApprovedByName, 'Admin');
  assert.ok(doc.websiteApprovedAt instanceof Date);
  assert.deepEqual(doc.flagHistory.map((h) => [h.field, h.value]), [['showOnWebsite', true]]);
});

test('approval is refused without marketing consent', async () => {
  const doc = fakeReview({ marketingConsent: false });
  Review.findById = async () => doc;
  const res = fakeRes();
  await updateReview({ params: { id: 'x' }, body: { showOnWebsite: true }, user: admin }, res);
  assert.equal(res.code, 422);
  assert.equal(doc.showOnWebsite, false);
  assert.equal(doc.saved, 0);
});

test('taking a review down always works', async () => {
  const doc = fakeReview({ showOnWebsite: true, marketingConsent: false });
  Review.findById = async () => doc;
  const res = fakeRes();
  await updateReview({ params: { id: 'x' }, body: { showOnWebsite: false }, user: admin }, res);
  assert.equal(res.code, 200);
  assert.equal(doc.showOnWebsite, false);
});
