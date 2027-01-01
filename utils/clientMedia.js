// The bride's own photos and videos of her day, sent through a Dropbox upload link (models/ClientMedia.js). Pure — tests/clientMedia.test.js.
import { folderMediaOf, showableInApp } from './dropboxFolder.js';
import { artistFolderPath, PART_FOLDERS, sizeLabel } from './workFootage.js';

/** The folder inside the bride's folder that her files go into ("From the client" until 2027-01-01). */
export const CLIENT_FOLDER = PART_FOLDERS.client;
export const OLD_CLIENT_FOLDER = 'From the client';

/** At most this many files are kept in the list (a folder can hold more; the newest are kept). */
export const MAX_CLIENT_FILES = 500;

/**
 * Her files' folder: in the lead artist's folder of the bride (Artist → Month → Bride) — the bride's folder itself, never one
 * of its day subfolders (her photos are of the whole booking): "<root>/<lead>/<December 2027>/<bride 10 Dec 27>/Client uploads"
 * ([lead] = the lead's name; [nth]: utils/workFootage.js brideFolderName). The footage sync never reads subfolders. A link made before keeps its folder (ClientMedia.folderPath).
 */
export const clientFolderPath = (root, booking, firstDay, lead = '', { nth = 1 } = {}) => artistFolderPath(root, booking, firstDay, lead, [], { nth, part: 'client' });

/** The upload page's title, as she sees it on Dropbox's page. */
export const uploadPageTitle = (booking) => {
  const name = String(booking?.customerName ?? '').trim();
  return `Team N Makeovers · ${name ? `${name}'s ` : 'your '}photos & videos`.slice(0, 140);
};

/** Dropbox folder entries → her files (files only, newest first, at most MAX_CLIENT_FILES). */
export const filesOf = (entries) =>
  (entries ?? [])
    .filter((e) => e?.['.tag'] === 'file')
    .map((e) => ({
      path: String(e.path_display ?? e.path_lower ?? ''),
      name: String(e.name ?? ''),
      size: Number(e.size) || 0,
      kind: folderMediaOf(e.name),
      at: e.server_modified ? new Date(e.server_modified) : e.client_modified ? new Date(e.client_modified) : null,
    }))
    .filter((f) => f.path && f.name)
    .sort((a, b) => (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0) || a.name.localeCompare(b.name))
    .slice(0, MAX_CLIENT_FILES);

/** How many photos / videos / other files in [files]. */
export const countKinds = (files) => ({
  photos: (files ?? []).filter((f) => f.kind === 'picture').length,
  videos: (files ?? []).filter((f) => f.kind === 'video').length,
  other: (files ?? []).filter((f) => f.kind !== 'picture' && f.kind !== 'video').length,
});

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** "5 photos and 2 videos" / "1 file". */
export const kindsText = ({ photos = 0, videos = 0, other = 0 }) => {
  const parts = [photos ? plural(photos, 'photo', 'photos') : '', videos ? plural(videos, 'video', 'videos') : '', other ? plural(other, 'other file', 'other files') : ''].filter(Boolean);
  if (!parts.length) return 'nothing';
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
};

/**
 * The files Marketing has not been told about: the newest ones, beyond [told] (how many it was told about before). A file taken out
 * of the folder only lowers the count — nobody is told twice.
 */
export const newSince = (files, told) => (files.length > (Number(told) || 0) ? files.slice(0, files.length - (Number(told) || 0)) : []);

/** What Marketing is told when her files come in. [consent] = the booking's "OK to post" state ('yes' | 'no' | 'unknown'). */
export const receivedNotice = ({ booking, fresh, consent = 'unknown' }) => {
  const who = String(booking?.customerName ?? '').trim() || 'A client';
  const bk = booking?.bookingNumber ? ` (#${booking.bookingNumber})` : '';
  const ok = consent === 'yes' ? 'She said yes to posting.' : consent === 'no' ? 'She said NO to posting — keep them inside.' : 'Nobody has asked her about posting yet.';
  return {
    title: 'Photos and videos from a client',
    body: `${who}${bk} sent ${kindsText(countKinds(fresh))}. ${ok}`,
  };
};

/** One file as the app shows it — never its Dropbox path (it is opened by its name). */
export const fileView = (f) => ({
  name: f.name,
  size: f.size,
  sizeLabel: sizeLabel(f.size),
  kind: f.kind,
  at: f.at ?? null,
  // a video the app plays / a picture it shows; the rest (HEIC, camera RAW, …) are downloaded
  showable: showableInApp(f.name),
});
