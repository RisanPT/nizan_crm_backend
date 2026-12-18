import asyncHandler from 'express-async-handler';
import { esc, talentPage } from '../utils/talentPage.js';
import MarketingAsset from '../models/MarketingAsset.js';
import ShootEdit from '../models/ShootEdit.js';
import { answerWatch, finalsFor, releaseByToken, signRelease } from '../services/talent.js';
import { moveEdit } from '../services/shootEdits.js';
import * as D from '../services/dropbox.js';
import { RELEASE_DAYS } from '../utils/talent.js';

// The PUBLIC talent pages (2026-12-17, Portfolio automation Phase 4) — no login; each is a private link with a long random token:
//   /api/talent/release/:token  a model's / influencer's release: read it, type your name, sign (a minor: a parent / guardian too)
//   /api/talent/watch/:token    "see it first": watch the video, Approve or Ask for changes (7 days)
//   /api/talent/finals/:token   the bride's finals: watch and download (30 days) — no Dropbox link is given out
// Nothing here shows a fee, a phone number or anyone else's details.

const page = talentPage;
const card = (icon, title, text) => `<div class="card center"><div class="big">${icon}</div><h2>${esc(title)}</h2><p class="sub" style="margin:6px 0 0">${esc(text)}</p></div>`;
const PLATFORM_LABELS = { instagram: 'Instagram', facebook: 'Facebook', youtube: 'YouTube', website: 'the Team N website', ads: 'paid ads', print: 'print (posters, brochures)' };
const send = (res, status, html) => res.status(status).set('Cache-Control', 'no-store').set('X-Robots-Tag', 'noindex').type('html').send(html);
const day = (d) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '');

// a small script: posts the form as JSON, shows the answer
const submitScript = (url) => `<script>
(function(){var f=document.getElementById('f');if(!f)return;var b=f.querySelector('.btn'),e=document.getElementById('formerr');
f.addEventListener('submit',function(ev){ev.preventDefault();e.style.display='none';b.disabled=true;
var d={};Array.prototype.forEach.call(f.elements,function(x){if(!x.name)return;d[x.name]=x.type==='checkbox'?x.checked:x.value;});
var a=ev.submitter&&ev.submitter.name==='action'?ev.submitter.value:null;if(a)d.action=a;
fetch(${JSON.stringify(url)},{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(d)}).then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j}})})
.then(function(x){if(x.ok){location.reload();}else{e.textContent=x.j.message||'Something went wrong. Try again.';e.style.display='block';b.disabled=false;}})
.catch(function(){e.textContent='No connection. Try again.';e.style.display='block';b.disabled=false;});});})();
</script>`;

// ── the release ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

// @route GET /api/talent/release/:token
export const releasePage = asyncHandler(async (req, res) => {
  const found = await releaseByToken(req.params.token);
  if (!found) return send(res, 404, page('Link not found', card('🔗', 'Link not found', 'This link is not valid. Ask Team N for a new one.')));
  const { r, shoot } = found;
  if (r.status === 'signed') return send(res, 200, page('Signed', card('✅', 'Thank you — signed', `Signed by ${r.signedName}. Team N keeps your signed copy.`)));
  if (r.status !== 'pending' || new Date(r.expiresAt) < new Date()) return send(res, 410, page('Link expired', card('⏳', 'This link has expired', `Release links are open for ${RELEASE_DAYS} days. Ask Team N for a new one.`)));
  const where = (r.platforms ?? []).map((p) => PLATFORM_LABELS[p] ?? p).join(', ');
  const terms = [
    `I agree that Team N Makeovers may use the photos and videos of me from the shoot <b>${esc(shoot?.title ?? '')}</b>${shoot?.shootDate ? ` (${esc(day(shoot.shootDate))})` : ''} on: <b>${esc(where)}</b>.`,
    r.until ? `They may be used until <b>${esc(day(r.until))}</b>. After that Team N stops using them in new posts.` : 'There is no end date.',
    r.mayTag ? 'Team N may tag my Instagram account.' : 'Team N will not tag my Instagram account.',
    r.approvalNeeded ? 'I will be sent each video to watch and approve before it is posted.' : '',
    'I am not paid anything more for these uses than what was agreed for the shoot. I can ask Team N to stop using them in new posts at any time.',
  ].filter(Boolean);
  const guardian = r.isMinor
    ? `<div class="field"><label class="lb">Parent / guardian’s full name</label><input type="text" name="guardianName" autocomplete="name" required></div>
<div class="field"><label class="lb">Parent / guardian — type your name to sign</label><input type="text" name="guardianSignedName" required></div>`
    : '';
  const inner = `<div class="card"><h2>Photo &amp; video release</h2><p class="sub">For ${esc(r.name)}</p>
<div class="note">${terms.map((t) => `<p>${t}</p>`).join('')}</div></div>
<form id="f" class="card" novalidate>
${r.isMinor ? '<p class="sub">You are under 18, so a parent or guardian signs with you.</p>' : ''}
<div class="field"><label class="lb">Type your full name to sign</label><input type="text" name="signedName" autocomplete="name" required></div>
${guardian}
<label class="tick"><input type="checkbox" name="agree"> <span>I have read this and I agree.</span></label>
<button class="btn" type="submit">Sign</button><div id="formerr" class="formerr"></div>
<p class="hint">No ID numbers are asked. Your name, the time you sign and the terms above are kept.</p></form>
${submitScript(`/api/talent/release/${encodeURIComponent(req.params.token)}`)}`;
  return send(res, 200, page('Release', inner));
});

