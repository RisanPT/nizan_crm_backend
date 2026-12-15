// Category-specific employee asset fields (2026-12-14). Models are stubbed —
// nothing touches a database.
import test from 'node:test';
import assert from 'node:assert/strict';
import EmployeeAsset, { EMPLOYEE_ASSET_CATEGORIES } from '../models/EmployeeAsset.js';
import Employee from '../models/Employee.js';
import {
  buildAssetName,
  cleanAccessories,
  cleanAssetDetails,
  missingAccessories,
} from '../utils/employeeAssetFields.js';
import {
  issueEmployeeAsset,
  returnEmployeeAsset,
  updateEmployeeAsset,
} from '../controllers/employeeAssetController.js';

const stubs = [];
const stub = (obj, name, fn) => { stubs.push([obj, name, obj[name]]); obj[name] = fn; };
const restore = () => { while (stubs.length) { const [o, n, f] = stubs.pop(); o[n] = f; } };
const q = (v) => {
  const o = { select: () => o, lean: () => o, sort: () => o, then: (r, j) => Promise.resolve(v).then(r, j) };
  return o;
};
const mockRes = () => {
  const r = { statusCode: 200, body: undefined };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};
const call = (fn, req, res) => new Promise((resolve) => {
  const done = (err) => resolve(err || null);
  Promise.resolve(fn(req, res, done)).then(() => resolve(null), done);
});
const HR = { _id: 'u1', name: 'Hana', role: 'hr', permissions: [] };
const EMP = '64b000000000000000000001';
const OTHER = '64b000000000000000000002';
const PHONE = '64b0000000000000000000a1';

test('desktop and tablet are categories now; old ones kept', () => {
  for (const c of ['laptop', 'desktop', 'phone', 'tablet', 'kit', 'uniform', 'id_card', 'sim', 'other']) {
    assert.ok(EMPLOYEE_ASSET_CATEGORIES.includes(c), c);
  }
});

test('details: only sent keys come back, cleaned', () => {
  assert.deepEqual(cleanAssetDetails({}), {});
  const d = cleanAssetDetails({
    brand: ' HP ', imei1: '8628 8805 2552 911', simNumber: '92495 38600',
    accessories: ['Charger', 'Mouse', 'charger', ' '], quantity: '3',
  });
  assert.deepEqual(d, {
    brand: 'HP', imei1: '862888052552911', simNumber: '9249538600',
    accessories: ['Charger', 'Mouse'], quantity: 3,
  });
  assert.deepEqual(cleanAssetDetails({ imei1: '', simNumber: '' }), { imei1: '', simNumber: '' });
  assert.equal(cleanAssetDetails({ quantity: 0 }).quantity, 1);
});

test('bad IMEI / SIM number → 400 with a clear message', () => {
  assert.throws(() => cleanAssetDetails({ imei1: '12345' }), /IMEI 1 should be 15 digits/);
  assert.throws(() => cleanAssetDetails({ imei2: 'abc123456789012' }), /IMEI 2/);
  assert.throws(() => cleanAssetDetails({ simNumber: '12345' }), /10 digits/);
  assert.equal(cleanAssetDetails({ simNumber: '+91 92495 38600' }).simNumber, '+919249538600');
});

test('accessories accept a comma list too', () => {
  assert.deepEqual(cleanAccessories('Charger, Mouse ,Bag'), ['Charger', 'Mouse', 'Bag']);
  assert.deepEqual(cleanAccessories(null), []);
});

test('item name built from the details', () => {
  assert.equal(buildAssetName('laptop', { brand: 'HP', model: '' }), 'HP laptop');
  assert.equal(buildAssetName('desktop', { brand: 'Dell', model: 'Optiplex' }), 'Dell Optiplex desktop');
  assert.equal(buildAssetName('phone', { brand: 'Vivo', model: 'V25 Pro' }), 'Vivo V25 Pro');
  assert.equal(buildAssetName('sim', { simOperator: 'Jio', simNumber: '9249538604' }), 'SIM · Jio · 9249538604');
  assert.equal(buildAssetName('other', {}), '');
});

