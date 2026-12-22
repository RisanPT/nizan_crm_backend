// IS DROPBOX CONNECTED ON THIS SERVER? — a check that changes nothing (2026-12-18). Run it on the server, from the backend folder:
//
//   node scripts/dropboxCheck.mjs           reads only: the key, whose Dropbox, the works folder, permissions, space
//   node scripts/dropboxCheck.mjs --write   also a full round trip in a throw-away folder "<root>/_CRM check …": makes it, puts a small
//                                           file in it, reads it back, makes an upload page and a link, then removes all of them
//                                           (the folder goes to Dropbox's deleted files)
//
// It uses the same DROPBOX_ lines of backend/.env and the same Dropbox code (services/dropbox.js) as the server. No key or token is ever
// printed. It checks the .env on disk: the running backend reads .env only when it starts, so restart it after changing those lines.
//
// DROPBOX_CHECK_ENV points at another .env, for a test only.

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const envPath = process.env.DROPBOX_CHECK_ENV || fileURLToPath(new URL('../.env', import.meta.url));
const write = process.argv.includes('--write');
const KEYS = ['DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN', 'DROPBOX_ACCESS_TOKEN', 'DROPBOX_ROOT'];
const NEEDED = ['files.metadata.read', 'files.content.read', 'files.content.write', 'file_requests.write', 'sharing.read', 'sharing.write'];

const ok = (s) => console.log(`  ✔ ${s}`);
const warn = (s) => console.log(`  ! ${s}`);
const problems = [];
const fail = (s) => {
  console.log(`  ✖ ${s}`);
  problems.push(s);
};
const gb = (n) => `${(n / 1024 ** 3).toFixed(1)} GB`;

