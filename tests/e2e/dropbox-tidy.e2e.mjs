// End-to-end check of the one-time tidying of the brides' Dropbox folders into Raw / Edited / Client uploads (services/dropboxTidy.js) —
// against a THROWAWAY local MongoDB (a mongod on 127.0.0.1:27099; refuses anything else and drops its database first) and a stand-in
// Dropbox kept in memory: the real Dropbox is never called.
//
//   node tests/e2e/dropbox-tidy.e2e.mjs
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';

for (const k of ['DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN', 'CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'NODEMAILER_EMAIL', 'NODEMAILER_PASS']) process.env[k] = '';
Object.assign(process.env, { DROPBOX_ACCESS_TOKEN: 'test-token', DROPBOX_API_URL: 'http://127.0.0.1:9', DROPBOX_CONTENT_URL: 'http://127.0.0.1:9', DROPBOX_ROOT: '/Team N Works', DROPBOX_RENAME_PAUSE_MS: '1' });
await mongoose.connect('mongodb://127.0.0.1:27099/dropbox_tidy_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();
const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const [Booking, WorkFootage, ClientMedia, Item, Shoot, Upload] = ['Booking', 'WorkFootage', 'ClientMedia', 'PortfolioItem', 'MarketingShoot', 'PortfolioUpload'].map((n) => mongoose.model(n));
const { _setDropboxFetch } = await import(new URL('services/dropbox.js', root));
const R = await import(new URL('services/dropboxRename.js', root));
const { applyTidy, planTidy } = await import(new URL('services/dropboxTidy.js', root));

// ── Dropbox in memory: a tree of nodes; a shared link belongs to its NODE (it follows a move), an upload page to a path ─────────
let tree; let links; let pages; let faults;
const T = '/Team N Works';
const PAGES = `${T} - upload pages (do not delete)`;
const key = (p) => p.toLowerCase();
const put = (p, tag) => {
  for (let d = p.slice(0, p.lastIndexOf('/')); d && !tree.has(key(d)); d = d.slice(0, d.lastIndexOf('/'))) tree.set(key(d), { tag: 'folder', path: d, id: Symbol(d) });
  if (!tree.has(key(p))) tree.set(key(p), { tag, path: p, id: Symbol(p) });
};
const kids = (p, deep = false) => [...tree.values()].filter((n) => key(n.path).startsWith(`${key(p)}/`) && (deep || !n.path.slice(p.length + 1).includes('/')));
const entry = (n) => ({ '.tag': n.tag, name: n.path.split('/').pop(), path_display: n.path, size: 5 });
const linkTo = (p) => {
  const n = tree.get(key(p));
  for (const [u, id] of links) if (id === n.id) return u;
  const u = `https://www.dropbox.com/scl/x/${links.size + 1}/f?rlkey=k`;
  links.set(u, n.id);
  return u;
};
const api = {
  'files/list_folder': (b) => (tree.get(key(b.path))?.tag === 'folder' ? { entries: kids(b.path, b.recursive).slice(0, b.limit).map(entry), has_more: false } : { error_summary: 'path/not_found/.' }),
  'files/create_folder_v2': (b) => (tree.has(key(b.path)) ? { error_summary: 'path/conflict/folder/.' } : (put(b.path, 'folder'), { metadata: { path_display: b.path } })),
  'files/get_metadata': (b) => (tree.has(key(b.path)) ? entry(tree.get(key(b.path))) : { error_summary: 'path/not_found/.' }),
  'files/delete_v2': (b) => {
    assert.equal(kids(b.path, true).length, 0, `never a folder with something in it: ${b.path}`);
    assert.equal(tree.get(key(b.path)).tag, 'folder', 'never a file');
    assert.ok(![...pages.values()].some((p) => key(p) === key(b.path)), `never an upload page's folder: ${b.path}`);
    tree.delete(key(b.path));
    return { metadata: {} };
  },
  'files/move_v2': (b) => {
    const n = tree.get(key(b.from_path));
    if (!n) return { error_summary: 'from_lookup/not_found/.' };
    if (tree.has(key(b.to_path))) return { error_summary: 'to/conflict/folder/.' };
    assert.ok(tree.has(key(b.to_path.slice(0, b.to_path.lastIndexOf('/')))), 'its folder is made first');
    for (const c of [n, ...kids(b.from_path, true)]) {
      tree.delete(key(c.path));
      c.path = b.to_path + c.path.slice(b.from_path.length);
      tree.set(key(c.path), c);
    }
    if (faults.breakLinks) for (const [u, id] of links) if ([n, ...kids(b.to_path, true)].some((c) => c.id === id)) links.set(u, null);
    if (faults.dieAfterMove) return (faults.dieAfterMove = false), { status: 401 }; // moved, but the run ends before its answer
    return { metadata: { path_display: b.to_path } };
  },
  'sharing/create_shared_link_with_settings': (b) => ({ url: linkTo(b.path) }),
  'sharing/get_shared_link_metadata': (b) => ([...tree.values()].some((n) => n.id === links.get(b.url)) ? { url: b.url } : { error_summary: 'shared_link_not_found/.' }),
  'file_requests/update': (b) => (b.id === faults.stuckPage ? { error_summary: 'email_unverified/.' } : (pages.set(b.id, b.destination), { id: b.id, destination: b.destination })),
};
const calls = [];
const answer = (name, body) => {
  calls.push(name);
  assert.ok(api[name], `the stand-in does not know ${name}`);
  const r = api[name](body);
  return { status: r.status ?? (r.error_summary ? 409 : 200), json: r };
};
_setDropboxFetch(async (url, init) => {
  const r = answer(String(url).split('/2/')[1], JSON.parse(init.body));
  return new Response(JSON.stringify(r.json), { status: r.status });
});

let pass = 0;
const failures = [];
const check = async (name, fn) => {
  try {
    await fn();
    pass += 1;
    console.log('  ✔', name);
  } catch (e) {
    failures.push(name);
    console.log('  ✖', name, '\n     ', e?.stack ?? e);
  }
};

// ── the brides, as the folders were until today ─────────────────────────────
const DEC = `${T}/Anagha/December 2026`;
const AMINA = `${DEC}/Amina K 10 Dec 26`; // one day, all three kinds of files
const FATHIMA = `${DEC}/Fathima 12 Dec 26`; // two days, a shoot, a folder made by hand
const SANA = `${DEC}/Sana 20 Dec 26`; // completed: an upload page nobody used — empty
const HIBA = `${T}/Bina/January 2027/Hiba 3 Jan 27`; // empty, the only one in her artist's folder
const RIDA = `${DEC}/Rida 28 Dec 26`; // in order already
const ids = {};
let before;
const book = async (k, name, days) => {
  ids[k] = (await Booking.collection.insertOne({ bookingNumber: `BK-${k}`, customerName: name, status: 'confirmed', selectedDates: days, bookingItems: [], assignedStaff: [] })).insertedId;
};
const oid = () => new mongoose.Types.ObjectId();
const seed = async () => {
  tree = new Map(); links = new Map(); pages = new Map(); faults = {}; calls.length = 0;
  for (const M of [Booking, WorkFootage, ClientMedia, Item, Shoot, Upload]) await M.collection.deleteMany({});
  await book('amina', 'Amina K', ['2026-12-10']);
  await book('fathima', 'Fathima', ['2026-12-12', '2026-12-13']);
  await book('sana', 'Sana', ['2026-12-20']);
  await book('hiba', 'Hiba', ['2027-01-03']);
  await book('rida', 'Rida', ['2026-12-28']);
  const file = (p) => put(p, 'file');
  const page = (id, path) => (put(path, 'folder'), pages.set(id, path), id);
  for (const f of ['Video 10 Dec Sandra 101500.mp4', 'Photo 1.jpg', 'Edited/Reel.mp4', 'From the client/hers.jpg', 'Raw/Photo 1.jpg']) file(`${AMINA}/${f}`);
  for (const f of ['12 Dec 26/a.mp4', '12 Dec 26/Edited/a-cut.mp4', '12 Dec 26/From the client/f.jpg', '13 Dec 26/b.mp4', '13 Dec 26/Shoot · SH-0007 · Film/01 Raw/s.mp4', 'Nikah extras/n.jpg']) file(`${FATHIMA}/${f}`);
  put(`${FATHIMA}/13 Dec 26/Edited`, 'folder');
  put(`${SANA}/Edited`, 'folder');
  for (const f of ['Raw/r.mp4', 'Edited/e.mp4']) file(`${RIDA}/${f}`);
  for (const f of ['Shoots/2026-12/2026-12-20 · SH-0001 · Look/01 Raw/r.mp4', 'Stories/2026-12/Story 1.mp4', '2026-12/2026-12-05 · BK-999 · Gone · Bridal/x.mp4', 'Anagha/December 2026/My own folder/z.mp4']) file(`${T}/${f}`);
  put(`${T}/Shoots/2026-12/2026-12-20 · SH-0001 · Look/02 Edits`, 'folder');
  const footage = async (k, day, path, pageId, files, { shared = true, old = false } = {}) => {
    if (pageId) page(pageId, path);
    await WorkFootage.collection.insertOne({
      bookingId: ids[k], day, folderName: 'x', status: 'new', folderPath: old ? path : '', fileRequestId: old ? pageId : '',
      folders: old ? [] : [{ _id: oid(), employeeId: oid(), artist: 'Anagha', path, fileRequestId: pageId, fileRequestUrl: `https://www.dropbox.com/request/${pageId}` }],
      files: files.map((f) => ({ name: f, path: `${path}/${f}`, artist: '' })),
      links: shared && files.length ? [{ _id: oid(), url: linkTo(path), source: 'dropbox', kind: 'folder', provider: 'dropbox', folderPath: path }] : [],
    });
  };
  await footage('amina', '2026-12-10', AMINA, 'fr-amina', ['Video 10 Dec Sandra 101500.mp4', 'Photo 1.jpg']);
  await footage('fathima', '2026-12-12', `${FATHIMA}/12 Dec 26`, 'fr-f12', ['a.mp4']);
  await footage('fathima', '2026-12-13', `${FATHIMA}/13 Dec 26`, 'fr-f13', ['b.mp4'], { old: true });
  await footage('hiba', '2027-01-03', HIBA, 'fr-hiba', []);
  const hers = async (k, path, files) => {
    page(`fr-c-${k}`, path);
    await ClientMedia.collection.insertOne({ bookingId: ids[k], folderPath: path, fileRequestId: `fr-c-${k}`, url: `https://www.dropbox.com/request/fr-c-${k}`, files: files.map((f) => ({ name: f, path: `${path}/${f}` })) });
  };
  await hers('amina', `${AMINA}/From the client`, ['hers.jpg']);
  await hers('fathima', `${FATHIMA}/12 Dec 26/From the client`, ['f.jpg']);
  await hers('sana', `${SANA}/From the client`, []);
  const reel = `${AMINA}/Edited/Reel.mp4`;
  await Item.collection.insertOne({ bookingId: ids.amina, origin: 'upload', dropboxPath: reel, link: linkTo(reel), fileName: 'Reel.mp4', raw: [{ path: `${AMINA}/Photo 1.jpg`, name: 'Photo 1.jpg' }], versions: [{ version: 1, dropboxPath: reel, link: linkTo(reel) }] });
  const cut = `${FATHIMA}/12 Dec 26/Edited/a-cut.mp4`;
  await Item.collection.insertOne({ bookingId: ids.fathima, origin: 'upload', dropboxPath: cut, link: linkTo(cut), fileName: 'a-cut.mp4', raw: [], versions: [] });
  await Shoot.collection.insertOne({ title: 'Film', code: 'SH-0007', bookingId: ids.fathima, dropbox: { path: `${FATHIMA}/13 Dec 26/Shoot · SH-0007 · Film`, rawSeen: [`${FATHIMA}/13 Dec 26/Shoot · SH-0007 · Film/01 Raw/s.mp4`] } });
  before = { files: names('file'), folders: names('folder'), db: await dump(), pages: JSON.stringify([...pages]) };
};
const names = (tag) => [...tree.values()].filter((n) => n.tag === tag).map((n) => n.path).sort();
const inside = (p) => kids(p, true).map((n) => n.path.slice(p.length + 1) + (n.tag === 'folder' ? '/' : '')).sort();
// without the empty list of old records' new field, and the links' own addresses
const dump = async () => JSON.stringify(await Promise.all([WorkFootage, ClientMedia, Item, Shoot].map((M) => M.collection.find({}, { projection: { 'links.url': 0 } }).sort({ _id: 1 }).toArray()))).replaceAll('"uploadPath":"",', '').replaceAll(',"uploadPath":""', '');
const journal = (lines = []) => {
  const out = [...lines];
  return Object.assign(R.journalOf(lines, (l) => out.push(JSON.parse(JSON.stringify(l)))), { lines: out });
};

console.log('\n— the preview —');
await check('says what would be done and changes nothing', async () => {
  await seed();
  const p = await planTidy();
  assert.deepEqual(p.brides.filter((b) => !b.empty).map((b) => b.path).sort(), [AMINA, FATHIMA].sort());
  assert.deepEqual(p.brides.filter((b) => b.empty).map((b) => b.path).sort(), [SANA, HIBA].sort());
  assert.equal(p.right, 1, 'Rida');
  assert.deepEqual(p.left.map((l) => l.path).sort(), [`${DEC}/My own folder`, `${FATHIMA}/Nikah extras`].sort());
  assert.deepEqual([names('file'), names('folder'), await dump(), JSON.stringify([...pages])], [before.files, before.folders, before.db, before.pages]);
  assert.ok(!calls.some((c) => /move|create|delete|update/.test(c)), calls.join());
});

console.log('\n— doing it —');
let j;
await check('each bride: Raw, Edited and Client uploads; no folder without a file; what was made by hand, the shoots and the rest untouched', async () => {
  await seed();
  j = journal();
  const r = await applyTidy(await planTidy(), j);
  assert.deepEqual([r.stopped, r.problems, r.done], ['', [], 4]);
  assert.deepEqual(inside(AMINA), ['Client uploads/', 'Client uploads/hers.jpg', 'Edited/', 'Edited/Reel.mp4', 'Raw/', 'Raw/Photo 1 (1).jpg', 'Raw/Photo 1.jpg', 'Raw/Video 10 Dec Sandra 101500.mp4'], 'a name taken: never overwritten');
  assert.deepEqual(inside(FATHIMA), [
    'Client uploads/', 'Client uploads/f.jpg', 'Edited/', 'Edited/12 Dec 26/', 'Edited/12 Dec 26/a-cut.mp4', 'Nikah extras/', 'Nikah extras/n.jpg', 'Raw/', 'Raw/12 Dec 26/', 'Raw/12 Dec 26/a.mp4', 'Raw/13 Dec 26/', 'Raw/13 Dec 26/b.mp4',
    'Shoot · SH-0007 · Film/', 'Shoot · SH-0007 · Film/01 Raw/', 'Shoot · SH-0007 · Film/01 Raw/s.mp4',
  ]);
  assert.ok(!tree.has(key(SANA)), 'nothing uploaded: no folder');
  assert.ok(!tree.has(key(`${T}/Bina`)), "…nor the month's and the artist's, with nothing else in them");
  assert.deepEqual(inside(RIDA), ['Edited/', 'Edited/e.mp4', 'Raw/', 'Raw/r.mp4']);
  assert.ok(tree.has(key(`${T}/Shoots/2026-12/2026-12-20 · SH-0001 · Look/02 Edits`)), "a shoot's folders are the shoot's");
  assert.equal(names('file').length, before.files.length, 'no file lost');
});
await check('what the CRM remembers goes with them, and its links open', async () => {
  const saved = [...(await dump()).matchAll(/"(?:path|dropboxPath)":"(\/Team N Works\/[^"]+)"/g)].map((m) => m[1]).filter((p) => /\.\w+$/.test(p));
  assert.ok(saved.length >= 7);
  assert.deepEqual(saved.filter((p) => !tree.has(key(p))), [], 'saved files that lead nowhere');
  const wf = Object.fromEntries((await WorkFootage.find({}).lean()).map((r) => [r.day, r]));
  assert.equal(wf['2026-12-10'].folders[0].path, `${AMINA}/Raw`);
  assert.equal(wf['2026-12-12'].folders[0].path, `${FATHIMA}/Raw/12 Dec 26`);
  assert.equal(wf['2026-12-13'].folderPath, `${FATHIMA}/Raw/13 Dec 26`);
  assert.equal(wf['2027-01-03'].folders[0].path, `${HIBA}/Raw`, 'where the first file will go');
  for (const d of ['2026-12-10', '2026-12-12', '2026-12-13']) {
    const [l] = wf[d].links;
    assert.equal(links.get(l.url), tree.get(key(l.folderPath)).id, `${d}: Marketing's link opens the raw folder, not the finished ones beside it`);
    assert.match(l.folderPath, /\/Raw(\/|$)/);
  }
  const cm = Object.fromEntries((await ClientMedia.find({}).lean()).map((r) => [String(r.bookingId), r]));
  assert.equal(cm[String(ids.amina)].folderPath, `${AMINA}/Client uploads`);
  assert.equal(cm[String(ids.fathima)].folderPath, `${FATHIMA}/Client uploads`);
  assert.equal(cm[String(ids.sana)].folderPath, `${SANA}/Client uploads`);
  const s = await Shoot.findOne({ code: 'SH-0007' }).lean();
  assert.equal(s.dropbox.path, `${FATHIMA}/Shoot · SH-0007 · Film`);
});
await check('every upload page already sent still works: its files wait in its own folder and come to the bride when the work is opened', async () => {
  const { collectUploads } = await import(new URL('services/uploadPages.js', root));
  const recs = [...(await WorkFootage.find({}).lean()).flatMap((r) => [...r.folders.map((f) => ({ id: f.fileRequestId, own: f.uploadPath, to: f.path })), ...(r.fileRequestId ? [{ id: r.fileRequestId, own: r.uploadPath, to: r.folderPath }] : [])]), ...(await ClientMedia.find({}).lean()).map((c) => ({ id: c.fileRequestId, own: c.uploadPath, to: c.folderPath }))];
  assert.equal(recs.length, 7);
  assert.equal(new Set(recs.map((r) => r.own)).size, 7, 'a folder each');
  for (const r of recs) {
    assert.ok(r.own.startsWith(`${PAGES}/`), r.own);
    assert.equal(pages.get(r.id), r.own);
    assert.ok(tree.has(key(r.own)));
  }
  const sana = recs.find((r) => r.id === 'fr-c-sana');
  put(`${sana.own}/late.jpg`, 'file');
  assert.equal(await collectUploads(sana.own, sana.to), 1);
  assert.deepEqual(inside(SANA), ['Client uploads/', 'Client uploads/late.jpg']);
  tree.delete(key(`${SANA}/Client uploads/late.jpg`)); tree.delete(key(`${SANA}/Client uploads`)); tree.delete(key(SANA));
});
await check('run again: nothing to do', async () => {
  const p = await planTidy();
  assert.deepEqual(p.brides, []);
  assert.equal(p.right, 3);
});

console.log('\n— putting it back, and when something goes wrong —');
await check("undo: the files, the upload pages and what the CRM remembers are as they were (from the journal's file alone)", async () => {
  const problems = [];
  await R.undoRename(journal(j.lines), { problems });
  assert.deepEqual(problems, []);
  assert.deepEqual(names('file'), before.files);
  assert.equal(await dump(), before.db);
  assert.deepEqual([...pages].sort(), JSON.parse(before.pages).sort());
  for (const p of pages.values()) assert.ok(tree.has(key(p)), `${p}: a page has its folder`);
});
await check('a run cut short: the same command finishes it', async () => {
  await seed();
  const k = journal();
  faults.dieAfterMove = true;
  await assert.rejects(async () => applyTidy(await planTidy(), k), /refused/);
  const again = journal(k.lines);
  assert.equal(await R.finishCutShort(again), 1);
  const r = await applyTidy(await planTidy(), again);
  assert.deepEqual([r.stopped, r.problems], ['', []]);
  assert.equal(names('file').length, before.files.length);
  assert.deepEqual(inside(AMINA).filter((f) => !f.startsWith('Raw/Photo')), ['Client uploads/', 'Client uploads/hers.jpg', 'Edited/', 'Edited/Reel.mp4', 'Raw/', 'Raw/Video 10 Dec Sandra 101500.mp4']);
  assert.deepEqual((await planTidy()).brides, []);
});
await check('links that stop opening: that bride goes back at once and the job stops', async () => {
  await seed();
  faults.breakLinks = true;
  const r = await applyTidy(await planTidy(), journal());
  assert.match(r.stopped, /1 of the CRM's 3 links into "Anagha\/December 2026\/Fathima 12 Dec 26" stopped opening, so that folder was put back/);
  assert.equal(r.done, 1, 'Amina, before her: no link of hers moved');
  const of = (all, p) => all.filter((f) => f.startsWith(`${p}/`));
  assert.deepEqual(of(names('file'), FATHIMA), of(before.files, FATHIMA));
  assert.equal((await Item.findOne({ bookingId: ids.fathima }).lean()).dropboxPath, `${FATHIMA}/12 Dec 26/Edited/a-cut.mp4`);
  assert.equal(pages.get('fr-f12'), `${FATHIMA}/12 Dec 26`);
  assert.ok(tree.has(key(SANA)), 'the ones after her: not begun');
});
await check('an upload page Dropbox will not move: its bride is left as she was and named; the others are done', async () => {
  await seed();
  faults.stuckPage = 'fr-c-amina';
  const r = await applyTidy(await planTidy(), journal());
  assert.equal(r.stopped, '');
  assert.equal(r.done, 3);
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /Amina K 10 Dec 26" was left as it was/);
  assert.deepEqual(inside(AMINA), ['Edited/', 'Edited/Reel.mp4', 'From the client/', 'From the client/hers.jpg', 'Photo 1.jpg', 'Raw/', 'Raw/Photo 1.jpg', 'Video 10 Dec Sandra 101500.mp4']);
  assert.equal(pages.get('fr-amina'), AMINA);
});
await check('a bride whose video is being uploaded just now is left for later', async () => {
  await seed();
  await Upload.collection.insertOne({ bookingId: ids.amina, state: 'open', path: `${AMINA}/Video 3.mp4`, updatedAt: new Date() });
  const p = await planTidy();
  assert.ok(!p.brides.some((b) => b.path === AMINA));
  assert.ok(p.left.some((l) => l.path === AMINA && /being uploaded/.test(l.why)));
});
await check('the command: a preview changes nothing; --apply does it; --undo puts it back', async () => {
  await seed();
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const r = answer(req.url.split('/2/')[1], JSON.parse(raw || '{}'));
      res.writeHead(r.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(r.json));
    });
  });
  server.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const dir = mkdtempSync(join(tmpdir(), 'tidy-'));
  const file = join(dir, 'journal.jsonl');
  const run = (...args) =>
    new Promise((done) => {
      execFile(process.execPath, [fileURLToPath(new URL('scripts/tidyDropboxFolders.mjs', root)), ...args], { cwd: dir, env: { ...process.env, MONGO_URI: 'mongodb://127.0.0.1:27099/dropbox_tidy_e2e', MONGODB_URI: '', DROPBOX_API_URL: url, DROPBOX_CONTENT_URL: url, DROPBOX_TIDY_JOURNAL: file } }, (e, out, err) => done({ code: e?.code ?? 0, out: out + err }));
    });
  try {
    const p = await run();
    assert.equal(p.code, 0, p.out);
    assert.match(p.out, /to put in order: 2 · empty ones to remove: 2 · right already: 1/);
    assert.match(p.out, /Preview — nothing was changed/);
    assert.deepEqual(names('folder'), before.folders);
    assert.ok(!existsSync(file));
    const a = await run('--apply');
    assert.equal(a.code, 0, a.out);
    assert.match(a.out, /Done: 4/);
    assert.ok(tree.has(key(`${AMINA}/Raw/Video 10 Dec Sandra 101500.mp4`)) && !tree.has(key(SANA)));
    const u = await run('--undo');
    assert.equal(u.code, 0, u.out);
    assert.deepEqual(names('file'), before.files);
    assert.equal(await dump(), before.db);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

await mongoose.disconnect();
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) {
  console.log(failures.map((f) => `  - ${f}`).join('\n'));
  process.exit(1);
}
