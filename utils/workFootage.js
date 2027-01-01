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

// ── Artist → Month → Bride (2026-12-28, the user; Month → Artist → Bride from 2026-12-23) ────────────────────────────────────────
// Each artist has ONE folder; in it a folder per month, and in that a folder per bride, named after her and her day:
//   "/Team N Works/Anagha/December 2027/Amina K 10 Dec 27"
// Several artists on a work: each uploads into the bride's folder under her own name. The work's MAIN folder (the bride's own photos,
// the Creative Director's finished files, a shoot linked to the work) is the LEAD artist's. A bride with several work days in that month
// has one folder (her first day's); each day's footage stays apart in it (".../Raw/11 Dec 27"). Two brides of one
// name, artist and day would share a folder: the second one's is "… (2)" (services/shootDropbox.js workFolderOf).
// In the bride's folder (2027-01-01, the user): "Raw" (the artists' files), "Edited" (finished ones) and "Client uploads" (what she sent
// herself) — each made by its first file, never empty. With several work days in the month, a folder per day is INSIDE Raw and Edited.
// Folders made before stay where they are and are still used by the works that have them (WorkFootage.folders / folderPath); a Marketing
// shoot's makeup booking still uses its shoot's folder.

/** The three folders of a bride. */
export const PART_FOLDERS = { raw: 'Raw', edited: 'Edited', client: 'Client uploads' };

/** The folder of an artist with no name (nobody assigned yet), and of a work with no day. */
export const NO_ARTIST_FOLDER = 'Not assigned';
const NO_MONTH_FOLDER = 'No date';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "2027-12-10" → "December 2027" (in full: "Dec 27" reads as the 27th of December); '' when [day] is not a day. */
export const monthFolderName = (day) => {
  const m = /^(\d{4})-(0[1-9]|1[0-2])(?!\d)/.exec(String(day ?? ''));
  return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : '';
};

/** "2027-12-10" → "10 Dec 27"; '' when [day] is not a day. */
export const dayFolderName = (day) => {
  const d = /^\d{2}(\d{2})-(0[1-9]|1[0-2])-(\d{2})$/.exec(String(day ?? ''));
  return d ? `${Number(d[3])} ${MONTHS[Number(d[2]) - 1].slice(0, 3)} ${d[1]}` : '';
};

/** A work day's NAME in the CRM (Marketing's assets, notices and tasks), not a folder: "2026-12-27 · Amina K · 2610229918". */
export const workDayName = (booking, day) =>
  cleanName([day, booking?.customerName, booking?.bookingNumber].map((p) => cleanName(p, 60)).filter(Boolean).join(' · '), 120) || 'Work';

/** The bride's folder name: her name and her (first) work day in that month, nothing else — "Amina K 10 Dec 27". [nth] = 2: another
 *  bride of the same name, artist and day has that one already → "Amina K 10 Dec 27 (2)". */
export const brideFolderName = (booking, firstDay, { nth = 1 } = {}) => {
  const bride = cleanName(booking?.customerName, 60) || cleanName(booking?.bookingNumber, 40) || 'Work';
  return [bride, dayFolderName(firstDay), nth > 1 ? `(${nth})` : ''].filter(Boolean).join(' ');
};

// ── the files' names (the user, 2027-01-01: "name new files with the bride's name first") ─────────────────────────────────────

const MAX_FILE_NAME = 180; // Dropbox takes 255
const firstWord = (s) => cleanName(s, 200).split(' ')[0].slice(0, 40);

/** What a file of [booking]'s [day] begins with: "Amina K 10 Dec 27", and whose it is: "Amina K 10 Dec 27 · Sandra" ([artist]: first name). */
export const fileLabel = (booking, day, artist = '') => [brideFolderName(booking, day), firstWord(artist)].filter(Boolean).join(' · ');

