import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanCreditIds, cleanSendBack, defaultCreditIds, editStep, footageStatusOf, galleryTitle, jobsSummary, jobTitle, mediaFits, planJobs,
  rawArtistIds, versionFileName, editLink, EDITS_LINK, MAX_JOBS_PER_DAY, MAX_PER_ROW,
} from '../utils/workEdits.js';

const A = 'a'.repeat(24);
const B = 'b'.repeat(24);
const C = 'c'.repeat(24);
const M1 = '1'.repeat(24);
const M2 = '2'.repeat(24);
const members = [{ id: M1, name: 'Shahala' }, { id: M2, name: 'Fathima' }];

test('planJobs: numbered by output, an editor each, several of one output', () => {
  const r = planJobs(
    [
      { output: 'reel', count: 2, editorMemberId: M1, dueDate: '2026-12-26', note: 'Soft music' },
      { output: 'photo', count: 3, editorMemberId: M2 },
    ],
    [],
    { members, today: '2026-12-23' },
  );
  assert.equal(r.ok, true);
  assert.deepEqual(r.value.map((j) => j.title), ['Reel 1', 'Reel 2', 'Photo 1', 'Photo 2', 'Photo 3']);
  assert.equal(r.value[0].editorName, 'Shahala');
  assert.equal(r.value[0].note, 'Soft music');
  assert.equal(r.value[2].editorMemberId, M2);
  assert.equal(r.value[2].dueDate, '');
});

test('planJobs: numbers go on after the jobs there are (a cancelled one keeps its number)', () => {
  const r = planJobs([{ output: 'reel', editorMemberId: M1 }], [{ output: 'reel', n: 1, status: 'approved' }, { output: 'reel', n: 2, status: 'cancelled' }], { members });
  assert.equal(r.value[0].title, 'Reel 3');
  assert.equal(r.value[0].n, 3);
});

test('planJobs: refusals in plain words', () => {
  assert.match(planJobs([], [], { members }).message, /at least one/);
  assert.match(planJobs([{ output: 'gif', editorMemberId: M1 }], [], { members }).message, /what to make/);
  assert.match(planJobs([{ output: 'reel' }], [], { members }).message, /who edits the reel/);
  assert.match(planJobs([{ output: 'reel', editorMemberId: C }], [], { members }).message, /not on the team/);
  assert.match(planJobs([{ output: 'reel', editorMemberId: M1, count: MAX_PER_ROW + 1 }], [], { members }).message, /1 to 10/);
  assert.match(planJobs([{ output: 'reel', editorMemberId: M1, dueDate: '26/12' }], [], { members }).message, /calendar/);
  assert.match(planJobs([{ output: 'reel', editorMemberId: M1, dueDate: '2026-12-01' }], [], { members, today: '2026-12-23' }).message, /passed/);
  assert.match(planJobs([{ output: 'reel', editorMemberId: M1, note: 'x'.repeat(501) }], [], { members }).message, /500/);
  const full = Array.from({ length: MAX_JOBS_PER_DAY }, (_, i) => ({ output: 'photo', n: i + 1, status: 'to_edit' }));
  assert.match(planJobs([{ output: 'reel', editorMemberId: M1 }], full, { members }).message, /up to 30/);
});

const team = [{ id: A, name: 'Irfana' }, { id: B, name: 'Anu' }, { id: '', name: 'Driver' }];

test('rawArtistIds / defaultCreditIds: the artists whose raw files are in (folders with files, links she handed in)', () => {
  // Irfana's folder has files; Anu's folder was made (her upload page opened) but holds nothing
  const rec = { folders: [{ employeeId: A, artist: 'Irfana' }, { employeeId: B, artist: 'Anu' }], files: [{ artist: 'Irfana' }], links: [{ source: 'dropbox', addedByName: 'Dropbox' }] };
  assert.deepEqual(rawArtistIds(team, rec), [A]);
  assert.deepEqual(defaultCreditIds(team, rec), [A]);
  // a link Anu handed in counts for her
  assert.deepEqual(defaultCreditIds(team, { ...rec, links: [{ source: 'artist', addedByName: 'anu ' }] }), [A, B]);
  // nothing known → the whole day's team (no driver / no id)
  assert.deepEqual(defaultCreditIds(team, {}), [A, B]);
  assert.deepEqual(rawArtistIds(team, {}), []);
});

test('cleanCreditIds: only the day\'s team; at least one when it goes in the portfolio', () => {
  assert.deepEqual(cleanCreditIds([A, { employeeId: B }, A], [A, B]).value, [A, B]);
  assert.match(cleanCreditIds([C], [A, B]).message, /worked that day/);
  assert.match(cleanCreditIds([], [A, B]).message, /Tick at least one/);
  assert.deepEqual(cleanCreditIds([], [A, B], { toPortfolio: false }).value, []);
});

const job = (over = {}) => ({ status: 'to_edit', editorMemberId: M1, versions: [], ...over });
const editor = { memberId: M1, userId: 'u-editor', head: false };
const head = { memberId: M2, userId: 'u-head', head: true };
const other = { memberId: 'x', userId: 'u-x', head: false };

