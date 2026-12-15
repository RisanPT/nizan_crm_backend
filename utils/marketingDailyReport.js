// The marketing team's Daily EOD — the two-page template the team files at the end of each day (Social Media / Production), its
// Competitor watch, and how a submitted report's counts feed the per-metric EOD day entry. Pure: no database.
//
//  • Pages: a member files Social, Production or both. The member's own setting wins, then their role's, then a default worked out
//    from what the member counts this month (posting metrics → Social; shoot / edit / editor metrics → Production).
//  • Credit: a SUBMITTED report's counts are credited to the member's metrics (by metric code), only metrics in their activity set
//    for the month and only for the pages (brands) they handle. Leads and ads are company-level and are never credited to a person.
//  • Merge (services/marketingRollup.js): per metric the day's value is max(logs, report) — the report is the whole day, logs are
//    parts of it. Hours are the logged hours, or Out − In when nothing was logged.

export const REPORT_PAGES = ['social', 'production'];
export const BRANDS = ['main', 'kerala'];
export const EDITOR_STATUSES = ['Assigned', 'Editing', 'Draft received', 'Revision', 'Approved', 'Scheduled'];
export const COMPETITOR_CATEGORIES = ['Bridal', 'Party', 'Academy'];
export const COMPETITOR_TIERS = ['direct', 'aspirational', 'emerging'];
export const SENTIMENTS = ['positive', 'mixed', 'negative'];
export const OTHER_PLATFORMS = ['pinterest', 'snapchat', 'youtube', 'facebook'];

/** Metric codes (utils/seedMarketingMaster.js) that make a member a Social / Production filer by default. */
export const SOCIAL_CODES = [5, 6, 7, 8, 18];
export const PRODUCTION_CODES = [1, 2, 3, 19];

/** What a submitted report credits, by metric code. `page` rows are summed over the brands the member handles. */
export const REPORT_METRIC_MAP = [
  { code: 7, label: 'Posts', page: ['posts'] },
  { code: 5, label: 'Reels + Trial reels', page: ['reels', 'trialReels'] },
  { code: 6, label: 'Stories', page: ['stories'] },
  { code: 8, label: 'Collab', page: ['collab'] },
  { code: 18, label: 'Other platforms', other: true },
  { code: 19, label: 'Assigned to editors', pipeline: 'assigned' },
];

const LIMITS = { line: 300, text: 1500, link: 600, ideas: 3, alsoDone: 5, priorities: 3, editorLog: 20 };

const round2 = (n) => Math.round(n * 100) / 100;
const idOf = (v) => (v == null ? '' : String(v._id ?? v));

export const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const isTime = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

/** 'HH:mm' → minutes from midnight, or null. */
const minutesOf = (s) => (isTime(s) ? Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5)) : null);

/** Hours between two 'HH:mm' times on the same day (null unless both are times and Out is after In). */
export const hoursBetween = (inTime, outTime) => {
  const a = minutesOf(inTime);
  const b = minutesOf(outTime);
  if (a == null || b == null || b <= a) return null;
  return round2((b - a) / 60);
};

/** Engagement rate in percent: (avg likes + avg comments) ÷ followers × 100, 2 decimals; null without followers. */
export const engagementRate = ({ followers, avgLikes, avgComments } = {}) => {
  const f = Number(followers);
  if (!Number.isFinite(f) || f <= 0) return null;
  const l = Number(avgLikes) || 0;
  const c = Number(avgComments) || 0;
  if (l + c <= 0) return null;
  return round2(((l + c) / f) * 100);
};

const EMPTY_BLOCKERS = new Set(['', 'none', 'nil', 'no', 'na', 'n/a', 'nope', 'nothing', 'no blockers', 'no blocker', 'nil.', 'none.', '-', '–', '—', '.']);
/** "None", "nil", "-" … mean nothing is blocked. */
export const isEmptyBlocker = (text) => EMPTY_BLOCKERS.has(String(text ?? '').trim().toLowerCase());

// ── cleaning ─────────────────────────────────────────────────────────────────

