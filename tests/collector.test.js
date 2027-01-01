import test from 'node:test';
import assert from 'node:assert/strict';
import { associateKey, collectorKey, collectorName, parseCollector } from '../utils/collector.js';
import { parseFinanceQuery } from '../utils/financeListQuery.js';
import { checkRows, rowHasArtist } from '../utils/collectionCheck.js';
import { buildFinanceRows } from '../utils/financeReportRows.js';

const E = 'a'.repeat(24);
const X = 'b'.repeat(24);

test('one id stands for who collected: an artist by their id, an associate as assoc_<id>', () => {
  assert.equal(associateKey(X), `assoc_${X}`);
  assert.equal(associateKey(null), '');
  assert.equal(collectorKey({ employeeId: { _id: E, name: 'Nihala' } }), E);
  assert.equal(collectorKey({ employeeId: null, associateId: { _id: X, name: 'Safa' } }), `assoc_${X}`);
  assert.equal(collectorKey({}), '');
  assert.equal(collectorName({ associateId: X, associateName: 'Safa (kept)' }), 'Safa (kept)', 'not read with the collection, or removed since');
  assert.equal(collectorName({ employeeId: { _id: E, name: ' Nihala ' } }), 'Nihala');
});

test('the filter: an artist, one associate, every associate, nobody, or refused', () => {
  assert.deepEqual([parseCollector(E), parseCollector(`assoc_${X}`), parseCollector('assoc'), parseCollector('')], [{ employeeId: E }, { associateId: X }, { anyAssociate: true }, {}]);
  for (const bad of ['assoc_12', 'nobody', '{"$ne":1}']) assert.equal(parseCollector(bad), null, bad);
  const q = (employeeId, kind) => { const p = parseFinanceQuery({ employeeId }, kind); return [p.employeeId, p.associateId, p.anyAssociate]; };
  assert.deepEqual(q(E, 'collection'), [E, '', false]);
  assert.deepEqual(q(`assoc_${X}`, 'collection'), ['', X, false]);
  assert.deepEqual(q('assoc', 'collection'), ['', '', true]);
  assert.throws(() => q('assoc_9', 'collection'), /Invalid artist/);
  assert.throws(() => q(`assoc_${X}`, 'expense'), /Invalid artist/, 'an artist expense is never an associate’s');
});

test('the month check and the finance report name the associate', () => {
  const booking = { _id: 'b1', status: 'confirmed', customerName: 'Anjali', selectedDates: ['2026-12-10'], serviceStart: '2026-12-10T04:00:00Z', totalPrice: 20000, advanceAmount: 0, bookingItems: [] };
  const c = { _id: 'c1', bookingId: 'b1', employeeId: null, associateId: { _id: X, name: 'Safa' }, amount: 20000, feeKept: 3000, status: 'pending', paymentMode: 'cash', date: '2026-12-10T10:00:00Z' };
  const [row] = checkRows({ bookings: [booking], collections: [c], from: '2026-12-01', to: '2026-12-31', today: '2026-12-15' });
  assert.deepEqual([row.pending, row.state], [20000, 'waiting'], 'the full amount counts, not what is left after the fee');
  assert.deepEqual([row.collections[0].by, row.collections[0].employeeId, row.collections[0].associate, row.collections[0].feeKept], ['Safa', `assoc_${X}`, true, 3000]);
  assert.equal(rowHasArtist(row, `assoc_${X}`), true);
  const { collections } = buildFinanceRows({ collections: [c, { ...c, _id: 'c2', associateId: null, employeeId: { name: 'Nihala' } }] });
  assert.deepEqual(collections.map((r) => r.artist).sort(), ['Nihala', 'Safa (Associate)']);
});
