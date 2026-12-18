// MARKETING REVENUE (the user's list, 2026-12-07 item #4 "marketing revenue logic"; built 2026-12-08 on the rules the user OK'd —
// "go with your recommendations"). Pure: services/marketingRevenue.js loads, GET /api/marketing/campaign-hub/revenue answers.
//
//  • A SALE — a live booking (utils/marketingOutcomes.js isLiveBooking: not cancelled / rejected / lost / draft / pending) entered by
//    someone who counts toward sales totals (utils/salesRules.js) — the sales reports' rule.
//  • WHEN — the day the booking was MADE (Booking.createdAt, India time): revenue lands in the period it was sold, as the sales reports
//    count it. (The Lead Report and the Campaigns hub count a lead's booking in the period the LEAD arrived — a different question.)
//  • MARKETING'S — the booking's lead (Booking.leadId, else the lead whose Lead.bookingId names it — the earliest) is tagged to a campaign,
//    or came in through a marketing channel: Instagram (either page), Meta / paid ads (and trial campaigns), YouTube, the website.
//    WhatsApp (organic), Reference, Walk-in, Other and bookings with no lead are sales, not marketing's — unless their lead carries a
//    campaign (a click-to-WhatsApp ad, a stall at an expo).
//  • VALUE — the price after discount with GST taken out (utils/workProfit.js revenueOf().taxable), as every marketing figure.
//  • COST — what marketing spent in the period:
//      ad spend           the daily spend records (CampaignDailyMetric) of the period's days, of every campaign but offline / events
//      offline & events   the same records of the campaigns whose platform is Offline or Events (flyers, hoardings, expos)
//      shoots             the amount the Finance Head APPROVED (MarketingShoot.approvedCost) of each shoot whose day is in the period;
//                         a cancelled shoot does not count; a shoot with a cost never approved is shown apart ("awaiting approval")
//      free works         what the period's NO-INCOME works cost (influencer collaborations, marketing shoots, complimentary works —
//                         utils/workType.js): their artists' expenses, fleet and freelancer pay as Work Profit places them, on the
//                         work's day (2026-12-17). Their value given (what a client would have paid) is shown beside it, not counted.
//  • RETURN — marketing revenue ÷ cost (₹ back per ₹1 spent); ROI = (revenue − cost) ÷ cost × 100. Both "—" (null) with no cost.
//  • BRAND — a booking takes its lead's brand (the campaign's, else the Instagram page, else the place — utils/marketingLeadStages.js
//    leadBrand); a booking with no lead, its own place. Campaign spend: the campaign's brand. A shoot: its own.
import { revenueOf } from './workProfit.js';
import { isLiveBooking, brandOfCampaign } from './marketingOutcomes.js';
import { SOURCE_GROUPS, groupKeyOfSource, isWebsiteLead, leadBrand, sourceKeyOf } from './marketingLeadStages.js';
import { addDays, daysBetween, changePct, istDay, previousRange } from './marketingTeamStats.js';
import { platformOfCampaign, PLATFORMS } from './marketingCampaignStats.js';
import { shootCostTotal } from './shootCost.js';

/** The lead sources that are marketing's (the keys of utils/marketingLeadStages.js SOURCES). */
export const MARKETING_SOURCE_KEYS = ['ig_main', 'ig_kerala', 'meta_ads', 'youtube', 'website'];
/** The four lead sources (2026-12-08) that are marketing's channels: Instagram and Meta Ad. */
export const MARKETING_GROUP_KEYS = ['instagram', 'meta_ads'];
/** The campaign platforms whose spend is "offline & events" rather than ad spend. */
export const OFFLINE_PLATFORMS = ['offline', 'events'];
/** A booking with no lead behind it. */
export const NO_LEAD = 'no_lead';
export const NO_LEAD_LABEL = 'No lead (booked directly)';

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const round2 = (n) => Math.round(n * 100) / 100;
const ms = (d) => (d ? new Date(d).getTime() : Number.POSITIVE_INFINITY);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Marketing's lead: tagged to a campaign, or from a marketing channel. */
export const isMarketingLead = (lead) =>
  !!lead && (!!idOf(lead.campaignId) || MARKETING_SOURCE_KEYS.includes(sourceKeyOf(lead.source)) || isWebsiteLead(lead));

/**
 * Each booking's lead → Map(bookingId → lead). The lead it names (Booking.leadId) when that lead is loaded; else the earliest-arriving lead
 * whose Lead.bookingId names it.
 */
