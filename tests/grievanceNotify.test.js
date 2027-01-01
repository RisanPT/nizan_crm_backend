// A new concern tells HR (2027-01-01). Stubbed models, no database.
//   node --test tests/grievanceNotify.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import Department from '../models/Department.js';
import Employee from '../models/Employee.js';
import Grievance from '../models/Grievance.js';
import Notification from '../models/Notification.js';
import User from '../models/User.js';
import { raiseGrievance } from '../controllers/grievanceController.js';

const q = (data) => {
  const c = { select: () => c, lean: async () => data, then: (a, b) => Promise.resolve(data).then(a, b) };
  return c;
};
const LOGINS = [
  { _id: 'admin1', role: 'admin' },
  { _id: 'hr1', role: 'hr' },
  { _id: 'hr2', role: 'hr' },
  { _id: 'hrHead', role: 'employee', employeeId: 'empHead' },
  { _id: 'manager1', role: 'manager' },
  { _id: 'sales1', role: 'sales', employeeId: 'emp1' },
];
let sent = [];
Employee.findById = () => q({ name: 'Test Person', department: 'Sales' });
Grievance.create = async (d) => ({ _id: 'g1', ...d });
Department.find = () => q([{ _id: 'dHr', head: 'empHead' }]);
User.find = (f) =>
  q(LOGINS.filter((u) => (f.role ? f.role.$in.includes(u.role) : f.$or.some((o) => o.employeeId?.$in.includes(u.employeeId)))));
Notification.insertMany = async (docs) => { sent.push(...docs); };

const raise = async (body, user = { _id: 'sales1', employeeId: 'emp1' }) => {
  sent = [];
  let status = 0;
  let error = null;
  const res = { status(s) { status = s; return res; }, json() { return res; } };
  await raiseGrievance({ body, user }, res, (e) => { error = e; });
  return { status, error };
};
const to = () => sent.map((n) => n.recipient).sort();

test('a concern reaches HR, the HR head and the admin once each, and nobody else', async () => {
  const r = await raise({ subject: 'Secret subject', category: 'harassment', description: 'Secret details' });
  assert.equal(r.status, 201);
  assert.deepEqual(to(), ['admin1', 'hr1', 'hr2', 'hrHead']);
  assert.equal(sent[0].type, 'grievance_raised');
  assert.equal(sent[0].link, '/hr/grievance?tab=queue');
  assert.match(sent[0].body, /Test Person/);
  assert.doesNotMatch(JSON.stringify(sent), /secret|harassment/i);
});

test('a confidential concern: no name, and only those who can open it', async () => {
  await raise({ subject: 'Secret subject', confidential: true });
  assert.deepEqual(to(), ['admin1', 'hr1', 'hr2']);
  assert.doesNotMatch(JSON.stringify(sent), /Test Person|secret/i);
});

test('an HR person raising one is not told about their own', async () => {
  await raise({ subject: 'x' }, { _id: 'hr1', employeeId: 'empHr' });
  assert.deepEqual(to(), ['admin1', 'hr2', 'hrHead']);
});

test('the concern is still saved when the notification fails; nothing is sent for a refused one', async () => {
  const insert = Notification.insertMany;
  const find = User.find;
  User.find = () => { throw new Error('down'); };
  const log = console.error;
  console.error = () => {};
  const r = await raise({ subject: 'x' });
  User.find = find;
  console.error = log;
  Notification.insertMany = insert;
  assert.equal(r.status, 201);
  assert.equal(r.error, null);
  await raise({ subject: '  ' });
  assert.equal(sent.length, 0);
});
