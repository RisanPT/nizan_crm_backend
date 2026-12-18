// Marketing Revenue — the pure rules (utils/marketingRevenue.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MARKETING_SOURCE_KEYS,
  NO_LEAD,
  bucketsOf,
  bookingBrand,
  isMarketingLead,
  leadsOfBookings,
  marketingCosts,
  returnOf,
  revenueReport,
  roiPctOf,
  saleRows,
} from '../utils/marketingRevenue.js';

const GST = { enabled: true, rate: 18, inclusive: true };
// a booking made on an IST day (noon IST)
const madeOn = (day) => new Date(`${day}T12:00:00+05:30`);
const bk = (id, day, over = {}) => ({ _id: id, status: 'confirmed', totalPrice: 11800, discountAmount: 0, createdAt: madeOn(day), createdBy: 'u1', ...over });
const ld = (id, over = {}) => ({ _id: id, source: 'WhatsApp (Organic)', createdAt: madeOn('2026-11-01'), ...over });

test("marketing's lead: a campaign, or a marketing channel — never WhatsApp organic / reference / walk-in / other on their own", () => {
  assert.deepEqual(MARKETING_SOURCE_KEYS, ['ig_main', 'ig_kerala', 'meta_ads', 'youtube', 'website']);
  for (const source of ['IG Leads — Main Page', 'IG Leads — Kerala Page', 'Paid Ads Leads', 'Trial Campaign Leads', 'YouTube', 'Website']) assert.equal(isMarketingLead({ source }), true, source);
  for (const source of ['WhatsApp (Organic)', 'Reference', 'Walk-in', 'Other', '']) assert.equal(isMarketingLead({ source }), false, source);
  assert.equal(isMarketingLead({ source: 'WhatsApp (Organic)', campaignId: 'c1' }), true, 'a click-to-WhatsApp ad');
  assert.equal(isMarketingLead({ source: 'Walk-in', campaignId: 'c9' }), true, 'a stall at an expo');
  assert.equal(isMarketingLead(null), false, 'no lead');
});

test("a booking's lead: the one it names, else the earliest lead pointing at it", () => {
  const leads = [ld('L1', { bookingId: 'B2', createdAt: madeOn('2026-10-05') }), ld('L2', { bookingId: 'B2', leadDate: madeOn('2026-10-01') }), ld('L3')];
  const m = leadsOfBookings([bk('B1', '2026-12-01', { leadId: 'L3' }), bk('B2', '2026-12-01'), bk('B3', '2026-12-01', { leadId: 'gone' })], leads);
  assert.equal(m.get('B1')._id, 'L3');
  assert.equal(m.get('B2')._id, 'L2', 'the earliest-arriving');
  assert.equal(m.has('B3'), false, 'a lead that is not loaded / gone');
});

test('sales only, ex-GST, on the India day the booking was made; brand from the lead, its campaign, else the place', () => {
  const campaigns = new Map([['cK', { _id: 'cK', brand: 'kerala' }]]);
  const leads = [ld('Lw', { campaignId: 'cK' }), ld('Lr', { source: 'Reference', region: 'Kozhikode' })];
  const bookings = [
    bk('B1', '2026-12-01', { leadId: 'Lw' }),
    bk('B2', '2026-12-01', { status: 'Cancelled' }),
    bk('B3', '2026-12-01', { status: 'pending' }),
    bk('B4', '2026-12-01', { createdBy: 'nosales' }),
    bk('B5', '2026-12-01', { leadId: 'Lr', discountAmount: 1180 }),
    bk('B6', '2026-12-01', { createdAt: new Date('2026-11-30T20:00:00Z'), district: 'Chennai' }), // 1:30 AM IST on 1 Dec
  ];
  const rows = saleRows({ bookings, leads, campaignsById: campaigns, gst: GST, countsTowardSales: (b) => b.createdBy !== 'nosales' });
  assert.deepEqual(rows.map((r) => r.id), ['B1', 'B5', 'B6']);
  assert.deepEqual(rows.map((r) => r.value), [10000, 9000, 10000], 'GST taken out of the price after discount');
  assert.deepEqual(rows.map((r) => r.day), ['2026-12-01', '2026-12-01', '2026-12-01']);
  assert.deepEqual(rows.map((r) => r.marketing), [true, false, false]);
  assert.deepEqual(rows.map((r) => r.sourceKey), ['whatsapp', 'profile_awareness', NO_LEAD], 'one of the four lead sources');
  assert.deepEqual(rows.map((r) => r.brand), ['kerala', 'kerala', 'main']);
  assert.deepEqual(saleRows({ bookings, leads, campaignsById: campaigns, gst: GST, brand: 'main' }).map((r) => r.id), ['B4', 'B6']);
  assert.equal(bookingBrand({ region: 'Ernakulam' }, null), 'kerala');
});

