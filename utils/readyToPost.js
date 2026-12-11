// "Ready to post" (the user, 2026-12-10): the videos the Creative Director approved, for Marketing to post on Instagram — with who did
// which part (and her Instagram handle), the bride, her "OK to post" and a draft caption. Marketing marks one POSTED (its Instagram
// link: the video then stands for that Instagram post in the gallery — services/readyToPost.js) or NOT POSTING. Pure —
// tests/readyToPost.test.js.
import { igShortcode } from './metaIg.js';
import { addDays, isDay, istDayKey, istStart, todayIst } from './istDate.js';
import { PART_LABELS } from './workParts.js';

// ready = the bride said yes; waiting = she has not (yet) — Marketing may still post it, warned; posted; skipped = not posting
export const READY_STATES = ['ready', 'waiting', 'posted', 'skipped'];
export const READY_PAGE_SIZE = 20;
// the approved videos read to split by the bride's answer (newest first) — more than a team leaves unposted
export const READY_SCAN_MAX = 400;
export const MAX_POST_NOTE = 300;
export const MAX_CAPTION_TAGS = 12;
// an Instagram post of the same work this many days before the approval still counts as "maybe this one"
export const FOUND_SLACK_DAYS = 2;
export const POSTED_LINK = '/portfolio';

const trim = (v) => String(v ?? '').trim();

/** "instagram.com/name/reel/ABC123/?igsh=…" → "https://www.instagram.com/reel/ABC123/" ('' when it is not an Instagram post's link). */
export const instagramPostLink = (raw) => {
  // pasted without the https:// ("instagram.com/reel/…")
  const text = /^[a-z][a-z0-9+.-]*:\/\//i.test(trim(raw)) ? trim(raw) : `https://${trim(raw)}`;
  const code = igShortcode(text);
  if (!code) return '';
  const kind = /\/(p|reel|reels|tv)\/[A-Za-z0-9_-]{5,}/.exec(new URL(text).pathname)?.[1] ?? 'p';
  return `https://www.instagram.com/${kind === 'reels' ? 'reel' : kind}/${code}/`;
};

/**
 * { link, day? } → { ok, value: { permalink, shortcode, postedAt } } — the Instagram post it went up as, and the day (today when not
 * given; never ahead of today, never more than a year back).
 */
export const cleanPosted = (body, today = todayIst()) => {
  const permalink = instagramPostLink(body?.link);
  if (!permalink) return { ok: false, message: 'Paste the Instagram link of the post (instagram.com/reel/… or instagram.com/p/…).' };
  const day = trim(body?.day) || today;
  if (!isDay(day)) return { ok: false, message: 'Pick the day it was posted.' };
  if (day > today) return { ok: false, message: 'That day has not come yet.' };
  if (day < addDays(today, -366)) return { ok: false, message: 'Pick a day in the last year.' };
  // noon IST: the day reads the same in every time zone
  return { ok: true, value: { permalink, shortcode: igShortcode(permalink), postedAt: new Date(istStart(day).getTime() + 12 * 3600 * 1000) } };
};

/** { note? } → { ok, value: { note } } — why it is not being posted (optional). */
export const cleanSkip = (body) => {
  const note = trim(body?.note);
  if (note.length > MAX_POST_NOTE) return { ok: false, message: `Keep the note under ${MAX_POST_NOTE} characters.` };
  return { ok: true, value: { note } };
};

/** The hashtags Team N used most on its recent Instagram posts ([lists] = each post's hashtags) → "#tag" each, the most used first. */
export const topHashtags = (lists, max = MAX_CAPTION_TAGS) => {
  const count = new Map();
  for (const list of lists ?? []) {
    for (const t of new Set((list ?? []).map((x) => trim(x).replace(/^#+/, '').toLowerCase()).filter((x) => /^[\p{L}\p{N}_]+$/u.test(x)))) {
      count.set(t, (count.get(t) ?? 0) + 1);
    }
  }
  return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, max).map(([t]) => `#${t}`);
};

/**
 * A caption to start from: the look (and place), who did which part (her Instagram handle when she has one, else her name) and the
 * team's usual hashtags. [people] = [{ name, handle, part }]. The bride is never named: Marketing adds her if she wants it.
 */
export const draftCaption = ({ tags = [], people = [], hashtags = [] } = {}) => {
  const who = (p) => (p.handle ? `@${p.handle}` : p.name);
  const lines = [];
  const look = tags.map(trim).filter(Boolean).slice(0, 2).join(' · ');
  if (look) lines.push(`✨ ${look} ✨`, '');
  const byPart = new Map();
  for (const p of people) {
    if (!trim(p.name) && !trim(p.handle)) continue;
    const label = PART_LABELS[p.part] ?? '';
    byPart.set(label, [...(byPart.get(label) ?? []), who(p)]);
  }
  for (const [label, names] of byPart) lines.push(label ? `${label}: ${names.join(', ')}` : `Team: ${names.join(', ')}`);
  if (hashtags.length) lines.push('', hashtags.join(' '));
  return lines.join('\n').trim();
};

/** The posting answer as people see it (null = not decided). */
export const postView = (post, figures = null) =>
  post?.state
    ? {
        state: post.state,
        permalink: post.permalink ?? '',
        postedDay: post.postedAt ? istDayKey(new Date(post.postedAt)) : '',
        at: post.at ?? null,
        byName: post.byName ?? '',
        note: post.note ?? '',
        // the Instagram post's own figures, once the Instagram sync has it
        views: figures?.views ?? null,
        likes: figures?.likes ?? null,
        comments: figures?.comments ?? null,
      }
    : null;

/** The artists' notice: their video is on Instagram now. */
export const postedNotice = ({ title = '', work = null, day = '' } = {}) => {
  const what = trim(title) ? `"${trim(title)}"` : 'Your video';
  const of = work?.customerName ? ` of ${work.customerName}'s work${day ? ` (${day})` : ''}` : '';
  return { title: 'Your video is on Instagram', body: `${what}${of} was posted on Team N's Instagram.` };
};
