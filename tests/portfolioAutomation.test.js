import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settingsOf, cleanSettings, dueReminders, lateDigest, SWITCH_KEYS } from '../utils/portfolioAutomation.js';
import { cleanTemplate, templateFromShoot, STARTER_TEMPLATES } from '../utils/shootTemplates.js';

test('settings: defaults filled; the company copies start off', () => {
  const s = settingsOf({});
  assert.equal(s.editDays, 3);
  assert.equal(s.reviewWaitDays, 2);
  assert.equal(s.postByDays, 5);
  assert.equal(s.reminderAtMin, 570);
  assert.equal(s.switches.keepCompanyCopies, false);
  for (const k of SWITCH_KEYS.filter((k) => k !== 'keepCompanyCopies')) assert.equal(s.switches[k], true, k);
  assert.equal(settingsOf({ switches: { reminders: false }, editDays: 5 }).switches.reminders, false);
  assert.equal(settingsOf({ editDays: 5 }).editDays, 5);
});

test('cleanSettings: only known switches, whole numbers in range, HH:MM', () => {
  assert.deepEqual(cleanSettings({ switches: { reminders: false }, editDays: '4', reminderAt: '08:15' }), { ok: true, value: { 'switches.reminders': false, editDays: 4, reminderAtMin: 495 } });
  assert.equal(cleanSettings({ switches: { nope: true } }).ok, false);
  assert.equal(cleanSettings({ switches: { reminders: 'yes' } }).ok, false);
  assert.equal(cleanSettings({ editDays: 0 }).ok, false);
  assert.equal(cleanSettings({ postByDays: 31 }).ok, false);
  assert.equal(cleanSettings({ reminderAt: '25:00' }).ok, false);
});

const today = '2026-12-20';
test('shoot reminders: tomorrow → crew; cost not approved within 3 days → creator + Finance; no raw the day after → crew + managers', () => {
  const shoots = [
    { id: 'a', title: 'A', shootDate: '2026-12-21', status: 'planned', costState: 'approved', callTime: '07:30', location: 'Kochi', openChecklist: 2, reminded: [] },
    { id: 'b', title: 'B', shootDate: '2026-12-23', status: 'planned', costState: 'pending', reminded: [] },
    { id: 'c', title: 'C', shootDate: '2026-12-19', status: 'in_production', costState: 'none', rawFiles: 0, reminded: [] },
    { id: 'd', title: 'D', shootDate: '2026-12-19', status: 'in_production', costState: 'none', rawFiles: 4, reminded: [] },
    { id: 'e', title: 'E', shootDate: '2026-12-21', status: 'cancelled', costState: 'pending', reminded: [] },
  ];
  const r = dueReminders({ today, shoots });
  const keys = r.map((x) => `${x.id}:${x.key}:${x.to}`).sort();
  assert.deepEqual(keys, ['a:eve:crew', 'b:cost:creator_finance', 'c:raw:crew_managers']);
  assert.match(r.find((x) => x.id === 'a').body, /Call 07:30 · Kochi · 2 checklist items still open/);
  // each once
  assert.equal(dueReminders({ today, shoots: [{ ...shoots[0], reminded: ['eve'] }] }).length, 0);
});