export const leadsOfBookings = (bookings = [], leads = []) => {
  const byId = new Map(leads.map((l) => [idOf(l), l]));
  const pointing = new Map(); // bookingId → the earliest lead that points at it
  for (const l of leads) {
    const b = idOf(l.bookingId);
    if (!b) continue;
    const cur = pointing.get(b);
    if (!cur || ms(l.leadDate ?? l.createdAt) < ms(cur.leadDate ?? cur.createdAt)) pointing.set(b, l);
  }
  const out = new Map();
  for (const b of bookings) {
    const lead = byId.get(idOf(b.leadId)) ?? pointing.get(idOf(b)) ?? null;
    if (lead) out.set(idOf(b), lead);
  }
  return out;
};

/** The brand a booking belongs to: its lead's (with the lead's campaign), else the booking's own place. */
export const bookingBrand = (booking, lead, campaignsById = new Map()) => {
  if (lead) {
    const c = lead.campaignId ? campaignsById.get(idOf(lead.campaignId)) : null;
    return leadBrand(c ? { ...lead, campaignBrand: brandOfCampaign(c) } : lead);
  }
  return leadBrand({ source: '', region: booking?.region, district: booking?.district });
};

/**
 * The sales of the loaded bookings, each read once: → [{ id, day, value, marketing, sourceKey, campaignId, brand, bookingNumber }].
 * Only sales (live, counted toward sales totals); brand 'all' keeps every one.
 */
export const saleRows = ({ bookings = [], leads = [], campaignsById = new Map(), gst = {}, countsTowardSales = () => true, brand = 'all' }) => {
  const leadOf = leadsOfBookings(bookings, leads);
  const out = [];
  for (const b of bookings) {
    if (!isLiveBooking(b) || !countsTowardSales(b)) continue;
    const lead = leadOf.get(idOf(b)) ?? null;
    const br = bookingBrand(b, lead, campaignsById);
    if (brand !== 'all' && br !== brand) continue;
    out.push({
      id: idOf(b),
      day: istDay(b.createdAt),
      value: revenueOf(b, gst).taxable,
      marketing: isMarketingLead(lead),
      sourceKey: lead ? groupKeyOfSource(sourceKeyOf(lead.source)) : NO_LEAD, // one of the four lead sources
      campaignId: lead ? idOf(lead.campaignId) : '',
      brand: br,
      bookingNumber: b.bookingNumber ?? '',
    });
  }
  return out;
};

const inRange = (day, { from, to }) => !!day && day >= from && day <= to;

/**
 * The no-income works as cost rows (services/workProfit.js workProfitFor({ only: 'non_paying' }).works) →
 * [{ day, brand, cost, valueGiven, workType, shootMakeup }]: day = the work's first day (India time), brand by its place.
 * shootMakeup: a Marketing shoot's makeup booking — part of its SHOOT, not a free work of its own (user 2026-12-18): its cost is the
 * shoot's (as in Shoot Reports) and it is not counted as a work given free.
 */
export const freeWorkRows = (works = []) =>
  works.map(({ booking, row }) => ({
    day: istDay(booking.serviceStart),
    brand: bookingBrand(booking, null, new Map()),
    cost: num(row?.costs?.total),
    valueGiven: num(row?.valueGiven),
    workType: booking.workType ?? '',
    shootMakeup: String(booking.workType ?? '').toLowerCase() === 'marketing_shoot' && !!booking.shootId,
  }));

/** What marketing spent in [range] → { adSpend, offlineEvents, shoots, freeWorks, total, shootsAwaiting, freeWorksCount, valueGiven }. */
export const marketingCosts = ({ metrics = [], campaignsById = new Map(), shoots = [], freeWorks = [], range }) => {
  const { brand = 'all' } = range;
  let adSpend = 0;
  let offlineEvents = 0;
  for (const m of metrics) {
    if (!inRange(m.day, range)) continue;
    const c = campaignsById.get(idOf(m.campaignId));
    if (brand !== 'all' && brandOfCampaign(c) !== brand) continue;
    if (OFFLINE_PLATFORMS.includes(platformOfCampaign(c))) offlineEvents += num(m.spend);
    else adSpend += num(m.spend);
  }
  let shootCost = 0;
  let shootsAwaiting = 0;
  for (const s of shoots) {
    if (!inRange(s.shootDate, range) || s.status === 'cancelled') continue;
    if (brand !== 'all' && (s.brand === 'kerala' ? 'kerala' : 'main') !== brand) continue;
    if (num(s.approvedCost) > 0) shootCost += num(s.approvedCost);
    else if (shootCostTotal(s) > 0) shootsAwaiting += shootCostTotal(s);
  }
  let freeCost = 0;
  let freeCount = 0;
  let valueGiven = 0;
  for (const w of freeWorks) {
    if (!inRange(w.day, range)) continue;
    if (brand !== 'all' && w.brand !== brand) continue;
    // a Marketing shoot's makeup booking: what it cost (artists, travel, vehicle) is the shoot's
    if (w.shootMakeup) {
      shootCost += num(w.cost);
      continue;
    }
    freeCost += num(w.cost);
    valueGiven += num(w.valueGiven);
    freeCount += 1;
  }
  return {
    adSpend: round2(adSpend),
    offlineEvents: round2(offlineEvents),
    shoots: round2(shootCost),
    freeWorks: round2(freeCost),
    total: round2(adSpend + offlineEvents + shootCost + freeCost),
    shootsAwaiting: round2(shootsAwaiting),
    freeWorksCount: freeCount,
    valueGiven: round2(valueGiven),
  };
};

