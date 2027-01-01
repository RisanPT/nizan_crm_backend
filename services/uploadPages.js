// UPLOAD PAGES (Dropbox file requests) AND WHERE THEIR FILES GO (the user, 2027-01-01: "no folder when nothing was uploaded").
// Dropbox wants an upload page to have a folder from the start, so a page made straight into the bride's folder left an empty folder for
// everybody who never sent anything. A page's own folder is therefore in a place apart — "/Team N Works - upload pages (do not delete)",
// next to the artists' folders, which nobody needs to open — and its files are moved to the bride's folder when they arrive: when someone
// looks at the work, and by the notifications sweep. The bride's folder is made by its first file. Nothing here deletes anything.
import * as D from './dropbox.js';
import { cleanName, labelledName } from '../utils/workFootage.js';

/** The place of every upload page's own folder (deleting it would stop the links already sent). */
export const uploadPagesRoot = () => `${D.dropboxRoot().replace(/\/+$/, '')} - upload pages (do not delete)`;

/** An upload page's own folder: [name] is for people ("Amina K 10 Dec 27 · Client uploads"), [key] keeps two of one name apart. */
export const uploadPageFolder = (name, key) => `${uploadPagesRoot()}/${[cleanName(name, 90), String(key ?? '').slice(-8)].filter(Boolean).join(' · ')}`;

/** A new upload page with its own folder → { id, url, uploadPath }. Throws DropboxProblem when Dropbox refuses. */
export const openUploadPage = async ({ name, key, title }) => {
  const uploadPath = uploadPageFolder(name, key);
  await D.ensureFolder(uploadPath);
  const fr = await D.createFileRequest(uploadPath, title);
  return { id: fr.id, url: fr.url, uploadPath };
};

const MAX_DEPTH = 5;

/**
 * What arrived in [from] (an upload page's own folder) → moved to [to], which is made by the first file. Folders she sent keep their
 * names; a file's own name comes after [label] (the bride's name first: utils/workFootage.js fileLabel); a name taken there gets " (1)".
 * Two at the same moment: each file is moved once. → how many files were moved
 */
export const collectUploads = async (from, to, { label = '', depth = 0 } = {}) => {
  if (!from || !to || from === to || depth > MAX_DEPTH) return 0;
  const entries = await D.listFolder(from);
  const files = entries.filter((e) => e['.tag'] === 'file');
  let n = 0;
  if (files.length) await D.ensureFolder(to);
  for (const e of files) if ((await D.movePath(e.path_display ?? `${from}/${e.name}`, `${to}/${labelledName(label, e.name)}`, { autorename: true })).path) n += 1;
  for (const e of entries) if (e['.tag'] === 'folder') n += await collectUploads(e.path_display ?? `${from}/${e.name}`, `${to}/${e.name}`, { label, depth: depth + 1 });
  return n;
};
