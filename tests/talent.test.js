import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../utils/talent.js';

const ID1 = 'a'.repeat(24);
const ID2 = 'b'.repeat(24);
const BK = 'c'.repeat(24);
const TODAY = '2026-12-17';

test('talent lines: kinds, names, keys kept, no one twice, fees only for those who may see them', () => {
  assert.equal(T.cleanTalentLines('x').ok, false);
  assert.match(T.cleanTalentLines([{ kind: 'aunt', name: 'X' }]).message, /bride, model/);
  assert.match(T.cleanTalentLines([{ kind: 'model' }]).message, /needs a name/);
  assert.match(T.cleanTalentLines([{ kind: 'model', talentId: ID1 }, { kind: 'model', talentId: ID1 }]).message, /twice/);
  const old = [{ key: 't1', kind: 'model', talentId: ID1, name: 'Riya', fee: 5000, releaseId: 'r1' }];
  // a fee typed by someone who may not set fees is refused, never quietly dropped (TL-14)
  assert.match(T.cleanTalentLines([{ key: 't1', kind: 'model', talentId: ID1, fee: 9000 }], { old }).message, /Only a Marketing Manager/);
  assert.match(T.cleanTalentLines([{ kind: 'celebrity', talentId: ID2, fee: 50000 }], { old }).message, /Only a Marketing Manager/);
  const v = T.cleanTalentLines([{ key: 't1', kind: 'model', talentId: ID1, fee: null }, { kind: 'celebrity', talentId: ID2 }, { kind: 'bride', bookingId: BK, fee: 100 }], { old });
  assert.ok(v.ok, v.message);
  assert.equal(v.value[0].key, 't1');
  assert.equal(v.value[0].fee, 5000, 'the old fee stays when they may not see fees (a blank sent back is left alone)');
  assert.equal(v.value[0].releaseId, 'r1');
  assert.equal(v.value[1].fee, null);
  assert.equal(v.value[1].key, 't2');
  assert.equal(v.value[2].fee, null, 'a bride has no fee');
  assert.equal(v.value[2].talentId, null);
  assert.equal(v.seq, 3);
  const w = T.cleanTalentLines([{ key: 't1', kind: 'model', talentId: ID1, fee: 9000 }], { old, canSeeFees: true });
  assert.equal(w.value[0].fee, 9000);
  assert.match(T.cleanTalentLines([{ kind: 'model', name: 'A', fee: -3 }], { canSeeFees: true }).message, /amount/);
  assert.equal(T.cleanTalentLines([{ kind: 'model', name: 'A', fee: 7000 }], { canSeeFees: true }).value[0].fee, 7000, 'a fee on a new line');
});

test('talent keys are never re-used, a key follows its person only, a bride needs her booking (TL-3 / TL-4)', () => {
  assert.equal(T.nextKey([{ key: 't1' }, { key: 't2' }]), 't3');
  assert.equal(T.nextKey([{ key: 't1' }], 5), 't6', 'above the highest ever given');
  assert.equal(T.keyNumber('t12'), 12);
  assert.equal(T.keyNumber('x'), 0);
  // removed t2, then someone new: t3 (seq 2), never t2
  const old = [{ key: 't1', kind: 'model', talentId: ID1, name: 'Riya', releaseId: 'r1' }];
  const v = T.cleanTalentLines([{ key: 't1', kind: 'model', talentId: ID1 }, { kind: 'model', name: 'New' }], { old, seq: 2 });
  assert.equal(v.value[1].key, 't3');
  assert.equal(v.seq, 3);
  // the same key sent for another person: a new line, without the first one's release
  const w = T.cleanTalentLines([{ key: 't1', kind: 'model', talentId: ID2 }], { old, seq: 1 });
  assert.equal(w.value[0].key, 't2');
  assert.equal(w.value[0].releaseId, null);
  // a key sent twice is refused
  assert.match(T.cleanTalentLines([{ key: 't1', kind: 'model', talentId: ID1 }, { key: 't1', kind: 'model', name: 'B' }], { old }).message, /changed/);
  // a "bride" typed by name with no booking is refused
  assert.match(T.cleanTalentLines([{ kind: 'bride', name: 'A model' }]).message, /booking/);
  assert.ok(T.samePerson({ talentId: ID1 }, { talentId: ID1, name: 'other' }));
  assert.ok(!T.samePerson({ talentId: ID1 }, { talentId: ID2 }));
  assert.ok(T.samePerson({ name: ' Riya  K ' }, { name: 'riya k' }));
  assert.ok(!T.samePerson({ name: 'Riya' }, { name: 'Anu' }));
});

