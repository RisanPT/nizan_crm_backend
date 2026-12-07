import OffboardingTemplate from '../models/OffboardingTemplate.js';
import { DEFAULT_CLEARANCE_ITEMS } from '../models/Offboarding.js';

// Exit documents (2026-12-03) HR issues from an offboarding. A checklist item
// with the same docKey is ticked when the document is issued.
export const EXIT_DOCS = {
  final_payslip: 'Final payslip issued',
  experience_letter: 'Experience & relieving certificate issued',
  salary_certificate: 'Salary certificate issued',
  settlement_statement: 'Full & final settlement statement issued',
};
export const EXIT_DOC_KEYS = Object.keys(EXIT_DOCS);

export const BUILT_IN_CLEARANCE = [
  ...DEFAULT_CLEARANCE_ITEMS.map((label) => ({ label, docKey: '' })),
  ...EXIT_DOC_KEYS.map((docKey) => ({ label: EXIT_DOCS[docKey], docKey })),
];

export const deptKeyOf = (department) => String(department || '').trim().toLowerCase();
const cleanKey = (k) => (EXIT_DOC_KEYS.includes(String(k || '')) ? String(k) : '');

/// Cleans a template body from the app. Throws a message string on bad input.
export const cleanTemplateItems = (items) => {
  const list = (Array.isArray(items) ? items : [])
    .map((i) => ({ label: String(i?.label || '').trim().slice(0, 200), docKey: cleanKey(i?.docKey) }))
    .filter((i) => i.label);
  if (!list.length) throw 'Add at least one checklist item';
  if (list.length > 50) throw 'A checklist can have at most 50 items';
  for (const k of EXIT_DOC_KEYS) {
    if (list.filter((i) => i.docKey === k).length > 1) throw `Only one item can be linked to "${EXIT_DOCS[k]}"`;
  }
  return list;
};

/// The checklist a new exit in `department` starts from (department → default → built-in).
export const resolveClearanceTemplate = async (department) => {
  const key = deptKeyOf(department);
  const rows = await OffboardingTemplate.find({ deptKey: { $in: key ? [key, ''] : [''] } }).lean();
  const own = key ? rows.find((r) => r.deptKey === key) : null;
  const def = rows.find((r) => r.deptKey === '');
  const t = own || def;
  if (t && Array.isArray(t.items) && t.items.length) return { source: own ? 'department' : 'default', items: t.items };
  return { source: 'built-in', items: BUILT_IN_CLEARANCE };
};

/// Records a document as issued on the row and ticks its linked checklist item(s).
/// Older exits have no linked item: one is added (already ticked) so the checklist shows it.
export const markDocIssued = (row, key, byName = '') => {
  if (!EXIT_DOC_KEYS.includes(key)) return false;
  const now = new Date();
  const issued = Array.isArray(row.issuedDocs) ? row.issuedDocs : [];
  const existing = issued.find((d) => d.key === key);
  if (existing) {
    existing.issuedAt = now;
    existing.issuedByName = byName;
  } else {
    issued.push({ key, issuedAt: now, issuedByName: byName });
  }
  row.issuedDocs = issued;
  const items = Array.isArray(row.clearanceItems) ? row.clearanceItems : [];
  const linked = items.filter((i) => i.docKey === key);
  if (linked.length) for (const i of linked) i.cleared = true;
  else items.push({ label: EXIT_DOCS[key], docKey: key, cleared: true, owner: byName });
  row.clearanceItems = items;
  if (key === 'experience_letter') row.experienceLetterIssued = true;
  return true;
};