test('cost: ad spend, offline & events (also an old "Flyers" channel), approved shoots — cancelled and unapproved shoots apart', () => {
  const campaignsById = new Map([
    ['meta', { _id: 'meta', platform: 'meta', brand: 'kerala' }],
    ['exp', { _id: 'exp', platform: 'events', brand: 'kerala' }],
    ['fly', { _id: 'fly', channel: 'Flyers', brand: 'main' }],
  ]);
  const metrics = [
    { campaignId: 'meta', day: '2026-12-01', spend: 1000 },
    { campaignId: 'meta', day: '2026-12-08', spend: 999 }, // outside
    { campaignId: 'exp', day: '2026-12-02', spend: 5000 },
    { campaignId: 'fly', day: '2026-12-03', spend: 700 },
  ];
  const shoots = [
    { shootDate: '2026-12-04', status: 'completed', brand: 'kerala', approvedCost: 20000, vendors: [{ amount: 25000 }] },
    { shootDate: '2026-12-05', status: 'cancelled', brand: 'kerala', approvedCost: 9000 },
    { shootDate: '2026-12-05', status: 'planned', brand: 'main', approvedCost: 0, costLines: [{ amount: 4000 }] },
    { shootDate: '2026-11-30', status: 'completed', brand: 'main', approvedCost: 5000 }, // outside
  ];
  const range = { from: '2026-12-01', to: '2026-12-07', brand: 'all' };
  assert.deepEqual(marketingCosts({ metrics, campaignsById, shoots, range }), { adSpend: 1000, offlineEvents: 5700, shoots: 20000, freeWorks: 0, total: 26700, shootsAwaiting: 4000, freeWorksCount: 0, valueGiven: 0 });
  assert.deepEqual(marketingCosts({ metrics, campaignsById, shoots, range: { ...range, brand: 'main' } }), { adSpend: 0, offlineEvents: 700, shoots: 0, freeWorks: 0, total: 700, shootsAwaiting: 4000, freeWorksCount: 0, valueGiven: 0 });
  assert.equal(returnOf(53400, 26700), 2);
  assert.equal(roiPctOf(53400, 26700), 100);
  assert.equal(returnOf(5000, 0), null, 'no cost: no return');
  assert.equal(roiPctOf(5000, 0), null);
});

