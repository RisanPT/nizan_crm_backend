// Cameramen on the artists' food bills (the user, 2026-12-24): on a bridal work a cameraman may go along with the artists to shoot
// content. He eats with them and the artist pays — ONE bill — so the bill names him ("Cameraman with the team") and:
//   • he counts as a HEAD for the team's meal limit (3 artists + him = 4 × the allowance),
//   • he has his own full-day limit like any artist (utils/foodLimits.js), and
//   • the whole bill stays the bridal work's cost (Work Profit / By work), as before.
// Who is a cameraman: an ACTIVE Marketing team member whose role this month is a videographer, photographer, cameraman or
// cinematographer ("Editor cum Videographer" is; "Video Editing Head" is not). Pure rules here; services/cameramen.js reads them.

export const CAMERA_ROLE = /camera|videographer|photographer|cinematograph|\bdop\b/i;
export const MAX_CAMERAMEN = 5;

export const isCameraRole = (roleName) => CAMERA_ROLE.test(String(roleName ?? ''));

const idOf = (v) => (v && typeof v === 'object' && v._id ? String(v._id) : v ? String(v) : '');

/** One person's key — the same one the food checks give an artist (her Employee id), else the Marketing member's. */
export const cameramanKey = (c) => (c?.employeeId ? idOf(c.employeeId) : c?.memberId ? `m:${idOf(c.memberId)}` : '');

/** The cameramen a bill names (stored on Expense.cameramen). */
export const cameramenOf = (expense) =>
  (Array.isArray(expense?.cameramen) ? expense.cameramen : []).filter((c) => cameramanKey(c));

/**
 * The cameramen a bill names who COUNT as heads (audit 2026-12-24, the safest choice): one the crew of a Marketing shoot that day lists
 * (`onShoot`, set when the bill is saved — services/cameramen.js cameramenOnShoot), or any once Accounts has approved the bill (they saw
 * the "not on a shoot that day" mark and decided). Until then a cameraman with no record is shown but not counted.
 */
export const countedCameramenOf = (expense) => cameramenOf(expense).filter((c) => c.onShoot === true || expense?.status === 'verified');

/** Cameramen as people of a work-day team (the food checks' shape), each once. */
export const cameramanPeople = (list) => {
  const seen = new Set();
  const out = [];
  for (const c of list ?? []) {
    const key = cameramanKey(c);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ key, id: key, name: String(c.name ?? '').trim() || 'Cameraman', role: 'Cameraman', lead: false, cameraman: true });
  }
  return out;
};

/**
 * What a bill may name: member ids picked from the list (services/cameramen.js listCameramen). Only a FOOD bill names anyone.
 * → { cameramen: [{ memberId, employeeId, name }] } or { error }
 */
export const pickCameramen = (ids, available, category) => {
  if (category !== 'food') return { cameramen: [] };
  const want = [...new Set((Array.isArray(ids) ? ids : ids ? String(ids).split(',') : []).map((x) => String(x).trim()).filter(Boolean))];
  if (want.length > MAX_CAMERAMEN) return { error: `At most ${MAX_CAMERAMEN} cameramen on one bill.` };
  const byId = new Map((available ?? []).map((c) => [String(c.memberId), c]));
  const cameramen = [];
  for (const id of want) {
    const c = byId.get(id);
    if (!c) return { error: 'Choose the cameraman from the list.' };
    cameramen.push({ memberId: c.memberId, employeeId: c.employeeId ?? null, name: c.name });
  }
  return { cameramen };
};