class InputError extends Error {
  constructor(message, field) {
    super(message);
    this.field = field;
  }
}
const bad = (message, field) => {
  throw new InputError(message, field);
};

const str = (v, max = LIMITS.line) => String(v ?? '').replace(/\s+$/g, '').trim().slice(0, max);

/** A count or an amount typed in the form: blank → null; otherwise a number ≥ 0 (whole unless `decimals`). */
const numOrNull = (v, field, { decimals = false, max = 1e9 } = {}) => {
  if (v === null || v === undefined || (typeof v === 'string' && !v.trim())) return null;
  const n = Number(typeof v === 'string' ? v.replace(/[,₹\s]/g, '') : v);
  if (!Number.isFinite(n)) bad('Numbers only, please.', field);
  if (n < 0) bad('A number cannot be negative.', field);
  if (n > max) bad('That number is too large.', field);
  if (!decimals && !Number.isInteger(n)) bad('Whole numbers only, please.', field);
  return decimals ? round2(n) : n;
};

const boolOrNull = (v) => {
  if (v === true || v === false) return v;
  const s = String(v ?? '').trim().toLowerCase();
  if (['yes', 'y', 'true', '1'].includes(s)) return true;
  if (['no', 'n', 'false', '0'].includes(s)) return false;
  return null;
};

/** A link: blank stays blank; "dropbox.com/…" gets https://; only http(s) is allowed. */
export const cleanLink = (v, field) => {
  let s = str(v, LIMITS.link);
  if (!s) return '';
  if (/\s/.test(s)) bad('A link cannot have spaces in it.', field);
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) {
    if (!/^[\w-]+(\.[\w-]+)+/.test(s)) bad('That does not look like a link.', field);
    s = `https://${s}`;
  }
  if (!/^https?:\/\//i.test(s)) bad('Only web links (https://…) are allowed.', field);
  return s;
};

const timeOrEmpty = (v, field) => {
  const s = str(v, 5);
  if (!s) return '';
  if (!isTime(s)) bad('Use a time like 09:30.', field);
  return s;
};

const dayOrEmpty = (v, field) => {
  const s = str(v, 10);
  if (!s) return '';
  if (!isDay(s)) bad('Use a date like 2026-12-10.', field);
  return s;
};

const listOf = (v, max, field, maxLen = LIMITS.line) => {
  const arr = Array.isArray(v) ? v : [];
  const out = arr.map((x) => str(x, maxLen)).filter(Boolean);
  if (out.length > max) bad(`At most ${max} items.`, field);
  return out;
};

const pick = (obj, key) => (obj && typeof obj === 'object' ? obj[key] : undefined);

const cleanSocial = (s = {}) => {
  const rows = Array.isArray(s.pages) ? s.pages : [];
  const pages = [];
  for (const brand of BRANDS) {
    const r = rows.find((x) => x?.brand === brand);
    if (!r) continue;
    const f = (k) => numOrNull(r[k], `social.pages.${brand}.${k}`, { max: 500 });
    pages.push({ brand, posts: f('posts'), reels: f('reels'), stories: f('stories'), trialReels: f('trialReels'), drafts: f('drafts'), collab: f('collab') });
  }
  const op = s.otherPlatforms ?? {};
  const otherPlatforms = Object.fromEntries(OTHER_PLATFORMS.map((k) => [k, numOrNull(op[k], `social.otherPlatforms.${k}`, { max: 500 })]));
  const ld = s.leads ?? {};
  const leads = {
    igMain: numOrNull(ld.igMain, 'social.leads.igMain', { max: 100000 }),
    igKerala: numOrNull(ld.igKerala, 'social.leads.igKerala', { max: 100000 }),
    whatsapp: numOrNull(ld.whatsapp, 'social.leads.whatsapp', { max: 100000 }),
  };
  const ad = s.ads ?? {};
  const ads = {
    spend: numOrNull(ad.spend, 'social.ads.spend', { decimals: true }),
    reach: numOrNull(ad.reach, 'social.ads.reach'),
    clicks: numOrNull(ad.clicks, 'social.ads.clicks'),
    leads: numOrNull(ad.leads, 'social.ads.leads'),
    bestAd: str(ad.bestAd, LIMITS.text),
  };
  // "NOT REPORTED" unless a figure or the best-ad line was filled in
  ads.reported = [ads.spend, ads.reach, ads.clicks, ads.leads].some((x) => x != null) || !!ads.bestAd;
  return { pages, otherPlatforms, leads, ads };
};