test('the report: headline with the period before, every source (marketing part shown), campaigns, untagged, trend', () => {
  const campaigns = [
    { _id: 'cA', title: 'Bridal Reels', platform: 'meta', brand: 'kerala', status: 'active' },
    { _id: 'cB', title: 'Expo stall', platform: 'events', brand: 'kerala', status: 'completed' },
    { _id: 'cC', title: 'Spent, sold nothing', platform: 'google', brand: 'kerala' },
  ];
  const leads = [
    ld('L1', { campaignId: 'cA', source: 'Paid Ads Leads' }),
    ld('L2', { campaignId: 'cB', source: 'Walk-in' }),
    ld('L3', { source: 'IG Leads — Kerala Page' }),
    ld('L4', { source: 'Reference', district: 'Thrissur' }),
    ld('L5', { campaignId: 'cA', source: 'Paid Ads Leads' }),
  ];
  const bookings = [
    bk('B1', '2026-12-02', { leadId: 'L1' }), // 10000 · cA
    bk('B2', '2026-12-03', { leadId: 'L2', totalPrice: 23600 }), // 20000 · cB
    bk('B3', '2026-12-03', { leadId: 'L3' }), // 10000 · untagged
    bk('B4', '2026-12-04', { leadId: 'L4' }), // 10000 · not marketing
    bk('B5', '2026-12-05', { district: 'Kochi' }), // 10000 · no lead
    bk('B6', '2026-11-28', { leadId: 'L5' }), // the week before: 10000 · cA
  ];
  const metrics = [
    { campaignId: 'cA', day: '2026-12-01', spend: 4000 },
    { campaignId: 'cB', day: '2026-12-03', spend: 6000 },
    { campaignId: 'cC', day: '2026-12-06', spend: 2000 },
    { campaignId: 'cA', day: '2026-11-27', spend: 5000 },
  ];
  const shoots = [{ shootDate: '2026-12-02', status: 'completed', brand: 'kerala', approvedCost: 8000 }];
  const r = revenueReport({ bookings, leads, campaigns, metrics, shoots, gst: GST, range: { from: '2026-12-01', to: '2026-12-07', brand: 'all' } });
  assert.deepEqual(r.previous, { from: '2026-11-24', to: '2026-11-30' });
  assert.deepEqual(r.costs, { adSpend: 6000, offlineEvents: 6000, shoots: 8000, freeWorks: 0, total: 20000, shootsAwaiting: 0, freeWorksCount: 0, valueGiven: 0 });
  assert.equal(r.kpis.revenue.now, 40000);
  assert.equal(r.kpis.revenue.before, 10000);
  assert.equal(r.kpis.revenue.change, 300);
  assert.equal(r.kpis.bookings.now, 3);
  assert.equal(r.kpis.cost.now, 20000);
  assert.equal(r.kpis.return.now, 2, '₹2 back per ₹1');
  assert.equal(r.kpis.roiPct.now, 100);
  assert.equal(r.kpis.return.before, 2, '10000 ÷ 5000');
  assert.equal(r.kpis.share.now, 66.7, '40000 of all 60000 sales');
  assert.equal(r.kpis.avgBooking.now, 13333.33);
  assert.deepEqual(r.allSales, { revenue: 60000, bookings: 5 });
  // every sale by lead source; "No lead" last
  assert.deepEqual(
    r.sources.map((s) => [s.key, s.bookings, s.revenue, s.marketingRevenue, s.marketingSource]),
    [
      ['profile_awareness', 2, 30000, 20000, false], // walk-in (a campaign's) + reference
      ['instagram', 1, 10000, 10000, true],
      ['meta_ads', 1, 10000, 10000, true],
      [NO_LEAD, 1, 10000, 0, false],
    ],
  );
  assert.equal(r.sources.at(-1).label, 'No lead (booked directly)');
  // campaigns: spend in the period, their bookings' revenue, the return; one that only spent is listed too
  assert.deepEqual(
    r.campaigns.map((c) => [c.title, c.platformLabel, c.spend, c.bookings, c.revenue, c.return]),
    [
      ['Expo stall', 'Events', 6000, 1, 20000, 3.33],
      ['Bridal Reels', 'Meta', 4000, 1, 10000, 2.5],
      ['Spent, sold nothing', 'Google', 2000, 0, 0, 0],
    ],
  );
  assert.deepEqual(r.untagged, { bookings: 1, revenue: 10000 });
  // the trend: a week → by day; it adds up to the headline
  assert.equal(r.trend.length, 7);
  assert.equal(r.trend.reduce((t, b) => t + b.revenue, 0), 40000);
  assert.equal(r.trend.reduce((t, b) => t + b.cost, 0), 20000);
  assert.deepEqual(r.trend.find((b) => b.key === '2026-12-03'), { key: '2026-12-03', label: '3 Dec', from: '2026-12-03', to: '2026-12-03', revenue: 30000, bookings: 2, cost: 6000 });
  // one brand
  const main = revenueReport({ bookings, leads, campaigns, metrics, shoots, gst: GST, range: { from: '2026-12-01', to: '2026-12-07', brand: 'main' } });
  assert.equal(main.kpis.revenue.now, 0, 'every marketing sale here is Kerala');
  assert.equal(main.kpis.cost.now, 0);
  assert.equal(main.kpis.return.now, null);
});

test('the trend: by day up to a month, by week up to 120 days, else by calendar month', () => {
  assert.equal(bucketsOf('2026-12-01', '2026-12-31').length, 31);
  const weeks = bucketsOf('2026-10-01', '2026-12-31');
  assert.equal(weeks.length, 14);
  assert.deepEqual(weeks.at(-1), { key: '2026-12-31', label: '31 Dec', from: '2026-12-31', to: '2026-12-31' });
  const months = bucketsOf('2026-04-15', '2027-03-31');
  assert.equal(months.length, 12);
  assert.deepEqual(months[0], { key: '2026-04', label: 'Apr 26', from: '2026-04-15', to: '2026-04-30' });
  assert.deepEqual(months[10], { key: '2027-02', label: 'Feb 27', from: '2027-02-01', to: '2027-02-28' });
});
