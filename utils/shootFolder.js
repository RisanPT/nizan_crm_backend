// Where a shoot's files live in the company Dropbox, and what each file is called (2026-12-17, Portfolio automation). Pure.
//
//   /Team N Works/Shoots/2026-12/2026-12-20 · SH-0042 · Model lookbook/        ← a shoot of its own (models, celebrities, brands…)
//   /Team N Works/2026-12/2026-12-20 · BK-1234 · Amina · Bridal/Shoot · SH-0042 · Title/   ← a shoot LINKED to a booking: in the bride's
//                                                                                    work folder, so all of her day is in one place
//       01 Raw/     the crew's camera files (File Request, or the app)
//       02 Edits/   every version of every edit ("Reel 1 v2 · Asha · 2026-12-21.mp4"); a file put here by hand attaches by its name
//       03 Final/   each approved edit, copied by the server ("Reel 1 · Model lookbook.mp4")
//   /Team N Works/Talent Docs/Models/<Name>/   signed releases and agreements — private, never shared
import { artistFolderPath, ownShootFolderPath } from './workFootage.js';

const BAD = /[\\/:*?"<>|\u0000-\u001f]/g;
export const SUB = { raw: '01 Raw', edits: '02 Edits', final: '03 Final' };
export const TALENT_DOCS = 'Talent Docs';
export const TALENT_DOC_KINDS = { model: 'Models', celebrity: 'Celebrities', influencer: 'Influencers', bride: 'Brides', other: 'Others' };
// files the camera / the computer leaves that are not footage
const JUNK = /^(\.ds_store|thumbs\.db|desktop\.ini|\._.*|\.dropbox.*|icon\r?)$/i;

const clean = (s, max = 80) =>
  String(s ?? '')
    .replace(BAD, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .replace(/[.\s]+$/, '');
const rootOf = (root) => String(root || '/Team N Works').replace(/\/+$/, '');

/** SH-0042 */
export const shootCode = (seq) => `SH-${String(Math.max(0, Math.floor(Number(seq) || 0))).padStart(4, '0')}`;

/**
 * The shoot's own folder. [booking] (the work it covers, when linked) puts it inside that work's MAIN folder for the shoot day — the
 * lead artist's folder of the bride (Artist → Month → Bride): [lead] = her name, [days] = the booking's work
 * days, [nth] = which bride of that name, artist and day (utils/workFootage.js brideFolderName).
 */
export const shootFolderPath = (root, shoot, booking = null, { lead = '', days = [], nth = 1 } = {}) => {
  const code = shoot?.code || '';
  const title = clean(shoot?.title, 70) || 'Shoot';
  if (booking) return `${artistFolderPath(rootOf(root), booking, String(shoot.shootDate ?? ''), lead, days, { nth })}/${clean(['Shoot', code, title].filter(Boolean).join(' · '), 110)}`;
  return ownShootFolderPath(root, String(shoot?.shootDate ?? ''), code, shoot?.title);
};

export const subPath = (base, part) => `${base}/${SUB[part]}`;

export const extOf = (name) => {
  const m = /\.([A-Za-z0-9]{1,6})$/.exec(String(name ?? ''));
  return m ? m[1].toLowerCase() : '';
};

/** "Reel 1 v2 · Asha · 2026-12-21.mp4" */
export const editFileName = ({ title, version, editor, day, ext }) =>
  `${clean([`${clean(title, 40)} v${version}`, clean(editor, 30), day].filter(Boolean).join(' · '), 120)}${ext ? `.${ext}` : ''}`;

/** "Reel 1 · Model lookbook.mp4" */
export const finalFileName = ({ title, shootTitle, ext }) => `${clean([clean(title, 40), clean(shootTitle, 60)].filter(Boolean).join(' · '), 110)}${ext ? `.${ext}` : ''}`;

/** A signed release / agreement: "/Team N Works/Talent Docs/Models/Riya K/Release · SH-0042 · 2026-12-18.pdf" */
export const talentDocPath = ({ root, kind, name, label, code, day }) =>
  `${rootOf(root)}/${TALENT_DOCS}/${TALENT_DOC_KINDS[kind] ?? TALENT_DOC_KINDS.other}/${clean(name, 60) || 'Unnamed'}/${clean([label, code, day].filter(Boolean).join(' · '), 100)}.pdf`;

/** Footage, not the computer's own files (hidden files, thumbnails databases…). */
export const isFootageFile = (name) => {
  const n = String(name ?? '').trim();
  return !!n && !JUNK.test(n) && !n.startsWith('.');
};

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The edit a file put in "02 Edits" belongs to, by its name: "Reel 1 v2 · Asha.mp4", "reel1_final.mov" and "REEL 1.mp4" are Reel 1 —
 * never Reel 10. The longest matching title wins ("Reel 12" over "Reel 1"). [edits] = [{ id, title }] → the edit or null.
 */
export const matchEditByName = (fileName, edits = []) => {
  const name = String(fileName ?? '').trim();
  let best = null;
  for (const e of edits) {
    const t = String(e.title ?? '').trim();
    if (!t) continue;
    // "Reel 1" → /^reel[\s_-]*1(?!\d)/i
    const parts = t.split(/\s+/).map(esc);
    const rx = new RegExp(`^${parts.join('[\\s_\\-]*')}(?!\\d)`, 'i');
    if (rx.test(name) && (!best || t.length > String(best.title).length)) best = e;
  }
  return best;
};

/** A Dropbox file link as a direct download (dl=1) — what Dropbox's own save_url fetches. Other links are kept as they are. */
export const directDownloadUrl = (link) => {
  let u;
  try {
    u = new URL(String(link ?? ''));
  } catch {
    return '';
  }
  if (!/(^|\.)dropbox\.com$/i.test(u.hostname)) return u.toString();
  u.searchParams.delete('raw');
  u.searchParams.set('dl', '1');
  return u.toString();
};
