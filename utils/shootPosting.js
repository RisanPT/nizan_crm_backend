// Posting a SHOOT's approved outputs (2026-12-17, Portfolio automation — Phase 3): the draft caption, the list's states, the results
// a shoot's posts brought and each editor's record. Pure — tests/shootPosting.test.js. The database side: services/shootPosting.js.
import { parseInstagramHandle } from './instagramHandle.js';

// ready = approved, not answered yet · posted · skipped = not posting
export const OUTPUT_STATES = ['ready', 'posted', 'skipped', 'expired'];
export const OUTPUT_PAGE_SIZE = 20;
// an Instagram post this many days before the approval still counts as "maybe this one"
export const FOUND_SLACK_DAYS = 2;
const trim = (v) => String(v ?? '').trim();
const handle = (raw) => {
  const h = parseInstagramHandle(trim(raw));
  return h.ok ? h.handle : '';
};

/**
 * A caption to start from — never the bride's name (Marketing adds her only if she wants it):
 *   ✨ <shoot title / pillar> ✨
 *   With @celebrity @influencer            (collab: they are tagged)
 *   Model: @model                          (only when her release lets us tag her; else not named)
 *   Shot by @photographer · Edited by @editor
 *   #tags
 * [crew] = [{ name, handle, role }], [talent] = [{ name, handle, kind, mayTag }]
 */
export const shootCaption = ({ title = '', pillar = '', crew = [], talent = [], hashtags = [] } = {}) => {
  const lines = [];
  const head = [trim(title), trim(pillar)].filter(Boolean)[0];
  if (head) lines.push(`✨ ${head} ✨`, '');
  const tag = (p) => (handle(p.handle) ? `@${handle(p.handle)}` : '');
  // a celebrity / influencer whose document says "don't tag" is named, never tagged (audit TL-11)
  const collab = talent.filter((t) => ['celebrity', 'influencer'].includes(t.kind)).map((t) => (t.mayTag !== false ? tag(t) : '') || trim(t.name)).filter(Boolean);
  if (collab.length) lines.push(`With ${collab.join(' ')}`);
  const models = talent.filter((t) => t.kind === 'model' && t.mayTag !== false && tag(t)).map(tag);
  if (models.length) lines.push(`Model${models.length > 1 ? 's' : ''}: ${models.join(' ')}`);
  // each person once, by their main role: an editor ("Video Editor") edits, an artist styles, the camera people shoot
  const groupOf = (role) => (/edit/i.test(role) ? 'edit' : /makeup|mua|hair|draping|stylist|artist/i.test(role) ? 'mua' : /photo|video|camera|cinemat|dop/i.test(role) ? 'shot' : '');
  const byRole = (g) => [...new Set(crew.filter((c) => groupOf(String(c.role ?? '')) === g).map((c) => tag(c) || trim(c.name)).filter(Boolean))];
  const credits = [];
  const shot = byRole('shot');
  const edit = byRole('edit');
  const mua = byRole('mua');
  if (mua.length) credits.push(`Makeup & styling ${mua.join(' ')}`);
  if (shot.length) credits.push(`Shot by ${shot.join(' ')}`);
  if (edit.length) credits.push(`Edited by ${edit.join(' ')}`);
  if (credits.length) lines.push(credits.join(' · '));
  if (hashtags.length) lines.push('', hashtags.join(' '));
  return lines.join('\n').trim();
};

/** The figures of a shoot's published posts → { posts, views, reach, saves, likes, comments, shares }. */
export const resultsOf = (posts = []) => {
  const out = { posts: 0, views: 0, reach: 0, saves: 0, likes: 0, comments: 0, shares: 0 };
  for (const p of posts) {
    if (p.status !== 'published') continue;
    out.posts += 1;
    for (const k of ['views', 'reach', 'saves', 'likes', 'comments', 'shares']) out[k] += Number(p.metrics?.[k]) || 0;
  }
  return out;
};

/** What a shoot cost per output delivered and per 1,000 views (null when there is nothing to divide by). */
export const costFigures = ({ cost = 0, outputs = 0, views = 0 } = {}) => ({
  costPerOutput: cost > 0 && outputs > 0 ? Math.round(cost / outputs) : null,
  costPer1kViews: cost > 0 && views > 0 ? Math.round((cost / views) * 1000) : null,
});

const days = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);
const istDayOf = (d) => new Date(new Date(d).getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

/**
 * Each editor's record from their approved edits: on time (approved by the due day), first time (approved with one version and no
 * send-back), versions on average, days from the shoot to approval. [shootDayOf] = Map(shoot id → 'YYYY-MM-DD').
 * → [{ memberId, name, approved, open, onTimePct, firstTimePct, avgVersions, avgDays }] (most approved first)
 */
export const editorStats = (edits = [], shootDayOf = new Map()) => {
  const by = new Map();
  for (const e of edits) {
    if (!e.editorMemberId || e.status === 'cancelled') continue;
    const id = String(e.editorMemberId);
    const r = by.get(id) ?? { memberId: id, name: e.editorName ?? '', approved: 0, open: 0, onTime: 0, firstTime: 0, versions: 0, days: [], };
    if (e.status === 'approved' && e.approvedAt) {
      const day = istDayOf(e.approvedAt);
      r.approved += 1;
      if (!e.dueDate || day <= e.dueDate) r.onTime += 1;
      const sentBack = (e.reviews ?? []).some((x) => x.action === 'send_back' || x.action === 'reopen');
      if ((e.versions ?? []).length === 1 && !sentBack) r.firstTime += 1;
      r.versions += (e.versions ?? []).length;
      const shootDay = shootDayOf.get(String(e.shootId));
      if (shootDay) r.days.push(Math.max(0, days(shootDay, day)));
    } else r.open += 1;
    by.set(id, r);
  }
  const pct = (n, d) => (d ? Math.round((n / d) * 100) : null);
  return [...by.values()]
    .map((r) => ({
      memberId: r.memberId,
      name: r.name,
      approved: r.approved,
      open: r.open,
      onTimePct: pct(r.onTime, r.approved),
      firstTimePct: pct(r.firstTime, r.approved),
      avgVersions: r.approved ? Math.round((r.versions / r.approved) * 10) / 10 : null,
      avgDays: r.days.length ? Math.round((r.days.reduce((a, b) => a + b, 0) / r.days.length) * 10) / 10 : null,
    }))
    .sort((a, b) => b.approved - a.approved || a.name.localeCompare(b.name));
};

/** The content format of a post made from [asset] (ContentItem.contentType). */
export const contentTypeOfAsset = (asset) => {
  if (asset?.kind === 'reel') return 'reel';
  if (asset?.kind === 'carousel') return 'carousel';
  if (asset?.kind === 'still' && (asset.tags ?? []).includes('story')) return 'story';
  if (asset?.kind === 'film') return 'video';
  return asset?.media === 'video' ? 'video' : 'post';
};
