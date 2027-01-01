// End-to-end check of the one-time renaming of the works' Dropbox folders (services/dropboxRename.js) — against a THROWAWAY local MongoDB
// (a mongod on 127.0.0.1:27099; refuses anything else and drops its database first) and a stand-in Dropbox kept in memory: the real
// Dropbox is never called.
//
//   node tests/e2e/dropbox-rename.e2e.mjs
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
await mongoose.connect('mongodb://127.0.0.1:27099/dropbox_rename_e2e');
assert.equal(mongoose.connection.host, '127.0.0.1', 'SAFETY: not the local throwaway DB');
assert.equal(mongoose.connection.port, 27099, 'SAFETY: not the throwaway port');
await mongoose.connection.dropDatabase();
const root = new URL('../../', import.meta.url);
for (const f of readdirSync(new URL('models/', root))) await import(new URL(`models/${f}`, root));
const [Booking, Employee, WorkFootage, ClientMedia, Item, Asset, WorkEdit] = ['Booking', 'Employee', 'WorkFootage', 'ClientMedia', 'PortfolioItem', 'MarketingAsset', 'WorkEdit'].map((n) => mongoose.model(n));
const { _setDropboxFetch } = await import(new URL('services/dropbox.js', root));
const R = await import(new URL('services/dropboxRename.js', root));
const { workFolderOf } = await import(new URL('services/shootDropbox.js', root));