const cleanProduction = (p = {}) => {
  const id = p.ideation ?? {};
  const ideas = (Array.isArray(id.ideas) ? id.ideas : [])
    .map((x, i) => ({ title: str(x?.title), format: str(x?.format, 60), goal: str(x?.goal, 160), _i: i }))
    .filter((x) => x.title || x.format || x.goal)
    .map(({ _i, ...x }) => x);
  if (ideas.length > LIMITS.ideas) bad(`At most ${LIMITS.ideas} ideas.`, 'production.ideation.ideas');
  const pl = p.pipeline ?? {};
  const n = (k) => numOrNull(pl[k], `production.pipeline.${k}`, { max: 1000 });
  const folder = pl.dropboxFolder ?? {};
  const pipeline = {
    plans: n('plans'),
    storyboards: n('storyboards'),
    shot: n('shot'),
    uploaded: n('uploaded'),
    assigned: n('assigned'),
    stuck: str(pl.stuck, LIMITS.text),
    dropboxFolder: { name: str(folder.name, 160), link: cleanLink(folder.link, 'production.pipeline.dropboxFolder.link') },
    turnaroundHours: numOrNull(pl.turnaroundHours, 'production.pipeline.turnaroundHours', { decimals: true, max: 2000 }),
    nextOwner: str(pl.nextOwner, 120),
  };
  const rows = Array.isArray(p.editorLog) ? p.editorLog : [];
  const editorLog = [];
  rows.forEach((r, i) => {
    const row = {
      video: str(r?.video, 200),
      storyboardLink: cleanLink(r?.storyboardLink, `production.editorLog.${i}.storyboardLink`),
      dropboxLink: cleanLink(r?.dropboxLink, `production.editorLog.${i}.dropboxLink`),
      editor: str(r?.editor, 120),
      due: dayOrEmpty(r?.due, `production.editorLog.${i}.due`),
      status: EDITOR_STATUSES.includes(r?.status) ? r.status : '',
      footageId: /^[a-f0-9]{24}$/i.test(String(r?.footageId ?? '')) ? String(r.footageId) : null,
    };
    if (r?.status && !row.status) bad('Pick a status from the list.', `production.editorLog.${i}.status`);
    if (row.video || row.storyboardLink || row.dropboxLink || row.editor || row.due) editorLog.push(row);
  });
  if (editorLog.length > LIMITS.editorLog) bad(`At most ${LIMITS.editorLog} videos in the editor log.`, 'production.editorLog');
  const sh = p.shoot ?? {};
  const shoot = {
    when: str(sh.when, 80),
    location: str(sh.location, 160),
    artistModelConfirmed: boolOrNull(sh.artistModelConfirmed),
    props: str(sh.props, 200),
    permissions: str(sh.permissions, 200),
    shootId: /^[a-f0-9]{24}$/i.test(String(sh.shootId ?? '')) ? String(sh.shootId) : null,
  };
  const af = p.afterShoot ?? {};
  const rounds = numOrNull(af.revisionRounds, 'production.afterShoot.revisionRounds', { max: 20 });
  const afterShoot = {
    rawBackedUp: boolOrNull(af.rawBackedUp),
    editedCut: str(af.editedCut, 200),
    revisionRounds: rounds,
    approvedBy: str(af.approvedBy, 120),
    approvedOn: dayOrEmpty(af.approvedOn, 'production.afterShoot.approvedOn'),
    scheduledPlatform: str(af.scheduledPlatform, 60),
    scheduledOn: dayOrEmpty(af.scheduledOn, 'production.afterShoot.scheduledOn'),
  };
  return {
    ideation: { collectedFrom: str(id.collectedFrom, 200), ideas, bestHook: str(id.bestHook, LIMITS.line) },
    pipeline,
    editorLog,
    shoot,
    afterShoot,
  };
};