test('missing accessories = issued minus ticked; not sent → none missing', () => {
  assert.deepEqual(missingAccessories(['Charger', 'Mouse'], ['charger']), ['Mouse']);
  assert.deepEqual(missingAccessories(['Charger', 'Mouse'], []), ['Charger', 'Mouse']);
  assert.deepEqual(missingAccessories(['Charger'], undefined), []);
});

test('issue a phone: details saved, item name auto-filled when empty', async () => {
  let created;
  stub(Employee, 'findById', () => q({ _id: EMP, name: 'Saranya', department: 'CRM' }));
  stub(EmployeeAsset, 'create', async (doc) => { created = doc; return doc; });
  const res = mockRes();
  const err = await call(issueEmployeeAsset, {
    user: HR,
    body: { employeeId: EMP, category: 'phone', item: '', brand: 'Oppo', model: 'Reno 6',
      imei1: '862888052552911', accessories: ['Charger', 'Cover'] },
  }, res);
  restore();
  assert.equal(err, null);
  assert.equal(res.statusCode, 201);
  assert.equal(created.item, 'Oppo Reno 6');
  assert.equal(created.imei1, '862888052552911');
  assert.deepEqual(created.accessories, ['Charger', 'Cover']);
  assert.equal(created.linkedAssetId, null);
});

test('issue a SIM linked to the same employee\'s phone; another employee\'s phone is ignored', async () => {
  const docs = [];
  stub(Employee, 'findById', () => q({ _id: EMP, name: 'Saranya', department: 'CRM' }));
  stub(EmployeeAsset, 'create', async (doc) => { docs.push(doc); return doc; });
  stub(EmployeeAsset, 'findById', (id) => q(id === PHONE
    ? { _id: PHONE, employeeId: EMP, category: 'phone' }
    : { _id: id, employeeId: OTHER, category: 'phone' }));
  const body = { employeeId: EMP, category: 'sim', simOperator: 'VI', simNumber: '9072424282' };
  await call(issueEmployeeAsset, { user: HR, body: { ...body, linkedAssetId: PHONE } }, mockRes());
  await call(issueEmployeeAsset, { user: HR, body: { ...body, linkedAssetId: '64b0000000000000000000ff' } }, mockRes());
  restore();
  assert.equal(docs[0].item, 'SIM · VI · 9072424282');
  assert.equal(String(docs[0].linkedAssetId), PHONE);
  assert.equal(docs[1].linkedAssetId, null);
});

test('issue with a bad IMEI → 400, nothing created', async () => {
  let created = false;
  stub(Employee, 'findById', () => q({ _id: EMP, name: 'A' }));
  stub(EmployeeAsset, 'create', async () => { created = true; });
  const res = mockRes();
  const err = await call(issueEmployeeAsset, {
    user: HR, body: { employeeId: EMP, category: 'phone', item: 'Phone', imei1: '123' },
  }, res);
  restore();
  assert.match(String(err?.message), /IMEI 1/);
  assert.equal(res.statusCode, 400);
  assert.equal(created, false);
});

test('edit: changing a SIM to another category clears its phone link', async () => {
  const row = {
    _id: 'a1', employeeId: EMP, category: 'sim', item: 'SIM', linkedAssetId: PHONE, accessories: [],
    save: async function () { this.saved = true; },
  };
  stub(EmployeeAsset, 'findById', () => q(row));
  const res = mockRes();
  const err = await call(updateEmployeeAsset, {
    user: HR, params: { id: '64b0000000000000000000a9' }, body: { category: 'phone', brand: 'Vivo' },
  }, res);
  restore();
  assert.equal(err, null);
  assert.equal(row.category, 'phone');
  assert.equal(row.brand, 'Vivo');
  assert.equal(row.linkedAssetId, null);
  assert.equal(row.saved, true);
});

test('return: unticked accessories recorded as missing', async () => {
  const row = {
    _id: 'a1', employeeId: EMP, status: 'issued', accessories: ['Charger', 'Mouse'],
    save: async function () { this.saved = true; },
  };
  stub(EmployeeAsset, 'findById', () => q(row));
  await call(returnEmployeeAsset, {
    user: HR, params: { id: '64b0000000000000000000a9' }, body: { returnedAccessories: ['Charger'] },
  }, mockRes());
  restore();
  assert.equal(row.status, 'returned');
  assert.deepEqual(row.missingAccessories, ['Mouse']);
});