// ── Dropbox in memory: a tree of nodes; a shared link belongs to its NODE (it follows a move), an upload page to a path ─────────
let tree; let links; let pages; let faults;
const T = '/Team N Works';
const key = (p) => p.toLowerCase();
const put = (p, tag, extra = {}) => {
  for (let d = p.slice(0, p.lastIndexOf('/')); d && !tree.has(key(d)); d = d.slice(0, d.lastIndexOf('/'))) tree.set(key(d), { tag: 'folder', path: d, id: Symbol(d) });
  tree.set(key(p), { tag, path: p, id: Symbol(p), ...extra });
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
    for (const n of [tree.get(key(b.path)), ...kids(b.path, true)]) tree.delete(key(n.path));
    return { metadata: {} };
  },
  'files/move_v2': (b) => {
    if (faults.slow > 0) return (faults.slow -= 1), { status: 429 };
    const n = tree.get(key(b.from_path));
    if (!n) return { error_summary: 'from_lookup/not_found/.' };
    if (tree.has(key(b.to_path))) return { error_summary: 'to/conflict/folder/.' };
    for (const c of [n, ...kids(b.from_path, true)]) {
      tree.delete(key(c.path));
      c.path = b.to_path + c.path.slice(b.from_path.length);
      tree.set(key(c.path), c);
    }
    if (faults.breakLinks) for (const [u, id] of links) if ([n, ...kids(b.to_path, true)].some((c) => c.id === id)) links.set(u, null);
    if (faults.dieAfterMove) throw (faults.dieAfterMove = false), new Error('power cut');
    return { metadata: { path_display: b.to_path } };
  },
  'sharing/create_shared_link_with_settings': (b) => ({ url: linkTo(b.path) }),
  'sharing/get_shared_link_metadata': (b) => ([...tree.values()].some((n) => n.id === links.get(b.url)) ? { url: b.url } : { error_summary: 'shared_link_not_found/.' }),
  'file_requests/update': (b) => (pages.set(b.id, b.destination), { id: b.id, destination: b.destination }),
};
const calls = [];
_setDropboxFetch(async (url, init) => {
  const name = String(url).split('/2/')[1];
  calls.push(name);
  assert.ok(api[name], `the stand-in does not know ${name}`);
  let r;
  try {
    r = api[name](JSON.parse(init.body));
  } catch (e) {
    if (e.message !== 'power cut') throw e;
    process.nextTick(() => {});
    r = { status: 400 };
  }
  const status = r.status ?? (r.error_summary ? 409 : 200);
  return new Response(JSON.stringify(r), { status });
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

// ── the works ───────────────────────────────────────────────────────────────
const [anagha, bina] = await Employee.collection.insertMany([{ name: 'Anagha', department: 'Artist' }, { name: 'Bina', department: 'Artist' }]).then((r) => Object.values(r.insertedIds));
const lead = { employeeId: anagha, artistName: 'Anagha S (old)', roleType: 'lead' };
const asst = { employeeId: bina, artistName: 'Bina', roleType: 'assistant' };
const B = {};
const at = (d) => new Date(`${d}T04:30:00Z`);
let state;
const seed = async () => {
  tree = new Map(); links = new Map(); pages = new Map(); faults = { slow: 0 }; calls.length = 0;
  for (const M of [Booking, WorkFootage, ClientMedia, Item, Asset, WorkEdit]) await M.collection.deleteMany({});
  const book = async (k, number, name, days, staff = [asst, lead], extra = {}) => {
    B[k] = (await Booking.collection.insertOne({ bookingNumber: number, customerName: name, service: 'Bridal', status: 'confirmed', selectedDates: days, bookingItems: [], assignedStaff: staff, serviceStart: at(days[0]), ...extra })).insertedId;
  };
  await book('amina', 'BK-1', 'Amina K', ['2026-12-10']);
  await book('twin', 'BK-2', 'amina k', ['2026-12-10']);
  await book('two', 'BK-3', 'Fathima', ['2026-12-12', '2026-12-13']);
  await book('later', 'BK-4', 'Sana', ['2026-12-27', '2026-12-28']);
  await book('both', 'BK-5', 'Rida', ['2026-12-28']);
  await book('nobody', 'BK-6', 'Hiba', ['2026-12-20'], []);
  const file = (p) => put(`${T}/${p}`, 'file');
  // until 23 December: one folder for everybody
  const o1 = '2026-12/2026-12-10 · BK-1 · Amina K · Bridal';
  for (const f of ['Photo 1.jpg', 'Video 1.mov', 'Edited/Reel.mp4', 'From the client/hers.jpg']) file(`${o1}/${f}`);
  file('2026-12/2026-12-10 · BK-2 · amina k · Bridal/clip.mp4');
  for (const d of [12, 13]) file(`2026-12/2026-12-${d} · BK-3 · Fathima · Bridal/day${d}.mp4`);
  file('2026-12/2026-12-12 · BK-3 · Fathima · Bridal/From the client/f.jpg');
  file('2026-12/2026-12-20 · BK-6 · Hiba · Bridal/h.mp4');
  file('2026-12/2026-12-05 · BK-999 · Gone · Bridal/x.mp4'); // its booking was deleted
  file('2026-12/2026-12-28 · BK-5 · Rida · Bridal/a.mp4'); // …and Rida has a folder of 23–28 December too
  file('2026-12/2026-12-28 · BK-5 · Rida · Bridal/b.mp4');
  // 23 to 28 December: one per artist
  file('2026-12/Anagha/2026-12-28 · Rida · BK-5/b.mp4');
  file('2026-12/Bina/2026-12-27 · Sana · BK-4/2026-12-27/s1.mp4');
  put(`${T}/2026-12/Bina/2026-12-27 · Sana · BK-4/2026-12-28`, 'folder'); // her upload page is open, nothing in yet
  // not the works'
  file('Shoots/2026-12/2026-12-20 · SH-0001 · Look/01 Raw/r.mp4');
  file('Stories/2026-12/Story 1.mp4');
  const p = (s) => `${T}/${s}`;
  const asset = async (path) => (await Asset.collection.insertOne({ url: linkTo(path), title: 'Raw footage' })).insertedId;
  const footage = async (bookingId, day, old, folders, files) => {
    const linked = [...(old ? [old] : []), ...folders.map((f) => f.path)].filter((x) => kids(x).some((n) => n.tag === 'file'));
    await WorkFootage.collection.insertOne({
      bookingId, day, folderName: 'x', folderPath: old || '', fileRequestId: old ? `fr-old-${day}-${bookingId}` : '', folders, files: files.map((f) => ({ name: f.split('/').pop(), path: f, artist: '' })), status: 'new', updatedAt: at('2026-12-11'),
      links: await Promise.all(linked.map(async (x) => ({ _id: new mongoose.Types.ObjectId(), url: linkTo(x), source: 'dropbox', kind: 'folder', provider: 'dropbox', folderPath: x === old ? '' : x, assetId: await asset(x) }))),
    });
  };
  await footage(B.amina, '2026-12-10', p(o1), [], [p(`${o1}/Photo 1.jpg`), p(`${o1}/Video 1.mov`)]);
  await footage(B.two, '2026-12-12', p('2026-12/2026-12-12 · BK-3 · Fathima · Bridal'), [], [p('2026-12/2026-12-12 · BK-3 · Fathima · Bridal/day12.mp4')]);
  await footage(B.two, '2026-12-13', p('2026-12/2026-12-13 · BK-3 · Fathima · Bridal'), [], []);
  const rf = (a, name, path, id) => ({ _id: new mongoose.Types.ObjectId(), employeeId: a, artist: name, path: p(path), fileRequestId: id });
  await footage(B.later, '2026-12-27', '', [rf(bina, 'Bina', '2026-12/Bina/2026-12-27 · Sana · BK-4/2026-12-27', 'fr-27')], []);
  await footage(B.later, '2026-12-28', '', [rf(bina, 'Bina', '2026-12/Bina/2026-12-27 · Sana · BK-4/2026-12-28', 'fr-28')], []);
  await footage(B.both, '2026-12-28', p('2026-12/2026-12-28 · BK-5 · Rida · Bridal'), [rf(anagha, 'Anagha S (old)', '2026-12/Anagha/2026-12-28 · Rida · BK-5', 'fr-rida')], []);
  await ClientMedia.collection.insertOne({ bookingId: B.amina, folderPath: p(`${o1}/From the client`), fileRequestId: 'fr-client', url: 'https://www.dropbox.com/request/fr-client', files: [{ path: p(`${o1}/From the client/hers.jpg`), name: 'hers.jpg' }] });
  await ClientMedia.collection.insertOne({ bookingId: B.two, folderPath: p('2026-12/2026-12-12 · BK-3 · Fathima · Bridal/From the client'), fileRequestId: 'fr-client2', files: [] });
  const reel = p(`${o1}/Edited/Reel.mp4`);
  await Item.collection.insertOne({ bookingId: B.amina, origin: 'upload', dropboxPath: reel, link: linkTo(reel), fileName: 'Reel.mp4', raw: [{ path: p(`${o1}/Video 1.mov`), name: 'Video 1.mov' }], versions: [{ version: 1, dropboxPath: reel, link: linkTo(reel) }] });
  await WorkEdit.collection.insertOne({ bookingId: B.amina, title: 'Reel 1', versions: [{ url: linkTo(reel), dropboxPath: reel }] });
  state = { tree: names(), db: await dump() };
};
const names = () => [...tree.values()].filter((n) => n.tag === 'file').map((n) => n.path.slice(T.length + 1)).sort();
const folders = () => [...tree.values()].filter((n) => n.tag === 'folder').map((n) => n.path.slice(T.length + 1));
const dump = async () => JSON.stringify(await Promise.all([WorkFootage, ClientMedia, Item, WorkEdit].map((M) => M.collection.find({}, { projection: { 'links.url': 0 } }).sort({ _id: 1 }).toArray())));
/** Every path the CRM remembers is a real one. */
const allPathsReal = async () => {
  const saved = [...(await dump()).matchAll(/"(\/Team N Works\/[^"]+)"/g)].map((m) => m[1]);
  assert.ok(saved.length > 15);
  assert.deepEqual(saved.filter((p) => !tree.has(key(p))), [], 'saved paths that lead nowhere');
};
const journal = (lines = []) => {
  const out = [...lines];
  return Object.assign(R.journalOf(lines, (l) => out.push(JSON.parse(JSON.stringify(l)))), { lines: out });
};
const NEW = [
  'Anagha/December 2026/Amina K 10 Dec 26/Edited/Reel.mp4', 'Anagha/December 2026/Amina K 10 Dec 26/From the client/hers.jpg', 'Anagha/December 2026/Amina K 10 Dec 26/Photo 1.jpg', 'Anagha/December 2026/Amina K 10 Dec 26/Video 1.mov',
  'Anagha/December 2026/amina k 10 Dec 26 (2)/clip.mp4',
  'Anagha/December 2026/Fathima 12 Dec 26/12 Dec 26/day12.mp4', 'Anagha/December 2026/Fathima 12 Dec 26/13 Dec 26/day13.mp4', 'Anagha/December 2026/Fathima 12 Dec 26/From the client/f.jpg',
  'Anagha/December 2026/Rida 28 Dec 26/a.mp4', 'Anagha/December 2026/Rida 28 Dec 26/b.mp4', 'Anagha/December 2026/Rida 28 Dec 26/b (1).mp4',
  'Bina/December 2026/Sana 27 Dec 26/27 Dec 26/s1.mp4',
  'Not assigned/December 2026/Hiba 20 Dec 26/h.mp4',
  '2026-12/2026-12-05 · BK-999 · Gone · Bridal/x.mp4', 'Shoots/2026-12/2026-12-20 · SH-0001 · Look/01 Raw/r.mp4', 'Stories/2026-12/Story 1.mp4',
].sort();

await check('the preview lists every old and new name and what is left alone — and changes nothing', async () => {
  await seed();
  const plan = await R.planRename();
  const list = plan.moves.map((m) => `${R.shown(m.from)} → ${R.shown(m.to)}`);
  assert.ok(list.includes('2026-12/2026-12-10 · BK-1 · Amina K · Bridal → Anagha/December 2026/Amina K 10 Dec 26'), list.join('\n'));
  assert.ok(list.includes('2026-12/2026-12-10 · BK-2 · amina k · Bridal → Anagha/December 2026/amina k 10 Dec 26 (2)'), 'the other bride of the name');
  assert.deepEqual(plan.left.map((l) => [R.shown(l.path), l.why]), [['2026-12/2026-12-05 · BK-999 · Gone · Bridal', 'no booking found for it']]);
  assert.deepEqual(plan.others.sort(), ['Shoots', 'Stories']);
  assert.deepEqual([names(), await dump()], [state.tree, state.db]);
  // Dropbox listing the folders in another order changes nothing: the rename does what the preview showed
  tree = new Map([...tree].reverse());
  assert.deepEqual((await R.planRename()).moves, plan.moves);
  assert.deepEqual([...new Set(calls)].sort(), ['files/get_metadata', 'files/list_folder'], 'Dropbox was only read');
});
await check('renamed: every file is in Artist → Month → Bride, none lost; every path the CRM remembers follows; old empty folders are gone', async () => {
  faults.slow = 0;
  const plan = await R.planRename();
  const r = await R.applyRename(plan, journal());
  assert.deepEqual([r.stopped, r.problems, r.done], ['', [], plan.moves.length]);
  assert.deepEqual(names(), NEW);
  await allPathsReal();
  assert.deepEqual(folders().filter((f) => f.startsWith('2026-12')).sort(), ['2026-12', '2026-12/2026-12-05 · BK-999 · Gone · Bridal'], 'only the one left alone');
  assert.ok(folders().includes('Bina/December 2026/Sana 27 Dec 26/28 Dec 26'), 'an empty folder waiting for its files is kept');
});
await check('the links Marketing and the gallery open still open; the upload pages put their files in the new folders', async () => {
  const reel = await Item.findOne({}).lean();
  assert.equal(links.get(reel.link), tree.get(key(reel.dropboxPath)).id);
  for (const rec of await WorkFootage.find({}).lean()) {
    for (const l of rec.links) {
      const path = l.folderPath || rec.folderPath;
      assert.equal(links.get(l.url), tree.get(key(path)).id, `${path}: the link opens this folder`);
      assert.equal((await Asset.findById(l.assetId).lean()).url, l.url, "Marketing's raw asset too");
    }
  }
  assert.equal(pages.get('fr-client'), `${T}/Anagha/December 2026/Amina K 10 Dec 26/From the client`);
  assert.equal(pages.get('fr-client2'), `${T}/Anagha/December 2026/Fathima 12 Dec 26/From the client`);
  assert.deepEqual([pages.get('fr-27'), pages.get('fr-28')], [27, 28].map((d) => `${T}/Bina/December 2026/Sana 27 Dec 26/${d} Dec 26`));
  assert.equal(pages.get('fr-rida'), `${T}/Anagha/December 2026/Rida 28 Dec 26`);
});
await check('new uploads go into the renamed folders, not beside them; run again: nothing to do', async () => {
  const b = await Booking.findById(B.amina).lean();
  assert.equal((await workFolderOf(b, '2026-12-10')).path, `${T}/Anagha/December 2026/Amina K 10 Dec 26/Raw`);
  assert.equal((await workFolderOf(await Booking.findById(B.twin).lean(), '2026-12-10')).path, `${T}/Anagha/December 2026/amina k 10 Dec 26 (2)/Raw`);
  assert.equal((await workFolderOf(await Booking.findById(B.two).lean(), '2026-12-13')).path, `${T}/Anagha/December 2026/Fathima 12 Dec 26/Raw/13 Dec 26`);
  assert.deepEqual((await R.planRename()).moves, []);
});
await check('undo puts everything back as it was: the files, the folders, what the CRM remembers and the upload pages', async () => {
  await seed();
  const j = journal();
  await R.applyRename(await R.planRename(), j);
  const problems = [];
  // from the journal's file alone, as another run would
  await R.undoRename(journal(j.lines), { problems });
  assert.deepEqual(problems, []);
  assert.deepEqual(names(), state.tree);
  assert.equal(await dump(), state.db);
  assert.deepEqual(folders().filter((f) => /^(Anagha|Bina|Not assigned)/.test(f)), [], 'no new folder left behind');
  assert.equal(pages.get('fr-client'), `${T}/2026-12/2026-12-10 · BK-1 · Amina K · Bridal/From the client`);
  for (const rec of await WorkFootage.find({}).lean()) for (const l of rec.links) assert.equal(links.get(l.url), tree.get(key(l.folderPath || rec.folderPath)).id);
});
await check('should links stop opening after a move: that folder goes back at once and the job stops', async () => {
  await seed();
  faults.breakLinks = true;
  const r = await R.applyRename(await R.planRename(), journal());
  assert.match(r.stopped, /stopped opening after the move, so it was put back/);
  assert.equal(r.done, 0);
  assert.deepEqual(names(), state.tree);
  assert.equal(await dump(), state.db);
});
await check('cut short between Dropbox and the CRM: the next run finishes it and goes on; Dropbox asking to slow down is waited for', async () => {
  await seed();
  const j = journal();
  // the first move reaches Dropbox, and the run ends before its answer
  const real = api['files/move_v2'];
  api['files/move_v2'] = (b) => (real(b), { status: 401 });
  await assert.rejects(R.applyRename(await R.planRename(), j), /refused/);
  api['files/move_v2'] = real;
  const next = journal(j.lines);
  assert.equal(await R.finishCutShort(next), 1);
  faults.slow = 1;
  const r = await R.applyRename(await R.planRename(), next);
  assert.deepEqual([r.stopped, r.problems], ['', []]);
  assert.deepEqual(names(), NEW);
  await allPathsReal();
});

await check('the command itself: a preview by default, --apply renames, --undo puts back (its own process, the stand-in over HTTP)', async () => {
  await seed();
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const r = api[req.url.replace('/2/', '')](JSON.parse(body));
      res.writeHead(r.error_summary ? 409 : 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(r));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  // an empty folder to run in: no .env is read, so it can only reach the two addresses given here
  const cwd = mkdtempSync(join(tmpdir(), 'dbx-rename-'));
  const FILE = join(cwd, 'journal.jsonl');
  const env = { PATH: process.env.PATH, MONGO_URI: 'mongodb://127.0.0.1:27099/dropbox_rename_e2e', DROPBOX_ACCESS_TOKEN: 'test-token', DROPBOX_API_URL: `http://127.0.0.1:${server.address().port}`, DROPBOX_CONTENT_URL: 'http://127.0.0.1:9', DROPBOX_ROOT: T, DROPBOX_RENAME_JOURNAL: FILE, DROPBOX_RENAME_PAUSE_MS: '1' };
  const run = (...args) => new Promise((r) => execFile(process.execPath, [fileURLToPath(new URL('scripts/renameDropboxFolders.mjs', root)), ...args], { cwd, env, timeout: 30000 }, (e, out, err) => r({ code: e?.code ?? 0, out: out + err })));
  try {
    const look = await run();
    assert.equal(look.code, 0, look.out);
    assert.match(look.out, /PREVIEW \(nothing is changed\)/);
    assert.match(look.out, /2026-12\/2026-12-10 · BK-1 · Amina K · Bridal\n +→ +Anagha\/December 2026\/Amina K 10 Dec 26\n/);
    assert.match(look.out, /BK-999 · Gone · Bridal — no booking found for it/);
    assert.deepEqual([names(), await dump(), existsSync(FILE)], [state.tree, state.db, false]);
    const go = await run('--apply');
    assert.equal(go.code, 0, go.out);
    assert.match(go.out, /✔ Done\./);
    assert.deepEqual(names(), NEW);
    await allPathsReal();
    assert.match((await run()).out, /Folders to rename: 0/);
    const back = await run('--undo');
    assert.equal(back.code, 0, back.out);
    assert.deepEqual([names(), await dump()], [state.tree, state.db]);
    // …and it can be done again after an undo
    assert.equal((await run('--apply')).code, 0);
    assert.deepEqual(names(), NEW);
  } finally {
    server.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

assert.equal(process.env.CLOUDINARY_API_SECRET, '', 'SAFETY: config/cloudinary.js must not have been loaded');
console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) console.log('FAILED:', failures.join(' | '));
await mongoose.disconnect();
process.exit(failures.length ? 1 : 0);