/** Revenue ÷ cost (₹ back per ₹1), two decimals; null with no cost. */
export const returnOf = (revenue, cost) => (num(cost) > 0 ? round2(num(revenue) / num(cost)) : null);
/** (revenue − cost) ÷ cost × 100, one decimal; null with no cost. */
export const roiPctOf = (revenue, cost) => (num(cost) > 0 ? Math.round(((num(revenue) - num(cost)) / num(cost)) * 1000) / 10 : null);

/** The headline figures of one period's sales and cost. */
export const periodFigures = (rows, costs) => {
  const mk = rows.filter((r) => r.marketing);
  const revenue = round2(mk.reduce((t, r) => t + r.value, 0));
  const allRevenue = round2(rows.reduce((t, r) => t + r.value, 0));
  return {
    revenue,
    bookings: mk.length,
    cost: costs.total,
    return: returnOf(revenue, costs.total),
    roiPct: roiPctOf(revenue, costs.total),
    share: allRevenue > 0 ? Math.round((revenue / allRevenue) * 1000) / 10 : null,
    avgBooking: mk.length ? round2(revenue / mk.length) : null,
    allRevenue,
    allBookings: rows.length,
  };
};

const KPI_KEYS = ['revenue', 'bookings', 'cost', 'return', 'roiPct', 'share', 'avgBooking'];
const kpis = (now, before) =>
  Object.fromEntries(
    KPI_KEYS.map((k) => [k, { now: now[k], before: before[k], change: now[k] == null || before[k] == null ? null : changePct(now[k], before[k]) }]),
  );

const dayLabel = (day) => `${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1]}`;

/**
 * The trend's buckets over [from, to]: a range of up to 31 days by day, up to 120 days by week (7-day pieces from the start), longer by
 * calendar month — each { key, label, from, to } clipped to the range.
 */
export const bucketsOf = (from, to) => {
  const days = daysBetween(from, to) + 1;
  const out = [];
  if (days <= 31) {
    for (let d = from; d <= to; d = addDays(d, 1)) out.push({ key: d, label: dayLabel(d), from: d, to: d });
    return out;
  }
  if (days <= 120) {
    for (let d = from; d <= to; d = addDays(d, 7)) {
      const end = addDays(d, 6) < to ? addDays(d, 6) : to;
      out.push({ key: d, label: dayLabel(d), from: d, to: end });
    }
    return out;
  }
  let d = from;
  while (d <= to) {
    const month = d.slice(0, 7);
    const [y, m] = month.split('-').map(Number);
    const last = addDays(`${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01`, -1);
    const end = last < to ? last : to;
    out.push({ key: month, label: `${MONTHS[m - 1]} ${String(y).slice(2)}`, from: d, to: end });
    d = addDays(end, 1);
  }
  return out;
};

/** Every sale of the period by lead source (the four): what each brought, and how much of it is marketing's. Biggest first; "No lead" last. */
export const sourceRows = (rows) => {
  const by = new Map();
  for (const r of rows) {
    const cur = by.get(r.sourceKey) ?? { key: r.sourceKey, label: r.sourceKey === NO_LEAD ? NO_LEAD_LABEL : (SOURCE_GROUPS.find((g) => g.key === r.sourceKey)?.label ?? r.sourceKey), bookings: 0, revenue: 0, marketingBookings: 0, marketingRevenue: 0 };
    cur.bookings += 1;
    cur.revenue += r.value;
    if (r.marketing) {
      cur.marketingBookings += 1;
      cur.marketingRevenue += r.value;
    }
    by.set(r.sourceKey, cur);
  }
  return [...by.values()]
    .map((x) => ({ ...x, revenue: round2(x.revenue), marketingRevenue: round2(x.marketingRevenue), marketingSource: MARKETING_GROUP_KEYS.includes(x.key) }))
    .sort((a, b) => (a.key === NO_LEAD) - (b.key === NO_LEAD) || b.revenue - a.revenue || a.label.localeCompare(b.label));
};

