// Who did which part of a finished work (utils/workParts.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { teamOfBooking } from '../utils/workReview.js';
import { cleanCredits, cleanSkills, creditIds, creditsFromTeam, effectiveCredits, guessParts, partsInText, partsOf } from '../utils/workParts.js';

const A = 'a'.repeat(24);
const B = 'b'.repeat(24);
const C = 'c'.repeat(24);
const D = 'd'.repeat(24);

test('parts named in free text: hair, saree / draping, makeup / MUA — each once, in order', () => {
  assert.deepEqual(partsInText('Hair'), ['hair']);
  assert.deepEqual(partsInText('Saree draping'), ['draping']);
  assert.deepEqual(partsInText('Hair / Draping'), ['hair', 'draping']);
  assert.deepEqual(partsInText('Hair And Saree'), ['hair', 'draping']);
  assert.deepEqual(partsInText('MUA Artist'), ['makeup']);
  assert.deepEqual(partsInText('make-up, hairstyle'), ['makeup', 'hair']);
  assert.deepEqual(partsInText('Assistant'), []);
  assert.deepEqual(partsInText(''), []);
});

test('skills from a request: known parts only, each once, in order', () => {
  assert.deepEqual(cleanSkills(['Draping', 'hair', 'hair']), { ok: true, value: ['hair', 'draping'] });
  assert.deepEqual(cleanSkills(undefined), { ok: true, value: [] });
  assert.equal(cleanSkills(['nails']).ok, false);
  assert.equal(cleanSkills('hair').ok, false);
});

test('the part a person did: typed role on the work, then her skills, then her specialisation, then the lead does makeup', () => {
  const lead = { roleType: 'lead', hints: ['Lead Artist', 'MUA Artist'] };
  assert.deepEqual(guessParts(lead), ['makeup']);
  // what Operations typed on this work wins
  assert.deepEqual(guessParts({ roleType: 'assistant', hints: ['Hair'] }, ['draping']), ['hair']);
  assert.deepEqual(guessParts({ roleType: 'assistant', hints: ['Hair / Draping'] }), ['hair', 'draping'], 'two parts on one work');
  // a generic role says nothing: her skills
  assert.deepEqual(guessParts({ roleType: 'assistant', hints: ['Assistant'] }, ['draping']), ['draping']);
  // several skills: an assistant's first that is not makeup; a lead's makeup
  assert.deepEqual(guessParts({ roleType: 'assistant', hints: ['Assistant'] }, ['makeup', 'hair', 'draping']), ['hair']);
  assert.deepEqual(guessParts({ roleType: 'lead', hints: ['Lead Artist'] }, ['makeup', 'hair']), ['makeup']);
  // no skills: her specialisation / works
  assert.deepEqual(guessParts({ roleType: 'assistant', hints: ['Assistant', 'Hair And Saree'] }), ['hair']);
  assert.deepEqual(guessParts({ roleType: 'assistant', hints: ['', '', 'Saree draping'] }), ['draping']);
  // nothing says
  assert.deepEqual(guessParts({ roleType: 'assistant', hints: ['Assistant', '', ''] }), []);
  assert.deepEqual(guessParts(null), []);
});

test('a booking\'s team keeps each person\'s role type and hints (a package\'s typed role beats a generic one)', () => {
  const booking = {
    assignedStaff: [
      { employeeId: A, artistName: 'Nihala', roleType: 'lead', role: 'Lead Artist', specialization: 'MUA' },
      { employeeId: B, artistName: 'Sana', roleType: 'assistant', role: 'Assistant', specialization: '' },
    ],
    bookingItems: [{ assignedStaff: [{ employeeId: B, artistName: 'Sana', roleType: 'assistant', role: 'Draping' }] }],
  };
  const team = teamOfBooking(booking);
  assert.deepEqual(team.map((m) => [m.name, m.roleType, m.hints[0]]), [['Nihala', 'lead', 'Lead Artist'], ['Sana', 'assistant', 'Draping']]);
  assert.deepEqual(creditsFromTeam(team), [{ employeeId: A, part: 'makeup' }, { employeeId: B, part: 'draping' }]);
});

test('credits from a team: one per guessed part, "" when nothing says, nobody without an id', () => {
  const team = [
    { id: A, roleType: 'lead', hints: ['Lead Artist'] },
    { id: B, roleType: 'assistant', hints: ['Hair / Draping'] },
    { id: C, roleType: 'assistant', hints: ['Assistant'] },
    { id: '', name: 'Old name', roleType: 'assistant', hints: ['Hair'] },
  ];
  assert.deepEqual(creditsFromTeam(team), [
    { employeeId: A, part: 'makeup' },
    { employeeId: B, part: 'hair' },
    { employeeId: B, part: 'draping' },
    { employeeId: C, part: '' },
  ]);
  assert.deepEqual(creditsFromTeam([{ id: C, roleType: 'assistant', hints: ['Assistant'] }], new Map([[C, ['hair']]])), [{ employeeId: C, part: 'hair' }]);
});

test('credits picked by the Creative Director: on the work (or allowed extra), known parts, each once, 1 to 12', () => {
  const ok = cleanCredits(
    [
      { employeeId: A, part: 'makeup' },
      { employeeId: A, part: 'makeup' },
      { employeeId: B, part: '' },
      { employeeId: B, part: 'hair' },
      { id: D, part: 'draping' },
    ],
    { teamIds: [A, B], extraAllowed: [D] },
  );
  assert.deepEqual(ok, { ok: true, value: [{ employeeId: A, part: 'makeup' }, { employeeId: B, part: 'hair' }, { employeeId: D, part: 'draping' }] });
  assert.equal(cleanCredits([{ employeeId: C, part: 'hair' }], { teamIds: [A] }).message, 'Someone in the credits is not on that work.');
  assert.equal(cleanCredits([{ employeeId: A, part: 'nails' }], { teamIds: [A] }).ok, false);
  assert.equal(cleanCredits([{ employeeId: 'x', part: 'hair' }], { teamIds: [A] }).ok, false);
  assert.equal(cleanCredits([], { teamIds: [A] }).message, 'Credit at least one person.');
  assert.equal(cleanCredits('A', { teamIds: [A] }).ok, false);
  const many = Array.from({ length: 13 }, (_, i) => ({ employeeId: i.toString(16).padStart(24, '0'), part: 'hair' }));
  assert.equal(cleanCredits(many, { teamIds: many.map((m) => m.employeeId) }).ok, false);
  assert.deepEqual(creditIds(ok.value), [A, B, D]);
});

test('credits as they stand: kept for people still on it; anyone credited another way gets her one skill, else ""', () => {
  const doc = { artistIds: [A, C, D], credits: [{ employeeId: A, part: 'makeup' }, { employeeId: B, part: 'hair' }] };
  const skills = new Map([[C, ['draping']], [D, ['hair', 'draping']]]);
  const credits = effectiveCredits(doc, skills);
  assert.deepEqual(credits, [{ employeeId: A, part: 'makeup' }, { employeeId: C, part: 'draping' }, { employeeId: D, part: '' }], 'B is no longer on it');
  assert.deepEqual(partsOf(credits, A), ['makeup']);
  assert.deepEqual(partsOf(credits, D), ['']);
  assert.deepEqual(partsOf(credits, B), []);
  assert.deepEqual(effectiveCredits({ artistIds: [] }), []);
});
