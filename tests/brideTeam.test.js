import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brideTeamOf, cleanBrideRecord, cleanInstagram, isOutsource, teamChoices, teamLine, trialOfBride } from '../utils/brideTeam.js';
import { typesOf } from '../services/calendarExport.js';
import { calendarViewerOf, rangeOf } from '../services/calendarMarks.js';

const A = 'a'.repeat(24);
const B = 'b'.repeat(24);
const C = 'c'.repeat(24);
const D = 'd'.repeat(24);
const names = (list) => list.map((p) => p.name);

const booking = {
  assignedStaff: [
    { employeeId: A, artistName: 'Asha', roleType: 'lead', role: 'Lead Artist' },
    { employeeId: B, artistName: 'Bina', roleType: 'assistant', role: 'Hair' },
    { employeeId: D, artistName: 'Driver Dev', roleType: 'driver' },
  ],
  bookingItems: [{ assignedStaff: [{ employeeId: C, artistName: 'Chitra', roleType: 'assistant', role: 'Assistant', type: 'outsource' }] }],
};
const employees = new Map([
  [A, { name: 'Asha K', skills: ['makeup'], type: 'in-house' }],
  [B, { name: 'Bina', skills: [], type: 'in-house' }],
  [C, { name: 'Chitra', skills: ['draping'], isAssociate: true }],
]);

test('the team: parts guessed from the typed role, the skills, the lead; drivers left out; outsource marked', () => {
  const t = brideTeamOf(booking, { employees });
  assert.deepEqual(names(t.makeup), ['Asha K']); // the lead → makeup, her employee name
  assert.deepEqual(names(t.hair), ['Bina']); // typed "Hair" on the work
  assert.deepEqual(names(t.draping), ['Chitra']); // her skills
  assert.equal(t.draping[0].outsource, true);
  assert.equal(t.makeup[0].outsource, false);
  assert.deepEqual(t.others, []);
  assert.ok(![...t.makeup, ...t.hair, ...t.draping].some((p) => p.id === D)); // the driver is nobody's part
  assert.deepEqual(t.set, []);
});

test("the CRM's choice for a part wins, only for people on the booking; [] = nobody", () => {
  const b = { ...booking, brideRecord: { parts: { hair: [C, 'f'.repeat(24)], draping: [] } } };
  const t = brideTeamOf(b, { employees });
  assert.deepEqual(names(t.hair), ['Chitra']); // the unknown id is dropped
  assert.deepEqual(t.draping, []); // the CRM said nobody
  assert.deepEqual(names(t.makeup), ['Asha K']);
  assert.deepEqual(names(t.others), ['Bina']); // her guess (hair) is the CRM's now → part not known
  assert.deepEqual(t.set.sort(), ['draping', 'hair']);
});

test("the trial artist: the trial's people, drivers left out; the latest trial not cancelled", () => {
  const trials = [
    { trialDate: '2026-12-01', status: 'completed', assignedStaff: [{ employeeId: B, artistName: 'Bina' }] },
    { trialDate: '2026-12-05', status: 'cancelled', assignedStaff: [{ employeeId: C, artistName: 'Chitra' }] },
    { trialDate: '2026-11-20', status: 'completed', assignedStaff: [{ employeeId: A, artistName: 'Asha' }] },
  ];
  const trial = trialOfBride(trials);
  assert.equal(trial.trialDate, '2026-12-01');
  const t = brideTeamOf(booking, { employees, trial: { assignedStaff: [...trial.assignedStaff, { artistName: 'Dev', roleType: 'driver' }, { artistName: 'Free Lancer', type: 'outsource' }] } });
  assert.deepEqual(names(t.trial), ['Bina', 'Free Lancer']);
  assert.equal(t.trial[1].outsource, true);
  assert.equal(trialOfBride([{ trialDate: '2026-12-05', status: 'cancelled' }]).status, 'cancelled'); // only cancelled ones: the latest
  assert.equal(trialOfBride([]), null);
});

test('the one line and the choices', () => {
  const t = brideTeamOf(booking, { employees, trial: { assignedStaff: [{ employeeId: B, artistName: 'Bina' }] } });
  assert.equal(teamLine(t), 'Trial Bina · Makeup Asha K · Hair Bina · Draping Chitra (outsource)');
  assert.equal(teamLine(brideTeamOf({}, {})), '');
  assert.equal(teamLine(null), '');
  assert.deepEqual(teamChoices(booking, employees).map((p) => p.id), [A, B, C]);
  assert.equal(isOutsource({ type: 'outsource' }), true);
  assert.equal(isOutsource({}, { type: 'outsource' }), true);
  assert.equal(isOutsource({ type: 'contract' }, {}), false);
});

test('what the CRM types is checked', () => {
  assert.deepEqual(cleanInstagram('@asha.bride'), { ok: true, value: 'asha.bride' });
  assert.deepEqual(cleanInstagram('https://www.instagram.com/asha_b/?hl=en'), { ok: true, value: 'asha_b' });
  assert.equal(cleanInstagram('asha bride').ok, false);
  assert.deepEqual(cleanInstagram(''), { ok: true, value: '' });
  const ok = cleanBrideRecord({ instagramId: '@x.y', outfitLink: ' https://drive.google.com/a ', ornamentsLink: '', parts: { hair: [B, B], draping: null } }, { teamIds: [A, B] });
  assert.deepEqual(ok, { ok: true, value: { instagramId: 'x.y', outfitLink: 'https://drive.google.com/a', ornamentsLink: '', parts: { hair: [B], draping: null } } });
  assert.equal(cleanBrideRecord({ outfitLink: 'drive.google.com/a' }).ok, false);
  assert.match(cleanBrideRecord({ parts: { hair: [C] } }, { teamIds: [A] }).message, /allocate them first/);
  assert.equal(cleanBrideRecord({ parts: { nails: [] } }, { teamIds: [A] }).ok, false);
  assert.equal(cleanBrideRecord({ parts: [] }).ok, false);
  assert.deepEqual(cleanBrideRecord({}), { ok: true, value: {} });
});

test('the calendar: types, dates and who sees what', () => {
  assert.deepEqual(typesOf('all'), ['works', 'trials', 'shoots', 'leave']);
  assert.deepEqual(typesOf('leave,works'), ['works', 'leave']);
  assert.deepEqual(typesOf('nonsense'), ['works', 'trials', 'shoots', 'leave']);
  assert.deepEqual(typesOf(''), ['works', 'trials', 'shoots', 'leave']);
  assert.deepEqual(rangeOf({ from: '2026-12-01', to: '2026-12-31' }), { from: '2026-12-01', to: '2026-12-31' });
  assert.ok(rangeOf({ from: '2026-12-31', to: '2026-12-01' }).error);
  assert.ok(rangeOf({ from: '2026-10-01', to: '2026-12-31' }).error); // more than two months
  assert.ok(rangeOf({ from: 'x', to: '2026-12-01' }).error);
  assert.deepEqual(calendarViewerOf({ role: 'artist', employeeId: A }), { own: true, employeeId: A, seesWhy: false });
  assert.deepEqual(calendarViewerOf({ role: 'hr' }), { own: false, employeeId: '', seesWhy: true });
  assert.equal(calendarViewerOf({ role: 'crm' }).seesWhy, false);
});