/**
 * The Daily EOD form → a clean report, or { ok:false, message, field }. [pages]: the pages this member files (others are dropped).
 * On 'submit': In and Out are required and Out must be after In.
 */
export const cleanDailyReportInput = (body = {}, { today, pages = REPORT_PAGES } = {}) => {
  try {
    const date = str(body.date, 10);
    if (!isDay(date)) bad('The date must be YYYY-MM-DD.', 'date');
    if (today && date > today) bad('You cannot file a report for a future date.', 'date');
    const action = body.action === 'submit' ? 'submit' : 'save';
    const h = body.header ?? {};
    const header = { inTime: timeOrEmpty(h.inTime, 'header.inTime'), outTime: timeOrEmpty(h.outTime, 'header.outTime'), managerName: str(h.managerName, 120) };
    if (action === 'submit') {
      if (!header.inTime) bad('Fill in your In time.', 'header.inTime');
      if (!header.outTime) bad('Fill in your Out time.', 'header.outTime');
      if (hoursBetween(header.inTime, header.outTime) == null) bad('The Out time must be after the In time.', 'header.outTime');
    } else if (header.inTime && header.outTime && hoursBetween(header.inTime, header.outTime) == null) {
      bad('The Out time must be after the In time.', 'header.outTime');
    }
    if (!pages.length) bad('No EOD pages are set for this team member. Ask the Marketing Manager to set them in Setup.', 'pages');
    const social = pages.includes('social') ? cleanSocial(body.social ?? {}) : null;
    const production = pages.includes('production') ? cleanProduction(body.production ?? {}) : null;
    const alsoDone = listOf(body.alsoDone, LIMITS.alsoDone, 'alsoDone');
    const priorities = listOf(body.priorities, LIMITS.priorities, 'priorities');
    const blockers = str(body.blockers, LIMITS.text);
    const sources = {};
    if (body.sources && typeof body.sources === 'object') {
      for (const [k, v] of Object.entries(body.sources).slice(0, 60)) {
        if (/^[\w.]{1,80}$/.test(k) && typeof v === 'string' && v.trim()) sources[k] = v.trim().slice(0, 60);
      }
    }
    return { ok: true, value: { date, action, pages: [...pages], header, social, production, alsoDone, priorities, blockers, sources } };
  } catch (e) {
    if (e instanceof InputError) return { ok: false, message: e.message, field: e.field };
    throw e;
  }
};

