// The calendar shows only ARTISTS' leave (user 2026-12-14: "only show the artist leave, no need in the admin staffs") — services/calendarMarks.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isArtistEmployee } from '../services/calendarMarks.js';

test('artists and assistants are artists', () => {
  assert.equal(isArtistEmployee({ artistRole: 'artist', category: 'operations' }), true);
  assert.equal(isArtistEmployee({ artistRole: 'assistant', category: 'creative' }), true);
  assert.equal(isArtistEmployee({ artistRole: 'artist' }), true, 'no category set');
  assert.equal(isArtistEmployee({ artistRole: 'artist', isAssociate: true, category: 'operations' }), true);
});

test('office staff, drivers and others are not', () => {
  for (const role of ['staff', 'driver', 'other', '', undefined]) assert.equal(isArtistEmployee({ artistRole: role, category: 'operations' }), false, String(role));
  assert.equal(isArtistEmployee(null), false);
});

test('office staff whose artistRole was left at its default (artist) are not artists', () => {
  for (const category of ['admin', 'administrative', 'it', 'marketing', 'sales', 'finance', 'accounts', 'crm', 'hr', 'Administrative']) {
    assert.equal(isArtistEmployee({ artistRole: 'artist', category }), false, category);
  }
});

test('a login with an office role means office staff, even when the record says artist / operations (the boot sync files them so)', () => {
  const rec = { artistRole: 'artist', category: 'operations' };
  for (const role of ['hr', 'accounts', 'crm', 'crm_manager', 'admin', 'manager', 'marketing', 'inventory_manager', 'fleet_manager']) {
    assert.equal(isArtistEmployee(rec, { role }), false, role);
  }
  for (const role of ['artist', 'Artist', 'assistant', 'artist_head', 'regional_artist_head']) assert.equal(isArtistEmployee(rec, { role }), true, role);
  assert.equal(isArtistEmployee(rec, { role: 'manager', artistHead: true }), true, "a login flagged as the artists' head");
  assert.equal(isArtistEmployee(rec, null), true, 'no login (an associate / outsource artist)');
  assert.equal(isArtistEmployee({ artistRole: 'staff' }, { role: 'artist' }), false, 'the record still has to say artist');
});
