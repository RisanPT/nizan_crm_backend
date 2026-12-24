// The client's INSTANT REVIEW page (public, no login): 5 stars for the artist, 5 for the makeup, a note → then a big 4-digit code
// she gives the artist to close the work. Self-contained HTML (the API serves no static files), same colours as the detailed review.
import { TEAM_N_LOGO } from '../assets/teamNLogo.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const first = (n) => String(n ?? '').trim().split(/\s+/)[0] || 'there';

const shell = (title, inner, script = '') => `<!doctype html><html lang="en"><head>
<meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/>
<meta name="theme-color" content="#7A1220"/><meta name="robots" content="noindex"/>
<title>${esc(title)} · Team N Makeovers</title>
<style>
:root{--brand:#7A1220;--gold:#C9A66B;--ink:#2a1d20;--muted:#85777b;--line:#ebe1e3;--soft:#fbf3f4;--bg:#f7f2ef}
*{box-sizing:border-box}body{margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;background:var(--bg);color:var(--ink);line-height:1.5}
.hero{background:radial-gradient(120% 90% at 50% 0%,#9a1a2c 0%,var(--brand) 50%,#4A0B14 100%);color:#fff;text-align:center;padding:26px 20px 70px}
.logo{width:76px;height:76px;margin:0 auto 10px;background:#fff;border-radius:50%;padding:5px}.logo img{width:100%;height:100%;border-radius:50%;object-fit:contain}
.hero h1{margin:0;font-family:Georgia,serif;font-size:26px}.hero p{margin:6px auto 0;max-width:420px;opacity:.9;font-size:14.5px}
.wrap{max-width:520px;margin:-50px auto 0;padding:0 16px 40px}
.card{background:#fff;border-radius:18px;padding:20px 18px;border:1px solid var(--line);box-shadow:0 10px 28px rgba(74,11,20,.08);margin-bottom:14px}
.q{font-weight:700;margin:0 0 8px}.stars{display:flex;gap:6px;justify-content:center;margin-bottom:18px}
.stars button{background:none;border:0;font-size:40px;line-height:1;color:#e3d6d9;cursor:pointer;padding:2px;min-width:44px;min-height:44px}
.stars button.on{color:var(--gold)}.stars button:focus-visible{outline:2px solid var(--brand);border-radius:8px}
textarea{width:100%;min-height:90px;border:1px solid var(--line);border-radius:12px;padding:10px;font:inherit;resize:vertical}
.btn{display:block;width:100%;margin-top:16px;background:var(--brand);color:#fff;border:0;border-radius:999px;padding:14px;font-size:16px;font-weight:700;cursor:pointer}
.btn:disabled{opacity:.5;cursor:default}.err{color:#b42318;font-size:14px;min-height:20px;margin-top:8px;text-align:center}
.code{font-size:52px;letter-spacing:14px;font-weight:800;color:var(--brand);text-align:center;margin:10px 0 4px;font-variant-numeric:tabular-nums}
.muted{color:var(--muted);font-size:14px;text-align:center}.center{text-align:center}
</style></head><body>
<div class="hero"><div class="logo"><img src="${TEAM_N_LOGO}" alt="Team N Makeovers"></div>${inner.hero}</div>
<div class="wrap">${inner.body}</div>${script}</body></html>`;

export const instantReviewGone = (message) =>
  shell('Review', { hero: '<h1>Team N Makeovers</h1>', body: `<div class="card center"><p>${esc(message)}</p></div>` });

const codeCard = (otp) => `<div class="card center"><p class="q">Thank you! Please show this code to your artist</p>
<div class="code" id="code">${esc(otp)}</div><p class="muted">It closes today's work. Keep this page open until the artist has entered it.</p></div>`;

/** The page for [visit]: the form, the code (already submitted, not closed yet) or a thank-you (closed). */
export const instantReviewPage = ({ visit, customerName }) => {
  const hero = `<h1>How was your makeup?</h1><p>Hi ${esc(first(customerName))}, a quick review of today's work by ${esc(visit.leadName || 'your artist')}.</p>`;
  if (visit.closedAt) {
    return shell('Thank you', { hero, body: '<div class="card center"><p class="q">Thank you — your review is saved.</p><p class="muted">We wish you a beautiful day!</p></div>' });
  }
  if (visit.review?.submittedAt) return shell('Your code', { hero, body: codeCard(visit.completionGate?.otp ?? '') });

  const stars = (name, label) => `<p class="q" id="${name}-l">${label}</p>
<div class="stars" role="radiogroup" aria-labelledby="${name}-l" data-name="${name}">${[1, 2, 3, 4, 5]
    .map((n) => `<button type="button" role="radio" aria-checked="false" aria-label="${n} star${n > 1 ? 's' : ''}" data-v="${n}">★</button>`)
    .join('')}</div>`;
  const body = `<div class="card" id="form">${stars('artistRating', 'Your artist')}${stars('makeupRating', 'Your makeup')}
<p class="q"><label for="note">Anything to tell us? (optional)</label></p><textarea id="note" maxlength="1000"></textarea>
<button class="btn" id="send" disabled>Submit review</button><p class="muted" style="margin:10px 0 0">After you submit, please show the screen to your artist.</p><div class="err" id="err" role="alert"></div></div>`;
  const script = `<script>
(function(){var v={artistRating:0,makeupRating:0};var send=document.getElementById('send');
document.querySelectorAll('.stars').forEach(function(g){var name=g.getAttribute('data-name');var bs=g.querySelectorAll('button');
bs.forEach(function(b){b.addEventListener('click',function(){var n=+b.getAttribute('data-v');v[name]=n;
bs.forEach(function(x){var on=+x.getAttribute('data-v')<=n;x.classList.toggle('on',on);x.setAttribute('aria-checked',+x.getAttribute('data-v')===n?'true':'false');});
send.disabled=!(v.artistRating&&v.makeupRating);});});});
send.addEventListener('click',function(){send.disabled=true;send.textContent='Sending…';var err=document.getElementById('err');err.textContent='';
fetch(location.pathname,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({artistRating:v.artistRating,makeupRating:v.makeupRating,note:document.getElementById('note').value})})
.then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j};});}).then(function(x){
if(x.ok&&x.j.done){location.reload();return;}
if(x.ok&&x.j.otp){var f=document.getElementById('form');f.outerHTML=${JSON.stringify(codeCard('__OTP__'))}.replace('__OTP__',String(x.j.otp).replace(/[^0-9]/g,''));return;}
err.textContent=(x.j&&x.j.message)||'Could not send. Please try again.';send.disabled=false;send.textContent='Submit review';})
.catch(function(){err.textContent='No internet? Please try again.';send.disabled=false;send.textContent='Submit review';});});})();
</script>`;
  return shell('Review', { hero, body }, script);
};