/**
 * Each campaign that spent or sold in the period: its spend, the marketing bookings of its leads and their revenue, the return.
 * → { rows, untagged: { bookings, revenue } } — untagged = marketing sales whose lead has no campaign (organic Instagram, YouTube…).
 */
export const campaignRevenueRows = ({ rows, metrics = [], campaignsById = new Map(), range }) => {
  const { brand = 'all' } = range;
  const by = new Map();
  const get = (id) => {
    if (!by.has(id)) {
      const c = campaignsById.get(id);
      const platform = platformOfCampaign(c);
      by.set(id, {
        id,
        title: c?.title ?? 'A removed campaign',
        platform,
        platformLabel: PLATFORMS.find((p) => p.key === platform)?.label ?? 'Not set',
        brand: brandOfCampaign(c),
        status: c?.status ?? '',
        spend: 0,
        bookings: 0,
        revenue: 0,
      });
    }
    return by.get(id);
  };
  for (const m of metrics) {
    if (!inRange(m.day, range) || !num(m.spend)) continue;
    const id = idOf(m.campaignId);
    if (brand !== 'all' && brandOfCampaign(campaignsById.get(id)) !== brand) continue;
    get(id).spend += num(m.spend);
  }
  const untagged = { bookings: 0, revenue: 0 };
  for (const r of rows) {
    if (!r.marketing) continue;
    if (!r.campaignId) {
      untagged.bookings += 1;
      untagged.revenue += r.value;
      continue;
    }
    const c = get(r.campaignId);
    c.bookings += 1;
    c.revenue += r.value;
  }
  const list = [...by.values()]
    .map((c) => ({ ...c, spend: round2(c.spend), revenue: round2(c.revenue), return: returnOf(c.revenue, c.spend) }))
    .sort((a, b) => b.revenue - a.revenue || b.spend - a.spend || a.title.localeCompare(b.title));
  return { rows: list, untagged: { bookings: untagged.bookings, revenue: round2(untagged.revenue) } };
};

/** Marketing revenue and cost per bucket of the range (bucketsOf). */
export const trendRows = ({ rows, metrics = [], campaignsById = new Map(), shoots = [], freeWorks = [], range }) =>
  bucketsOf(range.from, range.to).map((b) => {
    const part = { ...range, from: b.from, to: b.to };
    const mk = rows.filter((r) => r.marketing && inRange(r.day, part));
    return {
      key: b.key,
      label: b.label,
      from: b.from,
      to: b.to,
      revenue: round2(mk.reduce((t, r) => t + r.value, 0)),
      bookings: mk.length,
      cost: marketingCosts({ metrics, campaignsById, shoots, freeWorks, range: part }).total,
    };
  });

/**
 * The whole Marketing Revenue answer for [range] ({ from, to, brand }) and the period of the same length before it.
 * Inputs (each loaded for both periods): bookings made in them, their leads, every campaign, the daily spend records, the shoots.
 */
export const revenueReport = ({ bookings = [], leads = [], campaigns = [], metrics = [], shoots = [], freeWorks = [], gst = {}, countsTowardSales = () => true, range }) => {
  const prev = { ...previousRange(range), brand: range.brand };
  const campaignsById = new Map(campaigns.map((c) => [idOf(c), c]));
  const all = saleRows({ bookings, leads, campaignsById, gst, countsTowardSales, brand: range.brand });
  const now = all.filter((r) => inRange(r.day, range));
  const before = all.filter((r) => inRange(r.day, prev));
  const costs = marketingCosts({ metrics, campaignsById, shoots, freeWorks, range });
  const previousCosts = marketingCosts({ metrics, campaignsById, shoots, freeWorks, range: prev });
  const figures = periodFigures(now, costs);
  const camp = campaignRevenueRows({ rows: now, metrics, campaignsById, range });
  return {
    from: range.from,
    to: range.to,
    brand: range.brand,
    previous: { from: prev.from, to: prev.to },
    kpis: kpis(figures, periodFigures(before, previousCosts)),
    allSales: { revenue: figures.allRevenue, bookings: figures.allBookings },
    costs,
    previousCosts,
    sources: sourceRows(now),
    campaigns: camp.rows,
    untagged: camp.untagged,
    trend: trendRows({ rows: now, metrics, campaignsById, shoots, freeWorks, range }),
  };
};