test('edit reminders: due tomorrow, late (once per due day), waiting for review', () => {
  const edits = [
    { id: '1', title: 'Reel 1', shootTitle: 'A', status: 'editing', dueDate: '2026-12-21', reminded: [] },
    { id: '2', title: 'Reel 2', shootTitle: 'A', status: 'to_edit', dueDate: '2026-12-18', reminded: [] },
    { id: '3', title: 'Still 1', shootTitle: 'A', status: 'in_review', dueDate: '2026-12-18', statusAt: '2026-12-17T06:00:00Z', reminded: [] },
    { id: '4', title: 'Still 2', shootTitle: 'A', status: 'in_review', statusAt: '2026-12-19T06:00:00Z', reminded: [] },
    { id: '5', title: 'Still 3', shootTitle: 'A', status: 'approved', dueDate: '2026-12-01', reminded: [] },
  ];
  const r = dueReminders({ today, edits });
  assert.deepEqual(r.map((x) => `${x.id}:${x.key}:${x.to}`).sort(), ['1:due:editor', '2:late:2026-12-18:editor', '3:wait:2026-12-17:reviewers']);
  assert.equal(dueReminders({ today, edits: [{ ...edits[1], reminded: ['late:2026-12-18'] }] }).length, 0);
  // a new due day is a new reminder
  assert.equal(dueReminders({ today, edits: [{ ...edits[1], dueDate: '2026-12-19', reminded: ['late:2026-12-18'] }] }).length, 1);
});

test('approved outputs not posted after the post-by days → Marketing, once', () => {
  const assets = [
    { id: 'x', title: 'Reel 1', approvedAt: '2026-12-14T06:00:00Z', posted: false, reminded: [] },
    { id: 'y', title: 'Reel 2', approvedAt: '2026-12-18T06:00:00Z', posted: false, reminded: [] },
    { id: 'z', title: 'Reel 3', approvedAt: '2026-12-01T06:00:00Z', posted: true, reminded: [] },
  ];
  assert.deepEqual(dueReminders({ today, assets }).map((x) => x.id), ['x']);
});

test('late digest groups by editor', () => {
  const d = lateDigest([
    { title: 'Reel 1', shootTitle: 'A', status: 'editing', dueDate: '2026-12-18', editorName: 'Asha' },
    { title: 'Reel 2', shootTitle: 'B', status: 'changes', dueDate: '2026-12-19', editorName: 'Asha' },
    { title: 'Still 1', shootTitle: 'A', status: 'to_edit', dueDate: '2026-12-10', editorName: '' },
    { title: 'Still 2', shootTitle: 'A', status: 'in_review', dueDate: '2026-12-10', editorName: 'Bilal' },
  ], today);
  assert.equal(d.title, '3 late edits');
  assert.equal(d.body, 'Asha: Reel 1 (A), Reel 2 (B) · No editor: Still 1 (A)');
  assert.equal(lateDigest([], today), null);
});

test('templates: cleaned, five starters, a shoot as a template keeps its plan only', () => {
  assert.equal(cleanTemplate({}).ok, false);
  const v = cleanTemplate({ name: ' Model ', kind: 'model', planned: { reels: '3', stills: -2 }, checklist: ['a', '', 'b'], talentKinds: ['model', 'alien'], editDays: 50 });
  assert.equal(v.ok, true);
  assert.equal(v.value.name, 'Model');
  assert.equal(v.value.planned.reels, 3);
  assert.equal(v.value.planned.stills, 0);
  assert.deepEqual(v.value.checklist, ['a', 'b']);
  assert.deepEqual(v.value.talentKinds, ['model']);
  assert.equal(v.value.editDays, 30);
  assert.equal(cleanTemplate({ name: 'x', kind: 'nope' }).value.kind, 'other');
  assert.equal(STARTER_TEMPLATES.length, 5);
  for (const t of STARTER_TEMPLATES) assert.equal(cleanTemplate(t).ok, true, t.name);
  const t = templateFromShoot({ title: 'Lookbook', planned: { reels: 2 }, crew: [{ name: 'Asha', role: 'Editor' }, { name: 'Bilal', role: 'Editor' }], logistics: { checklist: [{ text: 'Lights', done: true }] }, costLines: [{ label: 'Studio', category: 'studio', amount: 5000 }] });
  assert.equal(t.name, 'Lookbook (template)');
  assert.deepEqual(t.crewRoles, ['Editor']);
  assert.deepEqual(t.checklist, ['Lights']);
  assert.equal(t.costLines[0].amount, 5000);
  assert.equal(JSON.stringify(t).includes('Asha'), false, 'no people');
});
