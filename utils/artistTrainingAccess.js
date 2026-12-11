// Who sees HRMS → Artist Training (the photos / videos rejected for training, and the artists and assistants on them) and whose work.
//   - HR company-wide (admin, manager, the `hr` role, a role with the whole `staff` module or the `lms` key, the head of the HR
//     department — utils/hrDeptScope.js) and the Artist Head: everyone's;
//   - a department head: the work of the people of the department(s) they head.
// The same people assign the training (controllers/trainingController.js POST /api/lms/training keeps its own checks — the Artist Head
// is refused there). Seeing someone's work here also lets them open it — the photo / video kept out of the gallery as Rejected
// (controllers/artistGalleryController.js getItemMedia; the user, 2026-12-08: "their details show the video").
import { getHrScope } from './hrDeptScope.js';
import { isArtistHead } from './allocationAccess.js';

export const ARTIST_TRAINING_KEYS = ['lms'];

const lc = (v) => String(v ?? '').trim().toLowerCase();
const perms = (u) => (Array.isArray(u?.permissions) ? u.permissions.map(String) : []);

/** May open Artist Training at all (before the department scope is worked out). */
export const mayOpenArtistTraining = (u) =>
  !!u &&
  (isArtistHead(u) ||
    ['admin', 'manager', 'hr'].includes(lc(u.role)) ||
    u.isDepartmentHead === true ||
    perms(u).includes('lms') ||
    perms(u).includes('staff'));

/**
 * Whose work this caller sees: { all: true } | { all: false, ids: [employee id] } | null (none — refuse).
 * Cached on the request by getHrScope.
 */
export const artistTrainingScope = async (req) => {
  const u = req.user;
  if (!mayOpenArtistTraining(u)) return null;
  if (isArtistHead(u)) return { all: true };
  const s = await getHrScope(req, ARTIST_TRAINING_KEYS);
  if (s.wide) return { all: true };
  if (s.none) return null;
  return { all: false, ids: (s.employeeIds ?? []).map(String) };
};

/** Is any of [employeeIds] in the caller's scope? */
export const seesAnyOf = async (req, employeeIds) => {
  const scope = await artistTrainingScope(req);
  if (!scope) return false;
  if (scope.all) return true;
  const ids = new Set(scope.ids);
  return (employeeIds ?? []).some((e) => ids.has(String(e?._id ?? e)));
};
