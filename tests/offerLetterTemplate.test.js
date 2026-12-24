// HR-editable offer letter (2026-12-23). Mongoose statics are stubbed — nothing touches MongoDB.
import test from 'node:test';
import assert from 'node:assert/strict';
import Offer from '../models/Offer.js';
import OfferLetterTemplate from '../models/OfferLetterTemplate.js';
import Candidate from '../models/Candidate.js';
import { cleanLetterSections } from '../utils/offerLetterSections.js';
import {
  createOffer, getOffers, getOfferLetterTemplate, saveOfferLetterTemplate, getOfferLetter, saveOfferLetter,
} from '../controllers/recruitmentController.js';

const q = (v, log = {}) => {
  const o = {
    select: (s) => { log.select = s; return o; }, lean: () => o, sort: () => o, limit: () => o,
    then: (r, j) => Promise.resolve(v).then(r, j),
  };
  return o;
};
const stubs = [];
const stub = (obj, name, fn) => { stubs.push([obj, name, obj[name]]); obj[name] = fn; };
test.afterEach(() => { while (stubs.length) { const [o, n, f] = stubs.pop(); o[n] = f; } });
const call = async (handler, req) => {
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  let error = null;
  await handler(req, res, (e) => { error = e; });
  return { res, error };
};
const HR = { _id: 'u1', name: 'Hana', role: 'hr', permissions: [] };
const STAFF = { _id: 'u2', name: 'Asha', role: 'artist', permissions: [] };
const delta = (t) => JSON.stringify([{ insert: `${t}\n` }]);
const text = (over = {}) => ({ id: 'a', kind: 'text', title: 'Policies', body: delta('Be kind'), spaceBefore: 20, ...over });

test('sections are cleaned: space clamped, unknown fields dropped, duplicate ids fixed', () => {
  const out = cleanLetterSections([text({ spaceBefore: 9999, evil: 1, spacing: 'x' }), text({ spaceBefore: -5, pageBreakBefore: true })]);
  assert.equal(out[0].spaceBefore, 300);
  assert.equal(out[0].spacing, 'normal');
  assert.equal('evil' in out[0], false);
  assert.equal(out[1].spaceBefore, 0);
  assert.equal(out[1].pageBreakBefore, true);
  assert.notEqual(out[0].id, out[1].id);
});

test('bad sections are refused with a clear message', () => {
  assert.throws(() => cleanLetterSections([]), /at least one section/);
  assert.throws(() => cleanLetterSections([{ kind: 'salary' }, { kind: 'salary' }]), /only one salary/);
  assert.throws(() => cleanLetterSections([text({ kind: 'html' })]), /unknown section type/);
  assert.throws(() => cleanLetterSections([text({ body: '<b>x</b>' })]), /text only/);
  assert.throws(() => cleanLetterSections([text({ body: JSON.stringify([{ insert: { image: 'http://x' } }]) })]), /text only/);
  assert.throws(() => cleanLetterSections(Array.from({ length: 41 }, () => text())), /at most 40/);
});

test('template: none saved → empty (standard layout); HR saves; staff refused', async () => {
  stub(OfferLetterTemplate, 'findOne', () => q(null));
  assert.deepEqual((await call(getOfferLetterTemplate, { user: HR })).res.body.sections, []);
  let update = null;
  stub(OfferLetterTemplate, 'findOneAndUpdate', (f, u) => { update = u; return q({ sections: u.$set.sections, updatedByName: 'Hana' }); });
  const ok = await call(saveOfferLetterTemplate, { user: HR, body: { sections: [text()] } });
  assert.equal(ok.error, null);
  assert.equal(update.$set.updatedByName, 'Hana');
  assert.equal(ok.res.body.sections[0].title, 'Policies');
  update = null;
  const no = await call(saveOfferLetterTemplate, { user: STAFF, body: { sections: [text()] } });
  assert.equal(no.res.statusCode, 403);
  assert.equal(update, null);
  assert.equal((await call(saveOfferLetterTemplate, { user: HR, body: {} })).res.statusCode, 400);
});

test('a new offer keeps its own copy of the template', async () => {
  let created = null;
  stub(Candidate, 'findById', () => q({ _id: 'c1', name: 'Jumana', jobTitle: 'Executive', stage: 'interview', save: async () => {} }));
  stub(OfferLetterTemplate, 'findOne', () => q({ sections: [text()] }));
  stub(Offer, 'create', async (d) => { created = d; return d; });
  const { error } = await call(createOffer, { user: HR, body: { candidateId: 'c1', department: 'Marketing' } });
  assert.equal(error, null);
  assert.equal(created.letterSections[0].title, 'Policies');
});

test('one letter: load, save, and refused once the offer is decided', async () => {
  const offer = { status: 'sent', department: 'Marketing', letterSections: [], save: async function () { this.saved = true; } };
  stub(Offer, 'findById', () => q(offer));
  assert.deepEqual((await call(getOfferLetter, { user: HR, params: { id: 'o1' } })).res.body, { sections: [], customized: false });
  const saved = await call(saveOfferLetter, { user: HR, params: { id: 'o1' }, body: { sections: [text({ title: 'Special terms' })] } });
  assert.equal(saved.error, null);
  assert.equal(offer.saved, true);
  assert.equal(offer.letterCustomized, true);
  assert.equal(offer.letterSections[0].title, 'Special terms');
  offer.status = 'accepted';
  assert.equal((await call(saveOfferLetter, { user: HR, params: { id: 'o1' }, body: { sections: [text()] } })).res.statusCode, 409);
});

test('the offers list leaves the letter layout out', async () => {
  const log = {};
  stub(Offer, 'find', () => q([], log));
  await call(getOffers, { user: HR, query: {} });
  assert.equal(log.select, '-letterSections');
});

test('the real Offer model stores signature rows and section flags', () => {
  const o = new Offer({
    candidateId: '656565656565656565656565',
    letterSections: cleanLetterSections([{ id: 's', kind: 'signatures', rows: [{ left: 'CEO', right: '{{name}}', boldLeft: true }] }]),
  });
  assert.equal(o.validateSync(), undefined);
  const s = o.toObject().letterSections[0];
  assert.equal(s.id, 's');
  assert.deepEqual(s.rows[0], { left: 'CEO', right: '{{name}}', boldLeft: true, boldRight: false });
});
