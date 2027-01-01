import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// TEXT IN THE CRM REPORT'S PDFs. The PDF's own font (Helvetica) has only English letters: a name or a reason typed in Malayalam came out as
// garbage, and so did an arrow or an emoji (the user's report audit, 2027-01-01). Here a text is written in pieces, each in a font that has
// its letters — Malayalam in Noto Sans Malayalam (assets/fonts, SIL Open Font License: assets/fonts/LICENSE-Noto.md) — an arrow becomes
// "to", and an emoji is left out. Lines are broken here too, so a long note goes on to the next page instead of off this one.

const fontFile = (name) => fileURLToPath(new URL(`../assets/fonts/${name}`, import.meta.url));
const MALAYALAM = { regular: fontFile('NotoSansMalayalam-Regular.ttf'), bold: fontFile('NotoSansMalayalam-Bold.ttf') };
const HAS_FONT = existsSync(MALAYALAM.regular) && existsSync(MALAYALAM.bold);

const isMalayalam = (c) => c >= 0x0d00 && c <= 0x0d7f;
const isJoiner = (c) => c === 0x200c || c === 0x200d;
// what Helvetica has beyond Latin-1
const EXTRA = new Set([...'€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ'].map((c) => c.codePointAt(0)));
const isLatin = (c) => c === 0x0a || (c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || EXTRA.has(c);
const SAME = { '→': 'to', '←': 'from', '₹': 'Rs ', '≤': '<=', '≥': '>=', '−': '-', '‐': '-', '‑': '-', '‒': '-', '―': '—', '′': "'", '″': '"', '✓': 'yes', '✔': 'yes', '★': '*', '\t': ' ', '\u2028': '\n', '\u2029': '\n' };
const isMark = (c) => /\p{M}/u.test(c);
const isLetter = (c) => /[\p{L}\p{N}]/u.test(c);

/// [text] with only what the fonts can write: the letters of a language there is no font for are one "[…]", other signs are left out.
export const printable = (text) => {
  let out = '';
  for (const ch of String(text ?? '').replace(/\r\n?/g, '\n').normalize('NFC')) {
    const c = ch.codePointAt(0);
    if (isLatin(c) || (isMalayalam(c) && HAS_FONT)) out += ch;
    else if (isJoiner(c)) out += HAS_FONT ? ch : '';
    else if (SAME[ch] !== undefined) out += SAME[ch];
    else if (/\s/u.test(ch)) out += ' ';
    else {
      const plain = [...ch.normalize('NFKD')].filter((x) => isLatin(x.codePointAt(0))).join('');
      if (plain) out += plain;
      else if ((isLetter(ch) || isMark(ch)) && !out.endsWith('[…]')) out += '[…]';
    }
  }
  // a joiner only means something inside Malayalam
  return out.replace(/(^|[^\u0D00-\u0D7F])[\u200C\u200D]+/g, '$1').replace(/(\[…\]\s*){2,}/g, '[…] ');
};

const hasMalayalam = (s) => /[\u0D00-\u0D7F]/.test(s);

/// [line] in pieces of one font each: [{ text, ml }].
const pieces = (line) => {
  const out = [];
  for (const ch of line) {
    const c = ch.codePointAt(0);
    const ml = isMalayalam(c) || isJoiner(c);
    const last = out[out.length - 1];
    if (last && last.ml === ml) last.text += ch;
    else out.push({ text: ch, ml });
  }
  return out;
};

const setFont = (doc, ml, bold, size) => {
  if (!ml) return doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size);
  return doc.font(bold ? MALAYALAM.bold : MALAYALAM.regular, undefined).fontSize(size * 0.95);
};
const widthOf = (doc, line, o) => pieces(line).reduce((w, p) => w + setFont(doc, p.ml, o.bold, o.size).widthOfString(p.text), 0);

/// What a reader sees as one letter (a Malayalam letter with its signs stays whole).
const letters = (s) => (typeof Intl !== 'undefined' && Intl.Segmenter ? [...new Intl.Segmenter('ml', { granularity: 'grapheme' }).segment(s)].map((x) => x.segment) : [...s]);

/// [line] cut to [width] with "…" when it is longer.
const cut = (doc, line, width, o) => {
  if (widthOf(doc, line, o) <= width) return line;
  const all = letters(line);
  let [lo, hi] = [0, all.length];
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (widthOf(doc, `${all.slice(0, mid).join('').trimEnd()}…`, o) <= width) lo = mid;
    else hi = mid - 1;
  }
  return `${all.slice(0, lo).join('').trimEnd()}…`;
};

/// [text] as lines of at most [width], at the spaces (a longer word is broken). [o]: { size, bold }.
export const textLines = (doc, text, width, o = {}) => {
  const f = { size: 9, ...o };
  const out = [];
  for (const para of printable(text).split('\n')) {
    let line = '';
    for (const word of para.split(/ +/)) {
      const next = line ? `${line} ${word}` : word;
      if (widthOf(doc, next, f) <= width) {
        line = next;
        continue;
      }
      if (line) out.push(line);
      line = word;
      while (widthOf(doc, line, f) > width) {
        const all = letters(line);
        let take = all.length - 1;
        while (take > 1 && widthOf(doc, all.slice(0, take).join(''), f) > width) take -= 1;
        out.push(all.slice(0, take).join(''));
        line = all.slice(take).join('');
      }
    }
    out.push(line);
  }
  return out;
};

/// The height of a line of text at [size] (Malayalam letters reach higher and lower).
export const lineHeight = (size) => size * 1.25;
const heightFor = (line, size) => size * (hasMalayalam(line) ? 1.6 : 1.25);
export const linesHeight = (lines, size) => lines.reduce((h, l) => h + heightFor(l, size), 0);

/// One line of text at ([x], [y] = its top), cut to [width] with "…". [o]: { size, bold, color, align }.
export const drawLine = (doc, text, x, y, width, o = {}) => {
  const f = { size: 9, bold: false, color: '#000000', align: 'left', ...o };
  const line = cut(doc, printable(text).replace(/\n/g, ' '), width, f);
  const w = widthOf(doc, line, f);
  let at = x + (f.align === 'right' ? width - w : f.align === 'center' ? (width - w) / 2 : 0);
  // every piece on one baseline, where Helvetica's own text at [y] has it
  const base = y + f.size * 0.718;
  doc.fillColor(f.color);
  for (const p of pieces(line)) {
    setFont(doc, p.ml, f.bold, f.size);
    doc.text(p.text, at, base, { lineBreak: false, baseline: 'alphabetic' });
    at += doc.widthOfString(p.text);
  }
  return doc;
};

/// Lines ([textLines]) from ([x], [y]) down. → the y under them
export const drawLines = (doc, lines, x, y, width, o = {}) => {
  const size = o.size ?? 9;
  for (const l of lines) {
    const h = heightFor(l, size);
    drawLine(doc, l, x, y + (h - size * 1.25) / 2, width + 1, o);
    y += h;
  }
  return y;
};
