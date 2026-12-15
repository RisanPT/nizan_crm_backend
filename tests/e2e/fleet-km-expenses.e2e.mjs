// End-to-end check of the Km Report's expense totals (GET /api/fleet/manager/km-report → totals.expenses, vehicles[].expenses,
// drivers[].expenses), against a THROWAWAY local MongoDB (needs a mongod on 127.0.0.1:27099; refuses to run against anything
// else, and drops its database first):
//
//   mkdir -p /tmp/fleet-e2e && mongod --port 27099 --bind_ip 127.0.0.1 --dbpath /tmp/fleet-e2e --fork --logpath /tmp/fleet-e2e/log
//   node tests/e2e/fleet-km-expenses.e2e.mjs
//
// Not part of `node --test tests/*.test.js` (those are pure; this one needs a database).
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

process.env.JWT_SECRET = 'e2e-secret';
await mongoose.connect('mongodb://127.0.0.1:27099/fleet_km_expenses_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();

const imp = (p) => import(new URL(`../../${p}`, import.meta.url)).then((m) => m.default ?? m);
const User = await imp('models/User.js');
const Employee = await imp('models/Employee.js');
const Vehicle = await imp('models/Vehicle.js');
const Booking = await imp('models/Booking.js');
const FuelExpense = await imp('models/FuelExpense.js');
const fleetRoutes = await imp('routes/fleetRoutes.js');
const { sanitizeErrorResponses, errorHandler } = await import(new URL('../../middleware/errorMiddleware.js', import.meta.url));

const app = express();
app.use(sanitizeErrorResponses);
app.use(express.json());
app.use('/api/fleet', fleetRoutes);
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/api/fleet`;

const api = async (path, token) => {
  const res = await fetch(`${base}${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { status: res.status, body: await res.json().catch(() => ({})) };
};

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try {
    await fn();
    pass += 1;
    console.log(`  ✔ ${name}`);
  } catch (e) {
    failures.push(name);
    console.log(`  ✖ ${name}\n      ${String(e.message).split('\n').slice(0, 7).join('\n      ')}`);
  }
};

const U = {};
const mkUser = async (key, role) => {
  const user = await User.create({ name: `User ${key}`, email: `${key}@e2e.test`, password: 'secret123', role });
  U[key] = { user, token: jwt.sign({ id: String(user._id) }, process.env.JWT_SECRET) };
};
await mkUser('fleet', 'fleet_manager');
await mkUser('artist', 'artist');

const ravi = await Employee.create({ name: 'Ravi' });
const outsider = await Employee.create({ name: 'Outsource Shaji' });
const innova = await Vehicle.create({ name: 'Innova', registrationNumber: 'KL 57 Y 6100' });
const tempo = await Vehicle.create({ name: 'Tempo', registrationNumber: 'KL 01 ZZ 0001' }); // a service bill, no trip

const ist = (day, hhmm) => new Date(`${day}T${hhmm}:00+05:30`);
let seq = 0;
const trip = (vehicle, day, startKm, endKm) =>
  Booking.collection.insertOne({
    bookingNumber: `BK-${++seq}`, customerName: `Client ${seq}`, driverId: ravi._id, vehicleId: vehicle._id,
    tripStatus: 'completed', startKm, endKm, tripStartedAt: ist(day, '09:00'), tripCompletedAt: ist(day, '11:00'),
    createdAt: new Date(), updatedAt: new Date(),
  });
await trip(innova, '2026-10-22', 1000, 1100); // 100 km
await trip(innova, '2026-10-23', 2000, 2100); // 100 km

const bill = (o) => FuelExpense.create({ date: ist(o.day ?? '2026-10-22', '12:00'), totalAmount: o.amount, category: o.category ?? 'fuel', status: o.status ?? 'approved', vehicleId: o.vehicle?._id ?? null, driverId: o.driver?._id ?? null });
await bill({ amount: 3000, vehicle: innova, driver: ravi });
await bill({ amount: 400, category: 'toll', vehicle: innova, driver: ravi, day: '2026-10-23' });
await bill({ amount: 1500, status: 'pending', vehicle: innova, driver: ravi }); // waiting → apart
await bill({ amount: 9999, status: 'rejected', vehicle: innova, driver: ravi }); // never
await bill({ amount: 5000, category: 'service', vehicle: tempo }); // a vehicle with no trip
await bill({ amount: 1200, category: 'outsource_salary', driver: outsider }); // a driver with no trip, no vehicle
await bill({ amount: 777, day: '2026-11-05', vehicle: innova }); // outside the range

const Q = '/manager/km-report?from=2026-10-20&to=2026-10-31';

await check('only the fleet roles open it', async () => {
  assert.equal((await api(Q, U.artist.token)).status, 403);
  assert.equal((await api(Q, U.fleet.token)).status, 200);
});

await check('the total counts approved bills in the dates; waiting ones apart; rejected and out-of-range ones never', async () => {
  const { body } = await api(Q, U.fleet.token);
  const e = body.totals.expenses;
  assert.equal(e.total, 3000 + 400 + 5000 + 1200);
  assert.equal(e.count, 4);
  assert.deepEqual(e.pending, { amount: 1500, count: 1 });
  assert.equal(body.totals.km, 200);
  assert.equal(e.perKm, 48); // 9600 / 200
  assert.deepEqual(e.byCategory.map((c) => [c.category, c.amount]), [['service', 5000], ['fuel', 3000], ['outsource_salary', 1200], ['toll', 400]]);
});

await check('per vehicle: fuel ₹/km from approved fuel only; a vehicle with only a bill is listed with 0 km', async () => {
  const { body } = await api(Q, U.fleet.token);
  const inn = body.vehicles.find((v) => v.registrationNumber === 'KL 57 Y 6100');
  assert.equal(inn.fuelSpend, 3000, 'the pending ₹1,500 and the rejected ₹9,999 are not fuel spend');
  assert.equal(inn.expenses, 3400);
  assert.equal(inn.costPerKm, 15);
  const tmp = body.vehicles.find((v) => v.registrationNumber === 'KL 01 ZZ 0001');
  assert.deepEqual([tmp.km, tmp.trips, tmp.expenses, tmp.costPerKm], [0, 0, 5000, null]);
  assert.equal(body.vehicles[0].registrationNumber, 'KL 57 Y 6100', 'most km first');
});

await check('per driver: their approved bills; an outsourced driver with pay but no trip is listed', async () => {
  const { body } = await api(Q, U.fleet.token);
  assert.equal(body.drivers.find((d) => d.name === 'Ravi').expenses, 3400);
  const o = body.drivers.find((d) => d.name === 'Outsource Shaji');
  assert.deepEqual([o.km, o.trips, o.expenses], [0, 0, 1200]);
});

await check('a range with nothing spent: zero, no ₹/km', async () => {
  const { body } = await api('/manager/km-report?from=2026-09-01&to=2026-09-30', U.fleet.token);
  assert.equal(body.totals.expenses.total, 0);
  assert.equal(body.totals.expenses.perKm, null);
  assert.deepEqual(body.totals.expenses.byCategory, []);
});

console.log(`\n${pass} passed, ${failures.length} failed`);
await mongoose.connection.dropDatabase();
await mongoose.disconnect();
server.close();
process.exit(failures.length ? 1 : 0);
