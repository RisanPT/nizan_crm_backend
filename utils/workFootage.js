// Footage from a work (a booking's work day): the artists who worked it put the videos in Dropbox, in a folder named after the work, and
// the link reaches the CRM — Marketing's Creative Portfolio gets it as raw footage, ready to hand to an editor. Pure —
// tests/workFootage.test.js; the records are kept by controllers/workFootageController.js (models/WorkFootage.js).

const lc = (v) => String(v ?? '').trim().toLowerCase();

/** Characters Dropbox does not allow in a name, and runs of space. */
const BAD = /[\\/:*?"<>|\u0000-\u001f]/g;

/** [s] as a Dropbox name: no character Dropbox refuses, one space at a time, at most [max] characters, no trailing dot or space. */
export const cleanName = (s, max = 80) =>
  String(s ?? '')
    .replace(BAD, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .replace(/[.\s]+$/, '');

const rootOf = (root) => String(root || '/Team N Works').replace(/\/+$/, '');

/** A shoot's own folder (utils/shootFolder.js): "/Team N Works/Shoots/2026-12/2026-12-20 · SH-0042 · Model lookbook". */
export const ownShootFolderName = (day, code, title) => cleanName([day, code, cleanName(title, 70) || 'Shoot'].filter(Boolean).join(' · '), 120);
export const ownShootFolderPath = (root, day, code, title) => `${rootOf(root)}/Shoots/${String(day ?? '').slice(0, 7)}/${ownShootFolderName(day, code, title)}`;

/**
 * A Marketing shoot's makeup booking (made by the shoot's Makeup part, named "SH-0042 · Title") has no folder of its own: its artists'
 * footage and edits go in the SHOOT's folder — one shoot, one folder (user 2026-12-18). → { code, title } from its name, or null.
 * (services/shootDropbox.js workFolderOf reads the shoot's own saved folder; this is the same folder worked out from the booking.)
 */
export const shootOfMakeupBooking = (booking) => {
  if (lc(booking?.workType) !== 'marketing_shoot' || !booking?.shootId) return null;
  const name = String(booking?.customerName ?? '').trim();
  const m = /^(SH-\d+)\s*·\s*(.*)$/.exec(name);
  return m ? { code: m[1], title: m[2] } : { code: '', title: name };
};

/**
 * The folder a work's footage goes in — the same for everyone, so the team always knows where to look:
 * "2026-11-18 · BK-1234 · Amina K · Bridal Makeup". At most 120 characters; no character Dropbox refuses; no trailing dot or space.
 * A Marketing shoot's makeup booking: its shoot's folder ("2026-12-16 · SH-0001 · Saree editorial").
 */
export const footageFolderName = (booking, day) => {
  const shoot = shootOfMakeupBooking(booking);
  if (shoot) return ownShootFolderName(day, shoot.code, shoot.title);
  const parts = [day, booking?.bookingNumber, booking?.customerName, booking?.service]
    .map((p) => String(p ?? '').replace(BAD, '-').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  return parts.join(' · ').slice(0, 120).replace(/[.\s]+$/, '') || 'Work';
};

/** The full Dropbox path of a work's folder under [root] ("/Team N Works"), filed by month: "/Team N Works/2026-11/…". A Marketing shoot's
 *  makeup booking: its shoot's folder, "/Team N Works/Shoots/2026-12/…". */
export const footageFolderPath = (root, booking, day) => {
  const shoot = shootOfMakeupBooking(booking);
  if (shoot) return ownShootFolderPath(root, day, shoot.code, shoot.title);
  return `${rootOf(root)}/${String(day).slice(0, 7)}/${footageFolderName(booking, day)}`;
};

// ── Month → Artist → Bride (2026-12-23, the user) ─────────────────────────────────────────────────────────────────────────────
// From now on each artist's files of a work go in HER folder of the month, in a folder named after the bride:
//   "/Team N Works/2026-12/Anagha/2026-12-27 · Amina K · 2610229918"
// Several artists on a work: each uploads into the bride's folder under her own name. The work's MAIN folder (the bride's own photos,
// the Creative Director's finished files, a shoot linked to the work) is the LEAD artist's. A bride with several work days in that month
// has one folder, with a folder per day in it (".../2026-12-28"), so each day's footage stays apart. Folders made before stay where they
// are (WorkFootage.folderPath) and are still read; a Marketing shoot's makeup booking still uses its shoot's folder.

/** The folder of an artist with no name (nobody assigned yet). */
export const NO_ARTIST_FOLDER = 'Not assigned';

/** The bride's folder name: "2026-12-27 · Amina K · 2610229918" (her first work day in that month · name · booking). */
export const brideFolderName = (booking, firstDay) =>
  cleanName([firstDay, booking?.customerName, booking?.bookingNumber].map((p) => cleanName(p, 60)).filter(Boolean).join(' · '), 120) || 'Work';

/**
 * Where [artistName]'s files of [day] of [booking] go: "<root>/<YYYY-MM>/<artist>/<bride folder>[/<day>]". [days] = the booking's work
 * days (a folder per day when it has more than one in that month). A Marketing shoot's makeup booking: its shoot's folder.
 */
export const artistFolderPath = (root, booking, day, artistName, days = []) => {
  const shoot = shootOfMakeupBooking(booking);
  if (shoot) return ownShootFolderPath(root, day, shoot.code, shoot.title);
  const d = String(day ?? '');
  const month = d.slice(0, 7);
  const inMonth = [...new Set([...(days ?? []).map(String), d].filter((x) => x.slice(0, 7) === month))].sort();
  const bride = `${rootOf(root)}/${month}/${cleanName(artistName, 60) || NO_ARTIST_FOLDER}/${brideFolderName(booking, inMonth[0])}`;
  return inMonth.length > 1 ? `${bride}/${d}` : bride;
};

/** A folder as people read it: its path under [root] ("2026-12/Anagha/2026-12-27 · Amina K · 2610229918"). */
export const folderLabel = (path, root) => {
  const p = String(path ?? '');
  const r = `${rootOf(root)}/`;
  return p.startsWith(r) ? p.slice(r.length) : p.split('/').filter(Boolean).slice(-3).join('/');
};

/**
 * What a pasted link is: { ok, url, provider: 'dropbox' | 'drive', kind: 'folder' | 'file' } — or why it is refused. Dropbox (and, for a
 * team that keeps some footage in Google Drive, a Drive link) only: footage is never a link to anywhere else.
 */
export const footageLinkInfo = (raw) => {
  const s = String(raw ?? '').trim();
  let u;
  try {
    u = new URL(s);
  } catch {
    return { ok: false, message: 'Paste the Dropbox link of the uploaded video or folder (it starts with https://www.dropbox.com/).' };
  }
  if (u.protocol !== 'https:') return { ok: false, message: 'The link must start with https://.' };
  const host = lc(u.hostname);
  const path = u.pathname;
  if (host === 'dropbox.com' || host === 'www.dropbox.com' || host === 'db.tt') {
    const folder = /^\/(scl\/fo|sh)\//.test(path) || /^\/home\//.test(path);
    const file = /^\/(scl\/fi|s)\//.test(path);
    if (!folder && !file) return { ok: false, message: 'That Dropbox link does not point to a file or a folder. Use Share → Copy link in Dropbox.' };
    return { ok: true, url: s, provider: 'dropbox', kind: folder ? 'folder' : 'file' };
  }
  if (host === 'drive.google.com') {
    const folder = /\/folders\//.test(path);
    return { ok: true, url: s, provider: 'drive', kind: folder ? 'folder' : 'file' };
  }
  return { ok: false, message: 'Only Dropbox (or Google Drive) links are taken for footage.' };
};

/** The same link twice (Dropbox adds ?dl=0 or a share-tracking query): compared without the query. */
export const sameFootageLink = (a, b) => {
  const strip = (x) => String(x ?? '').trim().replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase();
  return strip(a) === strip(b);
};

export const FOOTAGE_STATUSES = ['new', 'in_edit', 'edited'];

/** Where a work's footage stands: nothing yet (waiting), new (arrived, nobody editing), in_edit, edited. */
export const footageState = (rec) => {
  if (!rec || (!(rec.links ?? []).length && !(rec.files ?? []).length)) return 'waiting';
  return FOOTAGE_STATUSES.includes(rec.status) ? rec.status : 'new';
};

/**
 * Is footage expected from this work day and not in yet? A work that needs content (the booking asks for it, or a shoot covers it),
 * whose day has come (today counts — it is uploaded once the work is done), with nothing uploaded.
 */
export const footageDue = ({ needsContent, day, today, rec }) => !!needsContent && !!day && day <= today && footageState(rec) === 'waiting';

/** A size in words: "820 MB", "2.4 GB"; '' when unknown. */
export const sizeLabel = (bytes) => {
  const b = Number(bytes);
  if (!Number.isFinite(b) || b <= 0) return '';
  if (b < 1024 ** 3) return `${Math.max(1, Math.round(b / 1024 ** 2))} MB`;
  return `${(b / 1024 ** 3).toFixed(1)} GB`;
};

/** The files of a Dropbox listing that are footage (videos and pictures), newest first, with their total size. */
export const footageFiles = (entries) => {
  const files = (entries ?? [])
    .filter((e) => (e['.tag'] ?? e.tag) === 'file')
    .map((e) => ({ name: e.name, path: e.path_display ?? e.path_lower ?? '', size: Number(e.size) || 0, modifiedAt: e.client_modified ?? e.server_modified ?? null }))
    .sort((a, b) => String(b.modifiedAt ?? '').localeCompare(String(a.modifiedAt ?? '')));
  return { files, totalBytes: files.reduce((t, f) => t + f.size, 0) };
};
