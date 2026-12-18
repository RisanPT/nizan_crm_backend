// Marketing console rules (no database): the marketing settings, briefs, drafts, ref codes, status moves, decisions and roles.
// node --test tests/agentMarketing.test.js. Every text, offer and amount below is SAMPLE data (not the business's offers or prices).
import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePatch } from '../utils/agentSettings.js';
import {
  MARKETING_READ_ROLES,
  MARKETING_WRITE_ROLES,
  briefMoveAllowed,
  mentionsPrice,
  parseBriefQuery,
  refCodeOf,
  refNumberOf,
  toDraftView,
  validateBriefInput,
  validateDecision,
  validateDraftsInput,
} from '../utils/agentMarketing.js';

const PRESET = 'Sample preset offer (test)';
const brief = (over = {}) => ({ market: 'bangalore', languages: ['en', 'kn'], goal: 'leads', dailyBudgetCap: 1500, ...over });
const draft = (over = {}) => ({ language: 'en', headline: 'Sample bridal headline', primaryText: 'Sample primary text for the test.', callToAction: 'SEND_WHATSAPP_MESSAGE', ...over });

test('the marketing settings: mode off or drafts only; presets are 0-20 different texts of 3-200 characters', () => {
  assert.deepEqual(validatePatch({ marketingMode: 'drafts' }).changes, { marketingMode: 'drafts' });
  for (const bad of ['on', 'live', 'publish', true, null]) assert.equal(validatePatch({ marketingMode: bad }).ok, false, String(bad));
  assert.deepEqual(validatePatch({ marketingOfferPresets: [` ${PRESET} `] }).changes, { marketingOfferPresets: [PRESET] });
  assert.deepEqual(validatePatch({ marketingOfferPresets: [] }).changes, { marketingOfferPresets: [] });
  for (const bad of [['ab'], ['x'.repeat(201)], [PRESET, PRESET], Array.from({ length: 21 }, (_, i) => `Sample offer ${i}`), 'one', [1]]) {
    assert.equal(validatePatch({ marketingOfferPresets: bad }).ok, false, JSON.stringify(bad).slice(0, 60));
  }
});

test('a brief: market, languages, goal and a positive budget cap are required; the offer must be an approved preset', () => {
  const ok = validateBriefInput(brief({ weddingWindow: { from: '2027-04-01', to: '2027-05-31' }, offerText: PRESET, portfolioRefs: ['sample-ref-1', 'sample-ref-1'], extraInstructions: 'Warm, short.' }), [PRESET]);
  assert.equal(ok.ok, true, ok.errors.join(' '));
  assert.deepEqual(ok.value.portfolioRefs, ['sample-ref-1']);
  assert.deepEqual(ok.value.weddingWindow, { from: '2027-04-01', to: '2027-05-31' });
  assert.equal(validateBriefInput(brief(), []).value.offerText, '');
  for (const [bad, presets] of [
    [brief({ market: 'mysore' }), []],
    [brief({ languages: [] }), []],
    [brief({ languages: ['en', 'en'] }), []],
    [brief({ languages: ['fr'] }), []],
    [brief({ goal: 'sales' }), []],
    [brief({ dailyBudgetCap: 0 }), []],
    [brief({ dailyBudgetCap: -5 }), []],
    [brief({ dailyBudgetCap: undefined }), []],
    [brief({ dailyBudgetCap: 2_000_000 }), []],
    [brief({ weddingWindow: { from: '2027-05-01', to: '2027-04-01' } }), []],
    [brief({ weddingWindow: { from: 'April' } }), []],
    [brief({ offerText: 'Free text discount' }), [PRESET]],
    [brief({ offerText: PRESET }), []],
    [brief({ portfolioRefs: 'one' }), []],
    [brief({ extraInstructions: 'x'.repeat(1001) }), []],
  ]) {
    assert.equal(validateBriefInput(bad, presets).ok, false, JSON.stringify(bad).slice(0, 80));
  }
});