test('editStep: the editor starts and sends; only the head approves / sends back', () => {
  assert.deepEqual(editStep(job(), 'start', editor), { ok: true, status: 'editing' });
  assert.equal(editStep(job(), 'start', other).code, 403);
  assert.match(editStep(job({ status: 'editing' }), 'start', editor).message, /already being edited/);
  assert.deepEqual(editStep(job({ status: 'changes' }), 'start', editor), { ok: true, status: 'editing' });
  assert.deepEqual(editStep(job({ status: 'editing' }), 'version', editor), { ok: true, status: 'in_review' });
  assert.deepEqual(editStep(job({ status: 'in_review' }), 'version', editor), { ok: true, status: 'in_review' }); // a newer file
  assert.match(editStep(job({ status: 'approved' }), 'version', editor).message, /reopen/);
  assert.equal(editStep(job({ status: 'in_review' }), 'approve', editor).code, 403);
  const sent = job({ status: 'in_review', versions: [{ by: 'u-editor' }] });
  assert.deepEqual(editStep(sent, 'approve', head), { ok: true, status: 'approved' });
  assert.deepEqual(editStep(sent, 'send_back', head), { ok: true, status: 'changes' });
  assert.match(editStep(job({ status: 'editing' }), 'approve', head).message, /no edited file waiting/);
});

test('editStep: a head never approves their own edit or the file they sent', () => {
  const own = job({ status: 'in_review', editorMemberId: M2, versions: [{ by: 'u-editor' }] });
  assert.match(editStep(own, 'approve', head).message, /another Marketing head/);
  const sentByHead = job({ status: 'in_review', versions: [{ by: 'u-head' }] });
  assert.match(editStep(sentByHead, 'approve', head).message, /You sent this file/);
  // sending it back is fine
  assert.equal(editStep(sentByHead, 'send_back', head).ok, true);
});

test('editStep: reopen / cancel are the head\'s; cancelled is the end', () => {
  assert.deepEqual(editStep(job({ status: 'approved' }), 'reopen', head), { ok: true, status: 'changes' });
  assert.match(editStep(job({ status: 'editing' }), 'reopen', head).message, /Only an approved/);
  assert.equal(editStep(job({ status: 'approved' }), 'reopen', editor).code, 403);
  assert.deepEqual(editStep(job({ status: 'editing' }), 'cancel', head), { ok: true, status: 'cancelled' });
  assert.match(editStep(job({ status: 'approved' }), 'cancel', head).message, /reopen it first/);
  assert.match(editStep(job({ status: 'cancelled' }), 'start', editor).message, /cancelled/);
  assert.equal(editStep(job(), 'publish', head).code, 400);
});

test('cleanSendBack: a known reason and a few words', () => {
  assert.match(cleanSendBack({ reasons: ['nope'], note: 'Cut the intro' }).message, /reason/);
  assert.match(cleanSendBack({ reasons: ['quality'], note: 'no' }).message, /few words/);
  const ok = cleanSendBack({ reasons: ['quality', 'quality'], note: '  Brighten the face  ' });
  assert.deepEqual(ok.value, { reasons: ['quality'], note: 'Brighten the face' });
});

test('footageStatusOf / jobsSummary', () => {
  assert.equal(footageStatusOf([]), null);
  assert.equal(footageStatusOf([{ status: 'cancelled' }]), null);
  assert.equal(footageStatusOf([{ status: 'approved' }, { status: 'in_review' }]), 'in_edit');
  assert.equal(footageStatusOf([{ status: 'approved' }, { status: 'cancelled' }]), 'edited');
  const s = jobsSummary(
    [
      { status: 'to_edit', dueDate: '2026-12-20', editorName: 'Shahala' },
      { status: 'in_review', dueDate: '2026-12-30', editorName: 'Fathima' },
      { status: 'approved', dueDate: '2026-12-01', editorName: 'Shahala' },
      { status: 'cancelled', editorName: 'Gone' },
    ],
    '2026-12-23',
  );
  assert.deepEqual(s, { total: 3, toEdit: 1, inReview: 1, approved: 1, late: 1, editors: ['Shahala', 'Fathima'] });
});

test('names: the job, the Dropbox file, the gallery title; the file must fit the job', () => {
  assert.equal(jobTitle('film', 2), 'Highlight film 2');
  assert.equal(versionFileName({ title: 'Reel 1', version: 2, editor: 'Shahala', ext: 'mp4' }), 'Reel 1 v2 · Shahala.mp4');
  assert.equal(versionFileName({ work: 'Amina K 10 Dec 27', title: 'Reel 1', version: 2, editor: 'Shahala', ext: 'mp4' }), 'Amina K 10 Dec 27 · Reel 1 v2 · Shahala.mp4');
  assert.equal(versionFileName({ title: 'Photo/3', version: 1, editor: '', ext: 'JPG' }), 'Photo 3 v1.JPG');
  assert.equal(galleryTitle({ title: 'Reel 1' }, 'Amina K'), 'Amina K · Reel 1');
  assert.equal(mediaFits('reel', 'video'), true);
  assert.equal(mediaFits('reel', 'image'), false);
  assert.equal(mediaFits('photo', 'image'), true);
});

test('editLink: a notice or task opens that job on My Edits; none → the page', () => {
  assert.equal(editLink('abc123'), '/marketing/edits?edit=abc123');
  assert.equal(editLink(null), '/marketing/edits');
  assert.equal(EDITS_LINK, '/marketing/edits');
});