test('kind from profession, signing name match (TL-15 / TL-23)', () => {
  assert.equal(T.kindFromProfession('Fashion model'), 'model');
  assert.equal(T.kindFromProfession('Instagram influencer'), 'influencer');
  assert.equal(T.kindFromProfession('Actress'), 'celebrity');
  assert.equal(T.kindFromProfession(''), 'celebrity');
  assert.equal(T.kindFromProfession('Dancer'), 'other');
  assert.ok(T.nameMatches('Riya Krishnan', 'Riya K'));
  assert.ok(T.nameMatches('riya', 'Riya'));
  assert.ok(!T.nameMatches('Ri', 'Riya Krishnan'), 'a 2-letter part no longer passes');
  assert.ok(!T.nameMatches('Anu', 'Riya'));
  assert.ok(T.nameMatches('Al', 'Al'), 'a short name in full');
  assert.equal(T.cleanSignature({ signedName: 'Ri', agree: true }, { expectedName: 'Riya' }).ok, false);
});

test('a bride\'s NO blocks (manager override), not asked only warns; a running document beats an ended one (TL-16 / TL-22)', () => {
  const no = T.consentOf({ kind: 'bride' }, { bride: { state: 'no' }, today: TODAY });
  assert.equal(no.state, 'no');
  const r = T.rightsOf([{ name: 'Asha', kind: 'bride', consent: no }], TODAY);
  assert.equal(r.brideNo, true);
  assert.equal(r.brideWarn, false);
  assert.equal(T.postingCheck(r, { today: TODAY }).block, true);
  const warn = T.rightsOf([{ name: 'Asha', kind: 'bride', consent: T.consentOf({ kind: 'bride' }, { bride: null, today: TODAY }) }], TODAY);
  assert.equal(T.postingCheck(warn, { today: TODAY }).block, false);
  assert.equal(T.postingCheck(warn, { today: TODAY }).warn, true);
  const ended = { status: 'signed', until: '2026-01-01', platforms: ['instagram'] };
  const fresh = { status: 'signed', until: '2027-12-31', platforms: ['instagram', 'facebook'] };
  const c = T.consentOf({ kind: 'model' }, { agreement: ended, release: fresh, today: TODAY });
  assert.equal(c.state, 'ok');
  assert.equal(c.until, '2027-12-31');
  assert.equal(T.consentOf({ kind: 'model' }, { agreement: ended, today: TODAY }).state, 'expired');
});

test('celebrityIds and the fees as cost lines (other cost lines kept)', () => {
  const lines = [
    { key: 't1', kind: 'bride', bookingId: BK, name: 'Asha' },
    { key: 't2', kind: 'model', talentId: ID1, name: 'Riya', fee: 8000 },
    { key: 't3', kind: 'celebrity', talentId: ID2, name: 'Star', fee: 50000 },
    { key: 't4', kind: 'other', name: 'Groom', fee: 0 },
  ];
  assert.deepEqual(T.celebrityIdsOf(lines), [ID1, ID2]);
  const cost = T.talentCostLines([{ category: 'studio', label: 'Studio', amount: 3000 }, { category: 'talent', label: 'Talent: old', amount: 1, talentKey: 't9' }], lines);
  assert.deepEqual(cost, [
    { category: 'studio', label: 'Studio', amount: 3000 },
    { category: 'talent', label: 'Talent: Riya', amount: 8000, talentKey: 't2' },
    { category: 'celebrity_fee', label: 'Talent: Star', amount: 50000, talentKey: 't3' },
  ]);
});

