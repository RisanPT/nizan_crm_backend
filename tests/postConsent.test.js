import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanConsent, reviewAnswer, consentAnswers, consentOf, consentLabel, dropboxWorksIn, MAX_CONSENT_NOTE } from '../utils/postConsent.js';

const at = (d) => new Date(`2026-12-${String(d).padStart(2, '0')}T10:00:00Z`);

test('staff record Yes or No, with a short note', () => {
  assert.match(cleanConsent({}).message, /Yes or No/);
  assert.match(cleanConsent({ answer: 'maybe' }).message, /Yes or No/);
  assert.deepEqual(cleanConsent({ answer: ' YES ', note: '  On  WhatsApp ' }).value, { answer: 'yes', note: 'On WhatsApp' });
  assert.equal(cleanConsent({ answer: 'no', note: 'x'.repeat(400) }).value.note.length, MAX_CONSENT_NOTE);
});

test('her review form: the tick is a yes, a review sent without it a no; one not sent says nothing', () => {
  assert.equal(reviewAnswer({ status: 'pending', marketingConsent: true }), null);
  assert.equal(reviewAnswer({ status: 'submitted', submittedAt: null, marketingConsent: true }), null);
  assert.deepEqual(reviewAnswer({ status: 'submitted', submittedAt: at(5), marketingConsent: true, tagConsent: true }), {
    answer: 'yes', source: 'review', at: at(5), byName: '', note: '', mayTag: true,
  });
  assert.equal(reviewAnswer({ status: 'submitted', submittedAt: at(5) }).answer, 'no');
});

test('the LATEST answer counts — she may change her mind; never asked = unknown', () => {
  assert.deepEqual(consentOf({}), { state: 'unknown', source: '', at: null, byName: '', note: '', mayTag: false });
  const staffYes = { answer: 'yes', note: 'At booking', byName: 'Riya', at: at(1) };
  const formNo = { status: 'submitted', submittedAt: at(6), marketingConsent: false, tagConsent: true };
  assert.equal(consentOf({ staff: [staffYes] }).state, 'yes');
  assert.deepEqual(consentOf({ staff: [staffYes], reviews: [formNo] }), { state: 'no', source: 'review', at: at(6), byName: '', note: '', mayTag: false });
  const later = { answer: 'yes', note: 'She agreed on WhatsApp', byName: 'Riya', at: at(8) };
  const c = consentOf({ staff: [staffYes, later], reviews: [formNo] });
  assert.equal(c.state, 'yes');
  assert.equal(c.note, 'She agreed on WhatsApp');
  assert.equal(c.mayTag, true, 'her own tag tick, with a yes');
  assert.deepEqual(consentAnswers({ staff: [staffYes, later], reviews: [formNo] }).map((a) => [a.source, a.answer]), [
    ['staff', 'yes'],
    ['review', 'no'],
    ['staff', 'yes'],
  ]);
  assert.equal(consentOf({ staff: [{ answer: 'maybe', at: at(9) }, staffYes] }).state, 'yes', 'nonsense is ignored');
  assert.equal(consentLabel('no'), 'Client said no to posting');
  assert.equal(consentLabel('whatever'), 'Client not asked about posting');
});

test('the Dropbox works in an answer, wherever they sit — never an Instagram post or anything else', () => {
  const reel = { id: 'r1', source: 'dropbox', mediaType: 'video' };
  const galleryPost = { id: 'g1', source: 'dropbox', mediaType: 'video', bookingId: 'b1' };
  const ig = { id: 'i1', source: 'instagram', mediaType: 'video', bookingId: 'b1' };
  const footage = { source: 'dropbox', day: '2026-12-01' };
  const body = { posts: [reel, ig], work: { items: [galleryPost], footage }, when: new Date() };
  assert.deepEqual(dropboxWorksIn(body).map((w) => [w.itemId, w.bookingId]), [
    ['r1', ''],
    ['g1', 'b1'],
  ]);
  assert.deepEqual(dropboxWorksIn(null), []);
});