// @route POST /api/talent/release/:token { signedName, agree, guardianName?, guardianSignedName? }
export const releaseSign = asyncHandler(async (req, res) => {
  const r = await signRelease(req.params.token, { ...req.body, agree: req.body?.agree === true || req.body?.agree === 'on' }, req.ip);
  if (!r.ok) return res.status(r.code ?? 400).json({ message: r.message });
  res.json({ ok: true });
});

// ── "see it first" ────────────────────────────────────────────────────────────────────────────────────────────────────────────

const playableUrl = async (asset) => {
  const edit = await ShootEdit.findOne({ assetId: asset._id }).select('finalPath versions').lean();
  const path = edit?.finalPath || (edit?.versions ?? []).at(-1)?.dropboxPath || '';
  // a company Dropbox file is shown only through a short-lived link — never its lasting shared link (audit TL-17)
  if (path) {
    const url = D.dropboxEnabled() ? await D.temporaryLink(path).catch(() => null) : null;
    return url ? { url, direct: true } : { url: '', direct: false };
  }
  return { url: asset.url, direct: false };
};

// @route GET /api/talent/watch/:token
export const watchPage = asyncHandler(async (req, res) => {
  const a = await MarketingAsset.findOne({ 'talentApproval.token': String(req.params.token ?? '') }).lean();
  if (!a) return send(res, 404, page('Link not found', card('🔗', 'Link not found', 'This link is not valid, or it was already answered.')));
  const ta = a.talentApproval;
  if (ta.state === 'approved') return send(res, 200, page('Approved', card('✅', 'Thank you — approved', 'Team N will post it soon.')));
  if (ta.state === 'changes') return send(res, 200, page('Changes asked', card('✏️', 'Thank you', 'Your changes were sent to the editor. You will get the new version to watch.')));
  if (new Date(ta.expiresAt) < new Date()) return send(res, 410, page('Link expired', card('⏳', 'This link has expired', 'Ask Team N for a new one.')));
  const v = await playableUrl(a);
  if (!v.url) return send(res, 503, page('Not ready', card('⏳', 'The video is not ready to watch', 'Please try again in a little while, or ask Team N.')));
  const media = a.media === 'video' && v.direct ? `<video controls playsinline preload="metadata" class="media" src="${esc(v.url)}"></video>` : a.media === 'image' && v.direct ? `<img class="media" src="${esc(v.url)}" alt="">` : `<a class="btn" style="text-align:center;text-decoration:none" href="${esc(v.url)}" target="_blank" rel="noopener noreferrer">Open the video</a>`;
  const inner = `<div class="card"><h2>${esc(a.title)}</h2><p class="sub">Please watch it before Team N posts it.</p>${media}</div>
<form id="f" class="card" novalidate><div class="field"><label class="lb">Anything to change? <small>(needed only for changes)</small></label><textarea name="note" maxlength="500"></textarea></div>
<button class="btn" type="submit" name="action" value="approve">Approve</button>
<button class="btn ghost" type="submit" name="action" value="changes">Ask for changes</button>
<div id="formerr" class="formerr"></div></form>
${submitScript(`/api/talent/watch/${encodeURIComponent(req.params.token)}`)}`;
  return send(res, 200, page('Watch before posting', inner));
});

// @route POST /api/talent/watch/:token { action: 'approve' | 'changes', note }
export const watchAnswer = asyncHandler(async (req, res) => {
  const r = await answerWatch(req.params.token, req.body ?? {}, moveEdit);
  if (!r.ok) return res.status(r.code ?? 400).json({ message: r.message });
  res.json({ ok: true, state: r.state ?? null });
});

// ── the bride's finals ────────────────────────────────────────────────────────────────────────────────────────────────────────

// @route GET /api/talent/finals/:token
export const finalsPage = asyncHandler(async (req, res) => {
  const f = await finalsFor(req.params.token);
  if (!f) return send(res, 404, page('Link not found', card('🔗', 'Link not found', 'This link is not valid. Ask Team N for a new one.')));
  if (f.expired) return send(res, 410, page('Link expired', card('⏳', 'This link has expired', 'Finals pages are open for 30 days. Ask Team N for a new one.')));
  const items = f.items
    .map((i) => {
      const direct = /dropboxusercontent\.com|^https:\/\/[^/]*cloudinary\.com/i.test(i.url);
      const view = i.media === 'video' && direct ? `<video controls playsinline preload="metadata" class="media" src="${esc(i.url)}"></video>` : i.media === 'image' && direct ? `<img class="media" src="${esc(i.url)}" alt="">` : '';
      return `<div class="card"><h2>${esc(i.title)}</h2>${view}<a class="btn" style="text-align:center;text-decoration:none" href="${esc(i.url)}" target="_blank" rel="noopener noreferrer" ${direct ? 'download' : ''}>${direct ? 'Download' : 'Open'}</a></div>`;
    })
    .join('');
  return send(res, 200, page('Your finals', `<div class="card center"><h2>${esc(f.shoot.title)}</h2><p class="sub">${f.items.length} ready · open until ${esc(new Date(f.shoot.finalsShare.expiresAt).toISOString().slice(0, 10))}</p></div>${items || card('⏳', 'Nothing yet', 'Your videos will appear here.')}`));
});