test('consent by kind: a bride is warned (never blocked); a model needs a signed release; a celebrity an agreement', () => {
  assert.equal(T.consentOf({ kind: 'bride' }, { bride: { state: 'yes' }, today: TODAY }).state, 'ok');
  assert.equal(T.consentOf({ kind: 'bride' }, { bride: null, today: TODAY }).state, 'warn');
  assert.equal(T.consentOf({ kind: 'model' }, { today: TODAY }).state, 'missing');
  assert.equal(T.consentOf({ kind: 'model' }, { release: { status: 'pending' }, today: TODAY }).state, 'pending');
  const signed = { status: 'signed', platforms: ['instagram'], until: '2027-06-30', mayTag: false, approvalNeeded: true };
  const c = T.consentOf({ kind: 'model' }, { release: signed, today: TODAY });
  assert.equal(c.state, 'ok');
  assert.equal(c.mayTag, false);
  assert.equal(c.approvalNeeded, true);
  assert.equal(T.consentOf({ kind: 'model' }, { release: { ...signed, until: '2026-12-01' }, today: TODAY }).state, 'expired');
  assert.equal(T.consentOf({ kind: 'celebrity' }, { release: signed, today: TODAY }).state, 'missing', 'a celebrity needs an agreement, not a release');
  assert.equal(T.consentOf({ kind: 'celebrity' }, { agreement: { status: 'draft' }, today: TODAY }).state, 'pending');
  assert.equal(T.consentOf({ kind: 'celebrity' }, { agreement: { ...signed }, today: TODAY }).state, 'ok');
  assert.equal(T.consentOf({ kind: 'influencer' }, { agreement: { ...signed }, today: TODAY }).state, 'ok', 'an influencer may have an agreement instead');
});

test('rights of an output = the narrowest of the people in it', () => {
  const ok = (until, platforms, approvalNeeded = false) => ({ state: 'ok', until, platforms, approvalNeeded });
  const r = T.rightsOf(
    [
      { name: 'Asha', kind: 'bride', consent: { state: 'warn' } },
      { name: 'Riya', kind: 'model', consent: ok('2027-06-30', ['instagram', 'facebook', 'website']) },
      { name: 'Star', kind: 'celebrity', consent: ok('2027-03-31', ['instagram', 'youtube'], true) },
    ],
    TODAY,
  );
  assert.equal(r.until, '2027-03-31');
  assert.deepEqual(r.platforms, ['instagram']);
  assert.deepEqual(r.missing, []);
  assert.equal(r.brideWarn, true);
  assert.deepEqual(r.approvalNeeded, ['Star']);
  assert.equal(r.expired, false);
  const none = T.rightsOf([{ name: 'Asha', kind: 'bride', consent: { state: 'ok' } }], TODAY);
  assert.equal(none.platforms, null, 'no limits when only a consenting bride is in it');
  const missing = T.rightsOf([{ name: 'Riya', kind: 'model', consent: { state: 'missing', platforms: [] } }], TODAY);
  assert.deepEqual(missing.missing, ['Riya']);
  assert.equal(T.rightsOf([{ name: 'Riya', kind: 'model', consent: { state: 'expired', until: '2026-12-01', platforms: ['instagram'] } }], TODAY).expired, true);
});

test('posting check: blocked without a release, after the end, or on a platform not allowed; the bride only warns', () => {
  assert.equal(T.postingCheck(null).ok, true);
  const b = T.postingCheck({ missing: ['Riya'], platforms: [] }, { today: TODAY });
  assert.equal(b.block, true);
  assert.match(b.reasons[0], /Riya/);
  assert.match(T.postingCheck({ until: '2026-12-01', platforms: ['instagram'] }, { today: TODAY }).reasons[0], /ended/);
  assert.match(T.postingCheck({ platforms: ['website'] }, { platform: 'instagram', today: TODAY }).reasons[0], /Instagram is not allowed/);
  const w = T.postingCheck({ platforms: null, brideWarn: true }, { today: TODAY });
  assert.equal(w.block, false);
  assert.equal(w.warn, true);
});

test('override: a manager, with a reason', () => {
  assert.equal(T.cleanOverride({}, { isManager: true }).ok, false);
  assert.equal(T.cleanOverride({ override: true, overrideReason: 'Signed on paper, scanning it' }, { isManager: false }).code, 403);
  assert.equal(T.cleanOverride({ override: true, overrideReason: 'ok' }, { isManager: true }).code, 400);
  assert.deepEqual(T.cleanOverride({ override: true, overrideReason: 'Signed on paper, scanning it' }, { isManager: true }), { ok: true, reason: 'Signed on paper, scanning it' });
});

