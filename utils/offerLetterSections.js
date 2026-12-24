// Checks the offer-letter sections sent by the app (2026-12-23). Returns clean
// sections, or throws a message HR can act on.
const KINDS = ['text', 'responsibilities', 'salary', 'signatures'];
const SPACING = ['compact', 'normal', 'wide'];
const MAX_SECTIONS = 40;
const MAX_BODY = 60000;
const MAX_ROWS = 12;

const str = (v, max) => String(v ?? '').slice(0, max);

// Text only: every Delta op must insert a string (no images or embeds).
const isTextDelta = (body) => {
  try {
    const ops = JSON.parse(body);
    return Array.isArray(ops) && ops.every((o) => o && typeof o.insert === 'string');
  } catch {
    return false;
  }
};

export const cleanLetterSections = (input) => {
  if (!Array.isArray(input) || input.length === 0) throw new Error('The letter needs at least one section');
  if (input.length > MAX_SECTIONS) throw new Error(`A letter can have at most ${MAX_SECTIONS} sections`);
  const ids = new Set();
  const single = new Set();
  return input.map((raw, i) => {
    const s = raw && typeof raw === 'object' ? raw : {};
    const label = str(s.title, 80).trim() || `Section ${i + 1}`;
    if (!KINDS.includes(s.kind)) throw new Error(`"${label}" has an unknown section type`);
    if (s.kind !== 'text') {
      if (single.has(s.kind)) throw new Error(`The letter can have only one ${s.kind} section`);
      single.add(s.kind);
    }
    let id = str(s.id, 60).trim() || `s${i + 1}`;
    while (ids.has(id)) id = `${id}_${i + 1}`;
    ids.add(id);

    const body = s.kind === 'text' ? String(s.body ?? '') : '';
    if (body.length > MAX_BODY) throw new Error(`"${label}" is too long`);
    if (body && !isTextDelta(body)) throw new Error(`"${label}" has content that cannot be printed. Use text only`);

    const space = Number(s.spaceBefore);
    const out = {
      id,
      kind: s.kind,
      title: str(s.title, 200).trim(),
      body,
      spaceBefore: Number.isFinite(space) ? Math.min(Math.max(Math.round(space), 0), 300) : 0,
      spacing: SPACING.includes(s.spacing) ? s.spacing : 'normal',
      pageBreakBefore: s.pageBreakBefore === true,
      onlyWithProbation: s.onlyWithProbation === true,
    };
    if (s.kind === 'signatures') {
      const rows = Array.isArray(s.rows) ? s.rows : [];
      if (rows.length > MAX_ROWS) throw new Error(`Signatures can have at most ${MAX_ROWS} lines`);
      out.rows = rows.map((r) => ({
        left: str(r?.left, 200).trim(),
        right: str(r?.right, 200).trim(),
        boldLeft: r?.boldLeft === true,
        boldRight: r?.boldRight === true,
      }));
    }
    return out;
  });
};