test('drafts: 1-15, each in one of the brief\'s languages, headline up to 40, text up to 500, a known call to action, a sane audience', () => {
  const b = { languages: ['en', 'kn'] };
  const ok = validateDraftsInput({ drafts: [draft(), draft({ language: 'kn', audienceSuggestion: { cities: ['Bengaluru'], pincodes: ['560034'], ageMin: 22, ageMax: 32, radiusKm: 15 } })] }, b);
  assert.equal(ok.ok, true, ok.errors.join(' '));
  assert.deepEqual(ok.value[0].audienceSuggestion, { cities: [], pincodes: [], ageMin: null, ageMax: null, radiusKm: null });
  assert.equal(validateDraftsInput({ drafts: [] }, b).ok, false);
  assert.equal(validateDraftsInput({ drafts: Array.from({ length: 16 }, () => draft()) }, b).ok, false);
  for (const bad of [
    draft({ language: 'ta' }),
    draft({ headline: '' }),
    draft({ headline: 'x'.repeat(41) }),
    draft({ primaryText: 'x'.repeat(501) }),
    draft({ callToAction: 'BOOK_NOW' }),
    draft({ audienceSuggestion: { pincodes: ['12345'] } }),
    draft({ audienceSuggestion: { ageMin: 16 } }),
    draft({ audienceSuggestion: { ageMin: 30, ageMax: 25 } }),
    draft({ audienceSuggestion: { radiusKm: 500 } }),
  ]) {
    const r = validateDraftsInput({ drafts: [draft(), bad] }, b);
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.match(r.errors[0], /^drafts\[1\]/); // the error names the bad draft
  }
});

test('ref codes: BLRCHN_<market>_<lang>_<n>', () => {
  assert.equal(refCodeOf('bangalore', 'en', 3), 'BLRCHN_bangalore_en_3');
  assert.equal(refNumberOf('BLRCHN_chennai_ta_12'), 12);
  assert.equal(refNumberOf('nonsense'), 0);
});

test('brief status moves: claim only new; drafts and fail only drafting; redraft from failed or with changes requested; close unless closed', () => {
  assert.equal(briefMoveAllowed('claim', 'new'), true);
  assert.equal(briefMoveAllowed('claim', 'drafting'), false);
  assert.equal(briefMoveAllowed('drafts', 'drafting'), true);
  assert.equal(briefMoveAllowed('drafts', 'new'), false);
  assert.equal(briefMoveAllowed('fail', 'drafted'), false);
  assert.equal(briefMoveAllowed('redraft', 'failed'), true);
  assert.equal(briefMoveAllowed('redraft', 'drafted'), false);
  assert.equal(briefMoveAllowed('redraft', 'drafted', { changesRequested: 1 }), true);
  assert.equal(briefMoveAllowed('redraft', 'closed', { changesRequested: 1 }), false);
  assert.equal(briefMoveAllowed('close', 'drafting'), true);
  assert.equal(briefMoveAllowed('close', 'closed'), false);
});

test('decisions: approve needs no comment; reject and request-changes do', () => {
  assert.deepEqual(validateDecision('approve', {}).value, { status: 'approved', comment: '' });
  assert.equal(validateDecision('reject', {}).ok, false);
  assert.equal(validateDecision('request-changes', { comment: 'ok' }).ok, false);
  assert.deepEqual(validateDecision('request-changes', { comment: 'Shorter headline' }).value, { status: 'changes_requested', comment: 'Shorter headline' });
  assert.equal(validateDecision('publish', {}).ok, false);
});

test('a draft view never carries a Meta id; a price or percentage in the copy is flagged for the reviewer', () => {
  const v = toDraftView({ _id: 'd1', briefId: 'b1', market: 'chennai', language: 'ta', headline: 'Sample 10% off', primaryText: 'Sample', callToAction: 'LEARN_MORE', refCode: 'BLRCHN_chennai_ta_1', status: 'approved', metaAdId: 'should-not-show' });
  assert.equal(v.metaAdId, null);
  assert.equal(v.checks.mentionsPrice, true);
  assert.equal(mentionsPrice('Book your date', 'Bridal looks in Chennai'), false);
  assert.equal(mentionsPrice('From ₹9,999'), true);
  assert.equal(mentionsPrice('Rs 5000 only'), true);
});

test('roles: admin and the marketing roles write; managers only read; sales roles neither', () => {
  for (const r of ['admin', 'marketing', 'marketing_admin', 'marketing_manager', 'marketing_executive']) assert.ok(MARKETING_WRITE_ROLES.includes(r), r);
  for (const r of ['manager', 'sales_manager', 'regional_manager']) {
    assert.ok(MARKETING_READ_ROLES.includes(r), r);
    assert.ok(!MARKETING_WRITE_ROLES.includes(r), r);
  }
  for (const r of ['sales', 'sales_executive', 'artist']) assert.ok(!MARKETING_READ_ROLES.includes(r), r);
});

test('the briefs list query ignores bad values', () => {
  assert.deepEqual(parseBriefQuery({ market: 'kerala', status: 'drafted', limit: '5' }), { filter: { market: 'kerala', status: 'drafted' }, market: { market: 'kerala' }, limit: 5 });
  assert.deepEqual(parseBriefQuery({ market: 'x', status: 'y' }).filter, {});
});