// only the DROPBOX_ lines are read, and they win over the shell — as the server's dotenv.config({ override: true }) does
const fileText = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
for (const line of fileText.split(/\r?\n/)) {
  const m = /^\s*(DROPBOX_[A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
  if (m) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2').trim();
}
const D = await import('../services/dropbox.js');
const has = (k) => !!String(process.env[k] ?? '').trim();
const root = D.dropboxRoot();

console.log('\nDropbox on this server\n──────────────────────');
console.log(`1. Settings in ${envPath}`);
if (!fileText) fail('There is no .env file here — run this from the backend folder on the server.');
else console.log(`  .env last changed ${fs.statSync(envPath).mtime.toLocaleString()} — if the backend was last started before that, restart it.`);
for (const k of KEYS) console.log(`  ${has(k) ? '✔' : '·'} ${k} ${has(k) ? 'is set' : 'is not set'}`);

if (!D.dropboxEnabled()) {
  fail('Dropbox is NOT connected: the server needs DROPBOX_APP_KEY, DROPBOX_APP_SECRET and DROPBOX_REFRESH_TOKEN (run "node scripts/dropboxConnect.mjs", then restart).');
  console.log('\n✖ NOT CONNECTED — the CRM uses pasted links only.\n');
  process.exit(1);
}

// the permissions the key carries (Dropbox says them when the token is renewed; a quick-trial DROPBOX_ACCESS_TOKEN cannot be asked)
let granted = [];
if (!has('DROPBOX_ACCESS_TOKEN')) {
  try {
    const res = await fetch(process.env.DROPBOX_TOKEN_URL || 'https://api.dropbox.com/oauth2/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: process.env.DROPBOX_REFRESH_TOKEN, client_id: process.env.DROPBOX_APP_KEY, client_secret: process.env.DROPBOX_APP_SECRET }).toString(),
    });
    const b = await res.json().catch(() => ({}));
    granted = String(b.scope ?? '').split(/\s+/).filter(Boolean);
  } catch {
    // the next step says it when Dropbox cannot be reached
  }
}

console.log('\n2. The key');
try {
  const me = await D.dropboxRpc('users/get_current_account', null);
  if (me.error) warn(`Dropbox did not say whose account it is (${me.error_summary}) — the key itself works.`);
  else ok(`Works — the Dropbox of ${me.name?.display_name ?? '?'}${me.email ? ` (${me.email})` : ''}. It must be the company / Marketing Dropbox.`);
} catch (e) {
  if (e?.code === 'scope') warn('Works, but it may not read whose account it is (account_info.read) — not needed by the CRM.');
  else {
    fail(e?.message ?? String(e));
    console.log('\n✖ NOT CONNECTED — the key does not work. Run "node scripts/dropboxConnect.mjs" again, then restart the backend.\n');
    process.exit(1);
  }
}

console.log('\n3. Permissions');
if (granted.length) {
  const missing = NEEDED.filter((s) => !granted.includes(s));
  if (missing.length) fail(`The key is missing: ${missing.join(', ')}. Dropbox App Console → the app → Permissions: tick them, Submit, then run "node scripts/dropboxConnect.mjs" again.`);
  else ok(`All ${NEEDED.length} the CRM uses: ${NEEDED.join(', ')}.`);
} else {
  warn(`Dropbox did not list them here; reading is tested below${write ? ', writing too' : ' — add --write to test writing as well'}.`);
}

/** One step; a missing permission or another refusal is a problem, not a crash. */
const step = async (label, fn) => {
  try {
    return await fn();
  } catch (e) {
    fail(`${label}: ${e?.message ?? e}`);
    return undefined;
  }
};

console.log(`\n4. The works folder "${root}"`);
await step('Reading the folder', async () => {
  const meta = await D.dropboxRpc('files/get_metadata', { path: root });
  if (meta.error) {
    if (/not_found/.test(meta.error_summary ?? '')) warn('Not made yet — the CRM makes it with the first upload or shoot.');
    else fail(`Dropbox could not read it (${meta.error_summary}).`);
    return;
  }
  const entries = await D.listFolder(root);
  const folders = entries.filter((x) => x['.tag'] === 'folder').map((x) => x.name);
  ok(`It is there: ${folders.length} folder(s)${folders.length ? ` — ${folders.slice(0, 12).join(', ')}${folders.length > 12 ? ', …' : ''}` : ''}, ${entries.length - folders.length} file(s) at the top.`);
});
await step('Reading shared links (sharing.read)', async () => {
  const r = await D.dropboxRpc('sharing/list_shared_links', {});
  if (r.error) fail(`Dropbox refused to list shared links (${r.error_summary}).`);
  else ok('Shared links can be read — artists\' pasted folder links play in the CRM.');
});

console.log('\n5. Space');
await step('Reading the space', async () => {
  const s = await D.spaceUsage().catch((e) => {
    if (e?.code !== 'scope') throw e;
    return null;
  });
  if (!s) return warn('The key may not read the space (account_info.read) — not needed by the CRM; see it on dropbox.com.');
  if (!s.allocatedBytes) return ok(`${gb(s.usedBytes)} used.`);
  const free = s.allocatedBytes - s.usedBytes;
  const line = `${gb(s.usedBytes)} used of ${gb(s.allocatedBytes)} — ${gb(free)} free.`;
  if (free < 50 * 1024 ** 3) warn(`${line} Raw shoot video needs room: under 50 GB is left.`);
  else ok(line);
});

if (write) {
  console.log('\n6. Writing (a throw-away folder, removed at the end)');
  const dir = `${root}/_CRM check ${new Date().toISOString().replace(/[:.]/g, '-')}`;
  let made = false;
  await step('Making a folder (files.content.write)', async () => {
    await D.ensureFolder(dir);
    made = true;
    ok(`Made "${dir}".`);
  });
  if (made) {
    const file = await step('Putting a file in it', async () => {
      const f = await D.uploadFile(`${dir}/check.txt`, Buffer.from('Team N CRM — Dropbox check. Safe to delete.\n'));
      ok('A small file went in.');
      return f.path;
    });
    if (file) {
      await step('Reading it back (files.content.read)', async () => {
        if (await D.temporaryLink(file)) ok('It can be read back — videos play from Dropbox.');
        else fail('Dropbox gave no link to read the file back.');
      });
    }
    await step('Making an upload page (file_requests.write)', async () => {
      const req = await D.createFileRequest(dir, 'CRM check — safe to delete');
      ok('An upload page can be made — artists and the crew upload without a Dropbox login.');
      await D.dropboxRpc('file_requests/update', { id: req.id, open: false });
      const del = await D.dropboxRpc('file_requests/delete', { ids: [req.id] });
      if (del.error) warn(`The test upload page was closed but not deleted (${del.error_summary}) — it takes no files.`);
    });
    await step('Making a link (sharing.write)', async () => {
      const url = await D.sharedLinkFor(dir);
      ok('A link can be made — Marketing gets folder links without anyone typing them.');
      await D.revokeSharedLink(url);
    });
    await step('Removing the test folder', async () => {
      const r = await D.dropboxRpc('files/delete_v2', { path: dir });
      if (r.error) warn(`The test folder could not be removed (${r.error_summary}) — delete "${dir}" in Dropbox.`);
      else ok('The test folder is removed.');
    });
  }
}

if (problems.length) {
  console.log(`\n✖ CONNECTED, BUT ${problems.length} PROBLEM(S) above — fix them and run this again.\n`);
  process.exit(1);
}
console.log(`\n✔ CONNECTED${write ? ' — reading and writing both work' : ' — reading works (add --write to test writing too)'}.`);
console.log('  If the CRM still says "Dropbox is not connected", restart the backend: it reads .env only when it starts.\n');
