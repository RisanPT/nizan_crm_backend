// WHO COLLECTED A PAYMENT (2027-01-01). A Collection is brought in by ONE person: an artist / staff member (employeeId) or an ASSOCIATE, an
// outside artist who is not an employee (associateId; models/Associate.js). Everywhere one id stands for the person, an associate's is written
// 'assoc_<id>', so the same list, filter and total can hold both. Pure: tests/collector.test.js.

const PREFIX = 'assoc_';
const ID = /^[0-9a-f]{24}$/i;
const idOf = (v) => (v == null ? '' : String(v._id ?? v));

export const associateKey = (id) => (idOf(id) ? `${PREFIX}${idOf(id)}` : '');

/** A filter value → { employeeId } | { associateId } | { anyAssociate: true } | {} (nobody chosen) | null when it is not valid. */
export const parseCollector = (raw) => {
  const v = String(raw ?? '').trim();
  if (!v) return {};
  if (v === 'assoc') return { anyAssociate: true };
  if (v.startsWith(PREFIX)) return ID.test(v.slice(PREFIX.length)) ? { associateId: v.slice(PREFIX.length) } : null;
  return ID.test(v) ? { employeeId: v } : null;
};

/** The one id that stands for who collected [c] ('' when nobody is known). */
export const collectorKey = (c) => (c?.associateId ? associateKey(c.associateId) : idOf(c?.employeeId));

/** Their name: the person's own record when it was read with the collection, else the name kept on it. */
export const collectorName = (c) => String((c?.associateId ? c.associateId.name || c.associateName : c?.employeeId?.name) ?? '').trim();
