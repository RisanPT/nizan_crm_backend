// The tags a work's post gets by itself (pure — tests/workTags.test.js): the look (from the booking's services and packages), the
// district, the month and the brand. They are ordinary keywords (utils/assetKeywords.js), so they read like the ones typed by hand
// and the Other Artists filters can match on them.
import { cleanKeywords } from './assetKeywords.js';

// look → the words in a service / package name that mean it (whole words, any case)
const LOOKS = [
  ['bridal', ['bridal', 'bride', 'wedding', 'muhurtham', 'muhurtam', 'nikah', 'kalyanam']],
  ['reception', ['reception']],
  ['engagement', ['engagement', 'nischayam', 'betrothal', 'mehfil']],
  ['haldi', ['haldi', 'manjal']],
  ['mehendi', ['mehendi', 'mehndi', 'mylanchi', 'mailanchi', 'henna']],
  ['party', ['party', 'birthday', 'cocktail', 'sangeet']],
  ['saree draping', ['saree', 'sari', 'draping', 'drape']],
  ['hairstyle', ['hair', 'hairstyle', 'hairdo']],
  ['groom', ['groom']],
  ['baby shower', ['baby shower', 'valakappu', 'seemantham']],
  ['photoshoot', ['photoshoot', 'shoot', 'pre-wedding', 'prewedding', 'save the date', 'post-wedding']],
];

/** The looks a work can be tagged with (the Other Artists "Look" filter offers these). */
export const LOOK_NAMES = LOOKS.map(([look]) => look);

const wordsOf = (s) => ` ${String(s ?? '').toLowerCase().replace(/[^a-z0-9-]+/g, ' ').trim()} `;

/** The looks a list of service / package names point to, in LOOKS order. */
export const looksOf = (services) => {
  const text = wordsOf((services ?? []).join(' '));
  return LOOKS.filter(([, words]) => words.some((w) => text.includes(` ${w} `))).map(([look]) => look);
};

/**
 * A work's tags: its looks, district, month ('2026-11') and brand ('main' / 'kerala'). Empty parts are left out; never more than
 * the keyword limit (a long service list cannot make an asset unsaveable).
 */
export const workTags = ({ services = [], district = '', day = '', brand = '' } = {}) => {
  const month = /^\d{4}-\d{2}/.test(String(day)) ? String(day).slice(0, 7) : '';
  const r = cleanKeywords([...looksOf(services), district, month, brand].filter(Boolean).map((t) => String(t).slice(0, 40)), { max: 20 });
  return r.ok ? r.value : [];
};