/** [name] (a file that has a name of its own) with [label] first; one that begins with the bride's name already stays as it is. */
export const labelledName = (label, name) => {
  const own = String(name ?? '').trim();
  if (!label || own.toLowerCase().startsWith(label.split(' · ')[0].toLowerCase())) return own;
  const ext = /\.[^.\s]{1,8}$/.exec(own)?.[0] ?? '';
  const room = Math.max(10, MAX_FILE_NAME - label.length - 3 - ext.length);
  return `${label} · ${own.slice(0, own.length - ext.length).slice(0, room).trim()}${ext}`;
};

/** The number the next "<label> 3.mp4" gets, whatever its kind, when [names] are in the folder already. */
export const nextFileNumber = (label, names) => {
  const at = `${String(label).toLowerCase()} `;
  return Math.max(0, ...(names ?? []).map((n) => (String(n).toLowerCase().startsWith(at) ? Number(/^(\d{1,6})( \(\d+\))?\.[^.]+$/.exec(String(n).slice(at.length))?.[1] ?? 0) : 0))) + 1;
};

/** Is [name] a photo an artist sent from the app ("<bride> · Sandra 3.jpg"; "Photo …" until 2027-01-01)? [bride] = fileLabel without a name. */
export const isAppPhoto = (name, bride) => {
  const n = String(name ?? '');
  return /^Photo /.test(n) || (n.toLowerCase().startsWith(`${String(bride).toLowerCase()} · `) && /^[^·]+ \d+( \(\d+\))?\.(jpe?g|png|webp|heic|heif)$/i.test(n.slice(String(bride).length + 3)));
};

/** The work days ([days] and [day]) in [day]'s month, first first. */
const daysInMonth = (day, days) => [...new Set([...(days ?? []).map(String), day].filter((x) => x.slice(0, 7) === day.slice(0, 7)))].sort();

/**
 * Where [artistName]'s files of [day] of [booking] go: "<root>/<artist>/<December 2027>/<bride folder>/<Raw | Edited>[/<day>]" for [part]
 * 'raw' / 'edited', ".../Client uploads" for 'client' (of the whole booking: never a day's). [days] = the booking's work days (a folder per
 * day when it has more than one in that month). No [part]: the bride's folder itself ([whole]), or the day's folder straight in it, as it
 * was until 2027-01-01. [nth]: see brideFolderName. A Marketing shoot's makeup booking: its shoot's folder.
 */
export const artistFolderPath = (root, booking, day, artistName, days = [], { nth = 1, whole = false, part = '' } = {}) => {
  const shoot = shootOfMakeupBooking(booking);
  if (shoot) return ownShootFolderPath(root, day, shoot.code, shoot.title);
  const d = String(day ?? '');
  const inMonth = daysInMonth(d, days);
  const month = `${rootOf(root)}/${cleanName(artistName, 60) || NO_ARTIST_FOLDER}/${monthFolderName(d) || NO_MONTH_FOLDER}`;
  const bride = `${month}/${brideFolderName(booking, inMonth[0], { nth })}`;
  if (part === 'client') return `${bride}/${PART_FOLDERS.client}`;
  if (part) return `${bride}/${PART_FOLDERS[part]}${inMonth.length > 1 ? `/${dayFolderName(d)}` : ''}`;
  return inMonth.length > 1 && !whole ? `${bride}/${dayFolderName(d)}` : bride;
};

/**
 * Where the finished files of the raw folder [raw] go: "<bride>/Raw[/11 Dec 27]" → "<bride>/Edited[/11 Dec 27]". A folder of before
 * 2027-01-01, or a shoot's: its own "Edited" folder inside it.
 */
export const editedFolderOf = (raw) => {
  const m = /^(.+)\/Raw(\/\d{1,2} [A-Z][a-z]{2} \d{2})?$/.exec(String(raw ?? ''));
  return m ? `${m[1]}/${PART_FOLDERS.edited}${m[2] ?? ''}` : `${raw}/${PART_FOLDERS.edited}`;
};

/** A folder as people read it: its path under [root] ("Anagha/December 2027/Amina K 10 Dec 27"). */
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
