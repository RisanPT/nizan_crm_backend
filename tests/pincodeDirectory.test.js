// Pure unit tests: node --test tests/pincodeDirectory.test.js
// The India Post pincode directory CSV → one row per pincode (utils/pincodeDirectory.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { centreOf, groupDirectory, headerIndex, kmBetween, officeOf, parseCsvLine, pincodeRowOf } from '../utils/pincodeDirectory.js';
import { officePlaceName } from '../services/placeOfPincode.js';

const HEADER = 'CircleName,RegionName,DivisionName,OfficeName,Pincode,OfficeType,Delivery,District,StateName,Latitude,Longitude';
const idx = headerIndex(parseCsvLine(HEADER));
const row = (line) => officeOf(parseCsvLine(line), idx);

test('CSV lines: quotes, commas inside quotes, doubled quotes', () => {
  assert.deepEqual(parseCsvLine('a,"b, c","d ""e""",f'), ['a', 'b, c', 'd "e"', 'f']);
  assert.deepEqual(parseCsvLine(' x , y '), ['x', 'y']);
});

test('the header in any case; a file without the needed columns is refused', () => {
  const lower = headerIndex(parseCsvLine(HEADER.toLowerCase()));
  assert.equal(lower.get('pincode'), 4);
  assert.throws(() => headerIndex(['Name', 'Zip']), /no "pincode" column/);
});

test('an office row: names tidied, delivery read, positions outside India dropped, swapped ones put back', () => {
  const o = row('Kerala Circle,Calicut Region,Calicut Division,Feroke S.O,673631,S.O,Delivery,KOZHIKODE,KERALA,11.1786,75.8418');
  assert.deepEqual([o.pincode, o.name, o.type, o.delivery, o.district, o.state, o.lat, o.lng], ['673631', 'Feroke S.O', 'S.O', true, 'Kozhikode', 'Kerala', 11.1786, 75.8418]);
  assert.equal(row('K,R,D,X B.O,673631,B.O,Non-Delivery,KOZHIKODE,KERALA,NA,NA').lat, null);
  assert.equal(row('K,R,D,X B.O,673631,B.O,Delivery,KOZHIKODE,KERALA,51.5,-0.12').lat, null, 'London is not in India');
  const swapped = row('K,R,D,X B.O,673631,B.O,Delivery,KOZHIKODE,KERALA,75.84,11.17');
  assert.deepEqual([swapped.lat, swapped.lng], [11.17, 75.84]);
  assert.equal(row('K,R,D,X B.O,067363,B.O,Delivery,KOZHIKODE,KERALA,11,75'), null, 'not a pincode');
});

test('the centre: delivery offices first, the median, a mistyped office far away left out', () => {
  const offices = [
    { name: 'a', delivery: true, lat: 11.17, lng: 75.84 },
    { name: 'b', delivery: true, lat: 11.18, lng: 75.85 },
    { name: 'c', delivery: true, lat: 11.19, lng: 75.83 },
    { name: 'typo', delivery: true, lat: 9.5, lng: 76.9 }, // ~200 km off
    { name: 'office', delivery: false, lat: 12.9, lng: 77.6 }, // not a delivery office: not used while delivery ones are placed
  ];
  const c = centreOf(offices);
  assert.equal(c.from, 3);
  assert.ok(kmBetween(c, { lat: 11.18, lng: 75.84 }) < 2, JSON.stringify(c));
  assert.deepEqual(centreOf([{ delivery: true, lat: null, lng: null }]), { lat: null, lng: null, from: 0 });
});

test('one row per pincode: the area is the head / sub office, the district the most common, a hash that changes with the content', () => {
  const offices = [
    row('Kerala Circle,Calicut Region,Calicut Division,Chungam B.O,673631,B.O,Delivery,KOZHIKODE,KERALA,11.17,75.84'),
    row('Kerala Circle,Calicut Region,Calicut Division,Feroke S.O,673631,S.O,Non-Delivery,KOZHIKODE,KERALA,11.18,75.84'),
    row('Kerala Circle,Calicut Region,Calicut Division,Calicut H.O,673001,H.O,Delivery,KOZHIKODE,KERALA,11.25,75.78'),
    row('Karnataka Circle,B,B,Koramangala S.O,560034,S.O,Delivery,BANGALORE,KARNATAKA,12.93,77.62'),
  ];
  const rows = groupDirectory(offices);
  assert.deepEqual(rows.map((r) => r.code), ['560034', '673001', '673631']);
  const fer = rows.find((r) => r.code === '673631');
  assert.deepEqual([fer.area, fer.district, fer.districtKey, fer.state, fer.offices.length], ['Feroke S.O', 'Kozhikode', 'kozhikode', 'Kerala', 2]);
  assert.equal(officePlaceName(fer.area), 'Feroke');
  assert.equal(officePlaceName('Calicut G.P.O.'), 'Calicut');
  // one state only
  assert.deepEqual(groupDirectory(offices, { state: 'kerala' }).map((r) => r.code), ['673001', '673631']);
  // same content → same hash (an unchanged pincode is not rewritten); a moved office → a new one
  const again = pincodeRowOf('673631', offices.slice(0, 2).reverse());
  assert.equal(again.hash, fer.hash);
  const moved = pincodeRowOf('673631', [offices[0], { ...offices[1], lat: 11.2 }]);
  assert.notEqual(moved.hash, fer.hash);
});

test('the main office: India Post\'s "PO" type counts as a sub office — 673631 is Feroke, not its first branch office', async () => {
  const { pincodeRowOf } = await import('../utils/pincodeDirectory.js');
  const offices = [
    { name: 'Perumukham BO', type: 'BO', delivery: true, district: 'KOZHIKODE', lat: 11.17, lng: 75.85 },
    { name: 'Karuvanthuruthy BO', type: 'BO', delivery: true, district: 'KOZHIKODE', lat: 11.18, lng: 75.83 },
    { name: 'Feroke SO', type: 'PO', delivery: true, district: 'KOZHIKODE', lat: 11.18, lng: 75.84 },
    { name: 'Feroke Pettah SO', type: 'PO', delivery: false, district: 'KOZHIKODE', lat: 11.18, lng: 75.84 },
  ];
  assert.equal(pincodeRowOf('673631', offices).area, 'Feroke SO');
  assert.equal(officePlaceName(pincodeRowOf('673631', offices).area), 'Feroke');
  // a head office wins; with no post office, a delivering branch, else the first
  assert.equal(pincodeRowOf('673001', [...offices, { name: 'Kozhikode HO', type: 'HO', delivery: true, district: 'KOZHIKODE' }]).area, 'Kozhikode HO');
  assert.equal(pincodeRowOf('673999', [{ name: 'A BO', type: 'BO', delivery: false }, { name: 'B BO', type: 'BO', delivery: true }]).area, 'B BO');
});