test('signature: their own name, the tick, and a guardian for a minor (no ID numbers)', () => {
  assert.match(T.cleanSignature({ signedName: 'R', agree: true }).message, /full name/);
  assert.match(T.cleanSignature({ signedName: 'Riya Nair', agree: false }).message, /Tick/);
  assert.match(T.cleanSignature({ signedName: 'Somebody Else', agree: true }, { expectedName: 'Riya Nair' }).message, /own name/);
  assert.ok(T.cleanSignature({ signedName: 'Riya N', agree: true }, { expectedName: 'Riya Nair' }).ok);
  assert.match(T.cleanSignature({ signedName: 'Riya Nair', agree: true }, { isMinor: true, expectedName: 'Riya' }).message, /guardian/);
  const m = T.cleanSignature({ signedName: 'Riya Nair', agree: true, guardianName: 'Latha Nair', guardianSignedName: 'Latha Nair' }, { isMinor: true, expectedName: 'Riya' });
  assert.deepEqual(m.value, { signedName: 'Riya Nair', guardianName: 'Latha Nair', guardianSignedName: 'Latha Nair' });
});

test('release terms: platforms from the list, an end day after today', () => {
  const allowed = ['instagram', 'facebook', 'website'];
  assert.deepEqual(T.cleanReleaseTerms({}, allowed, TODAY).value, { platforms: ['instagram', 'facebook', 'website'], until: '', mayTag: true, approvalNeeded: false });
  assert.match(T.cleanReleaseTerms({ platforms: ['tv'] }, allowed, TODAY).message, /at least one/);
  assert.match(T.cleanReleaseTerms({ until: '2026-12-17' }, allowed, TODAY).message, /after today/);
  assert.equal(T.cleanReleaseTerms({ until: '2027-12-31', mayTag: false, approvalNeeded: true }, allowed, TODAY).value.approvalNeeded, true);
});

test('relationship: active with a shoot in ~6 months, past after, do-not-contact stays', () => {
  assert.equal(T.relationshipStatus('prospect', ['2026-11-01'], TODAY), 'active');
  assert.equal(T.relationshipStatus('active', ['2026-01-01'], TODAY), 'past');
  assert.equal(T.relationshipStatus('do_not_contact', ['2026-12-10'], TODAY), 'do_not_contact');
  assert.equal(T.relationshipStatus('prospect', [], TODAY), 'prospect');
});

test('clashes, birthdays, rights warnings, ratings, the WhatsApp text', () => {
  const shoot = { id: 's1', shootDate: '2026-12-20', talent: [{ talentId: ID1, name: 'Riya' }] };
  const others = [
    { id: 's2', title: 'Other shoot', shootDate: '2026-12-20', status: 'planned', talent: [{ talentId: ID1 }] },
    { id: 's3', title: 'Cancelled', shootDate: '2026-12-20', status: 'cancelled', talent: [{ talentId: ID1 }] },
  ];
  assert.deepEqual(T.talentClashes(shoot, others), [{ name: 'Riya', day: '2026-12-20', shoots: ['Other shoot'] }]);
  assert.equal(T.isBirthday('12-17', TODAY), true);
  assert.equal(T.isBirthday('', TODAY), false);
  assert.deepEqual(T.rightsWarningsDue({ until: '2027-01-10' }, TODAY), ['30']);
  assert.deepEqual(T.rightsWarningsDue({ until: '2026-12-20' }, TODAY), ['7']);
  assert.deepEqual(T.rightsWarningsDue({ until: '2026-12-20', warned: ['7:2026-12-20'] }, TODAY), []);
  assert.deepEqual(T.rightsWarningsDue({ until: '2026-12-21', warned: ['7:2026-12-20'] }, TODAY), ['7'], 'a new end day warns again');
  assert.deepEqual(T.rightsWarningsDue({ until: '2027-06-10' }, TODAY), []);
  assert.equal(T.averageRating([{ punctuality: 5, onCamera: 4 }, { punctuality: 3, onCamera: 4 }]), 4);
  assert.equal(T.averageRating([]), null);
  assert.match(T.releaseMessage({ name: 'Riya', shootTitle: 'Saree story', shootDate: '2026-12-20', url: 'https://x/r/1' }), /^Hi Riya! .*"Saree story", 2026-12-20.*https:\/\/x\/r\/1$/);
});
