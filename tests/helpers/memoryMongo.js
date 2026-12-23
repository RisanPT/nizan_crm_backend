// Runs mongoose models on in-memory arrays: the real schemas, casting and queries, with no database and no network.
// Knows only the operators the Community module uses; anything else throws, so a test can't pass by accident.
import mongoose from 'mongoose';

const key = (v) => (v instanceof Date ? v.getTime() : v && typeof v === 'object' && v._bsontype === 'ObjectId' ? String(v) : v ?? null);
const cmp = (a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
const isOps = (c) => c && typeof c === 'object' && !(c instanceof Date) && !(c instanceof RegExp) && !Array.isArray(c) && !c._bsontype;

const test1 = (v, op, arg) => {
  const any = (f) => (Array.isArray(v) ? v.some(f) : f(v));
  switch (op) {
    case '$eq': return any((x) => key(x) === key(arg));
    case '$ne': return !any((x) => key(x) === key(arg));
    case '$in': return any((x) => arg.some((a) => key(a) === key(x)));
    case '$gt': return v != null && cmp(v, arg) > 0;
    case '$gte': return v != null && cmp(v, arg) >= 0;
    case '$lt': return v != null && cmp(v, arg) < 0;
    default: throw new Error(`memoryMongo: ${op} is not supported`);
  }
};
export const matches = (doc, filter) =>
  Object.entries(filter || {}).every(([k, c]) => {
    if (k === '$or') return c.some((f) => matches(doc, f));
    if (k.startsWith('$')) throw new Error(`memoryMongo: ${k} is not supported`);
    if (c instanceof RegExp) return c.test(String(doc[k] ?? ''));
    return isOps(c) ? Object.entries(c).every(([op, arg]) => test1(doc[k], op, arg)) : test1(doc[k], '$eq', c);
  });

const apply = (doc, update, inserting) => {
  for (const [op, fields] of Object.entries(update)) {
    for (const [k, v] of Object.entries(fields)) {
      if (op === '$set') doc[k] = v;
      else if (op === '$setOnInsert') { if (inserting) doc[k] = v; }
      else if (op === '$max') { if (doc[k] == null || cmp(v, doc[k]) > 0) doc[k] = v; }
      else if (op === '$addToSet') {
        doc[k] ??= [];
        for (const x of v?.$each ?? [v]) if (!doc[k].some((y) => key(y) === key(x))) doc[k].push(x);
      } else if (op === '$pull') doc[k] = (doc[k] || []).filter((y) => key(y) !== key(v));
      else throw new Error(`memoryMongo: ${op} is not supported`);
    }
  }
};
const copy = (d) => (d ? Object.fromEntries(Object.entries(d).map(([k, v]) => [k, Array.isArray(v) ? [...v] : v])) : d);

/// Puts [Model] on an in-memory array and returns that array. [unique]: (doc) => key or null, like a (partial) unique index.
export const inMemory = (Model, unique = []) => {
  const rows = [];
  const clash = (doc) => unique.some((u) => u(doc) != null && rows.some((r) => r !== doc && u(r) === u(doc)));
  const dup = () => Object.assign(new Error('E11000 duplicate key error'), { code: 11000 });
  const insert = (doc) => { if (clash(doc)) throw dup(); rows.push(copy(doc)); };
  const query = (filter, o = {}) => {
    let out = rows.filter((r) => matches(r, filter));
    const sort = o.sort instanceof Map ? [...o.sort] : Object.entries(o.sort || {});
    if (sort.length) out = [...out].sort((a, b) => sort.reduce((n, [k, d]) => n || cmp(a[k], b[k]) * d, 0));
    return o.limit ? out.slice(0, o.limit) : out;
  };
  const one = (filter, update, o = {}) => {
    let doc = rows.find((r) => matches(r, filter));
    if (doc) { apply(doc, update, false); return { doc, matched: 1 }; }
    if (!o.upsert) return { doc: null, matched: 0 };
    doc = { _id: new mongoose.Types.ObjectId() };
    for (const [k, v] of Object.entries(filter)) if (!isOps(v)) doc[k] = v;
    apply(doc, update, true);
    insert(doc);
    return { doc, matched: 0 };
  };
  Object.assign(Model.collection, {
    find: (f, o) => ({ toArray: async () => query(f, o).map(copy) }),
    findOne: async (f, o) => copy(query(f, o)[0]) ?? null,
    countDocuments: async (f) => query(f).length,
    insertOne: async (d) => { insert(d); return { acknowledged: true, insertedId: d._id }; },
    insertMany: async (ds) => { ds.forEach(insert); return { acknowledged: true, insertedCount: ds.length }; },
    updateOne: async (f, u, o) => { const r = one(f, u, o); return { acknowledged: true, matchedCount: r.matched, modifiedCount: r.matched }; },
    updateMany: async (f, u) => { const m = query(f); m.forEach((d) => apply(d, u, false)); return { acknowledged: true, matchedCount: m.length, modifiedCount: m.length }; },
    findOneAndUpdate: async (f, u, o) => {
      const value = copy(one(f, u, o).doc);
      return o?.includeResultMetadata ? { value, lastErrorObject: {}, ok: 1 } : value;
    },
  });
  return rows;
};