/** The Competitor watch part of the form → a clean watch, null when no competitor was picked or named, or { ok:false, … }. */
export const cleanWatchInput = (w, { date } = {}) => {
  try {
    if (!w || typeof w !== 'object') return { ok: true, value: null };
    const competitorId = /^[a-f0-9]{24}$/i.test(String(w.competitorId ?? '')) ? String(w.competitorId) : null;
    const nc = w.newCompetitor ?? {};
    const newName = str(nc.name, 120);
    if (!competitorId && !newName) return { ok: true, value: null };
    const category = COMPETITOR_CATEGORIES.find((c) => c.toLowerCase() === String(w.category ?? nc.category ?? '').trim().toLowerCase()) ?? '';
    const tierRaw = String(w.tier ?? nc.tier ?? '').trim().toLowerCase();
    const tier = COMPETITOR_TIERS.includes(tierRaw) ? tierRaw : '';
    const ig = w.instagram ?? {};
    const instagram = {
      followers: numOrNull(ig.followers, 'watch.instagram.followers'),
      postsPerWeek: numOrNull(ig.postsPerWeek, 'watch.instagram.postsPerWeek', { decimals: true, max: 500 }),
      avgLikes: numOrNull(ig.avgLikes, 'watch.instagram.avgLikes', { decimals: true }),
      avgComments: numOrNull(ig.avgComments, 'watch.instagram.avgComments', { decimals: true }),
    };
    instagram.engagementRate = engagementRate(instagram);
    const bp = w.bestPost ?? {};
    const ha = w.hashtagsAudio ?? {};
    const hl = w.highlights ?? {};
    const op = w.otherPlatforms ?? {};
    const pa = w.paidAds ?? {};
    const on = w.onlinePresence ?? {};
    const fb = w.feedback ?? {};
    const to = w.teamOps ?? {};
    const tk = w.takeaways ?? {};
    const runningSince = dayOrEmpty(pa.runningSince, 'watch.paidAds.runningSince');
    let daysLive = numOrNull(pa.daysLive, 'watch.paidAds.daysLive', { max: 5000 });
    if (daysLive == null && runningSince && date && isDay(date) && runningSince <= date) {
      daysLive = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${runningSince}T00:00:00Z`)) / 86400000);
    }
    const rating = numOrNull(on.googleRating, 'watch.onlinePresence.googleRating', { decimals: true, max: 5 });
    const sentiment = String(fb.sentiment ?? '').trim().toLowerCase();
    const value = {
      competitorId,
      newCompetitor: competitorId ? null : { name: newName, instagram: str(nc.instagram, 200) },
      category,
      tier,
      instagram,
      contentMix: str(w.contentMix, LIMITS.text),
      bestPost: {
        link: cleanLink(bp.link, 'watch.bestPost.link'),
        views: numOrNull(bp.views, 'watch.bestPost.views'),
        likes: numOrNull(bp.likes, 'watch.bestPost.likes'),
        commonThread: str(bp.commonThread, LIMITS.text),
      },
      hooksCaptions: str(w.hooksCaptions, LIMITS.text),
      hashtagsAudio: { hashtags: str(ha.hashtags, LIMITS.text), trendingAudio: boolOrNull(ha.trendingAudio) },
      highlights: { pricing: str(hl.pricing), reviews: str(hl.reviews), faqs: str(hl.faqs), bookings: str(hl.bookings) },
      collaborations: str(w.collaborations, LIMITS.text),
      otherPlatforms: { youtube: str(op.youtube), facebook: str(op.facebook), whatsappBusiness: str(op.whatsappBusiness) },
      paidAds: { format: str(pa.format, 120), offerHook: str(pa.offerHook), cta: str(pa.cta, 120), runningSince, daysLive, leadsGoTo: str(pa.leadsGoTo, 120) },
      onlinePresence: {
        googleRating: rating,
        reviewCount: numOrNull(on.reviewCount, 'watch.onlinePresence.reviewCount'),
        replies: boolOrNull(on.replies),
        website: str(on.website, 200),
        seoRank: str(on.seoRank, 120),
        socialProof: str(on.socialProof),
      },
      feedback: { weakness: str(fb.weakness, LIMITS.text), complaints: str(fb.complaints, LIMITS.text), praise: str(fb.praise, LIMITS.text), sentiment: SENTIMENTS.includes(sentiment) ? sentiment : '' },
      teamOps: {
        teamSize: numOrNull(to.teamSize, 'watch.teamOps.teamSize', { max: 10000 }),
        academy: boolOrNull(to.academy),
        academyFee: str(to.academyFee, 120),
        eventsPerDay: numOrNull(to.eventsPerDay, 'watch.teamOps.eventsPerDay', { decimals: true, max: 1000 }),
        branches: str(to.branches),
      },
      takeaways: { gap: str(tk.gap, LIMITS.text), ideaToAdapt: str(tk.ideaToAdapt, LIMITS.text), pricingMove: str(tk.pricingMove, LIMITS.text) },
    };
    return { ok: true, value };
  } catch (e) {
    if (e instanceof InputError) return { ok: false, message: e.message, field: e.field };
    throw e;
  }
};

// ── pages and credit ─────────────────────────────────────────────────────────

const cleanPages = (v) => (Array.isArray(v) ? REPORT_PAGES.filter((p) => v.includes(p)) : null);

/** The pages a profile of metric codes means by default. */
export const defaultPagesFor = (codes = []) => {
  const set = new Set(codes.map(Number));
  return REPORT_PAGES.filter((p) => (p === 'social' ? SOCIAL_CODES : PRODUCTION_CODES).some((c) => set.has(c)));
};

/** The pages a member files: their own setting, else their role's, else the default from what they count. → { pages, source }. */
export const resolvePages = ({ memberPages = null, rolePages = null, codes = [] } = {}) => {
  const own = cleanPages(memberPages);
  if (own) return { pages: own, source: 'member' };
  const role = cleanPages(rolePages);
  if (role) return { pages: role, source: 'role' };
  return { pages: defaultPagesFor(codes), source: 'default' };
};

/** The brands a member handles (null / empty = every page). */
export const resolveBrands = (brands) => {
  const b = Array.isArray(brands) ? BRANDS.filter((x) => brands.includes(x)) : [];
  return b.length ? b : [...BRANDS];
};

/**
 * What a submitted report credits to the member's metrics: [{ metricId, code, value }] (values > 0 only).
 * [metricByCode]: Map<code, { _id, isActive }>; [allowedIds]: Set of metric ids in the member's activity set for the month;
 * [brands]: the pages they handle.
 */
export const creditedValues = ({ report, brands = BRANDS, metricByCode = new Map(), allowedIds = new Set() } = {}) => {
  const out = [];
  if (!report) return out;
  const handled = resolveBrands(brands);
  const social = report.social ?? null;
  const production = report.production ?? null;
  for (const rule of REPORT_METRIC_MAP) {
    const metric = metricByCode.get(rule.code);
    if (!metric || metric.isActive === false || !allowedIds.has(idOf(metric))) continue;
    let value = 0;
    if (rule.page && social) {
      for (const row of social.pages ?? []) {
        if (!handled.includes(row.brand)) continue;
        for (const k of rule.page) value += Number(row[k]) || 0;
      }
    } else if (rule.other && social) {
      for (const k of OTHER_PLATFORMS) value += Number(social.otherPlatforms?.[k]) || 0;
    } else if (rule.pipeline && production) {
      value = Number(production.pipeline?.[rule.pipeline]) || 0;
    }
    if (value > 0) out.push({ metricId: idOf(metric), code: rule.code, value });
  }
  return out;
};

// ── the day entry ────────────────────────────────────────────────────────────

/** The day check shown on the EOD screens and exports. */
export const dayCheck = (hours, hasCount) => {
  if (hours === 0 && hasCount) return { checkStatus: 'WARNING', checkMessage: 'Hours missing: counts were logged but no time was.' };
  if (hours === 0) return { checkStatus: 'WARNING', checkMessage: 'No hours or counts reported for this day.' };
  if (hours > 24) return { checkStatus: 'WARNING', checkMessage: 'More than 24 hours logged for one day.' };
  return { checkStatus: 'OK', checkMessage: 'OK' };
};

/**
 * The day entry from the day's logs (services/marketingRollup.js sumLogs) and a submitted report: per metric the larger of the two,
 * hours from the logs (or the report's Out − In when nothing was logged).
 */
export const mergeDay = ({ sum = { hours: 0, values: [], notes: '' }, credited = [], reportHours = null, reportNote = '' } = {}) => {
  const values = new Map((sum.values ?? []).map((v) => [idOf(v.metricId), Number(v.value) || 0]));
  for (const c of credited) {
    const key = idOf(c.metricId);
    values.set(key, Math.max(values.get(key) ?? 0, Number(c.value) || 0));
  }
  const list = [...values.entries()].map(([metricId, value]) => ({ metricId, value }));
  const hours = (sum.hours ?? 0) > 0 ? sum.hours : round2(Number(reportHours) || 0);
  const hasCount = list.some((v) => v.value > 0);
  const notes = [sum.notes, reportNote].filter(Boolean).join('\n');
  return { hours, values: list, notes, ...dayCheck(hours, hasCount) };
};

/** The note a submitted report adds to the day entry (exports show it). */
export const reportNoteOf = (report) => {
  if (!report) return '';
  const parts = [`Daily EOD (${(report.pages ?? []).map((p) => (p === 'social' ? 'Social Media' : 'Production')).join(' + ')})`];
  if (report.alsoDone?.length) parts.push(report.alsoDone.join('; '));
  return parts.join(' — ');
};
