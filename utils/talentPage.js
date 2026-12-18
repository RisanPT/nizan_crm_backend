// The look of the PUBLIC talent pages (release, "see it first", a bride's finals) — Team N Makeovers' burgundy, like the booking form.
// Its own copy on purpose: controllers/bookingFormController.js pulls in the booking and upload code (config/cloudinary.js, which
// loads the server's .env), and these pages need none of that. Pure.
import { TEAM_N_LOGO } from '../assets/teamNLogo.js';

export const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export const talentPage = (title, inner) => `<!doctype html><html lang="en"><head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/>
<meta name="theme-color" content="#7A1220"/>
<meta name="robots" content="noindex,nofollow"/>
<meta name="referrer" content="no-referrer"/>
<title>${esc(title)} · Team N Makeovers</title>
<style>
:root{--brand:#7A1220;--brand-dk:#4A0B14;--gold:#C9A66B;--ink:#2a1d20;--muted:#85777b;--line:#ebe1e3;--bg:#f7f2ef;--err:#b3261e}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;background:var(--bg);color:var(--ink);line-height:1.5}
h1,h2{font-family:Georgia,'Times New Roman',serif}
.hero{position:relative;background:radial-gradient(120% 90% at 50% 0%,#9a1a2c 0%,var(--brand) 45%,var(--brand-dk) 100%);color:#fff;text-align:center;padding:30px 20px 80px;overflow:hidden}
.hero:after{content:'';position:absolute;inset:auto -20% -60px;height:120px;background:var(--bg);border-radius:50% 50% 0 0/100% 100% 0 0}
.logo{width:84px;height:84px;margin:0 auto 12px;background:#fff;border-radius:50%;padding:6px;box-shadow:0 10px 30px rgba(0,0,0,.28),0 0 0 4px rgba(201,166,107,.45)}
.logo img{width:100%;height:100%;object-fit:contain;border-radius:50%;display:block}
.eyebrow{display:inline-block;font-size:11px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:var(--gold);margin-bottom:6px}
.hero h1{margin:0;font-size:clamp(24px,6vw,34px);line-height:1.15}
.wrap{max-width:640px;margin:-56px auto 0;padding:0 16px 56px;position:relative;z-index:1}
.card{background:#fff;border-radius:18px;padding:20px 18px;margin-top:14px;border:1px solid var(--line);box-shadow:0 2px 10px rgba(74,11,20,.05)}
.card h2{margin:0 0 4px;font-size:19px}
.sub{margin:0 0 14px;font-size:13px;color:var(--muted)}
.field{margin-top:14px}
label.lb{display:block;font-size:14px;font-weight:600;margin-bottom:6px}
label.lb small{font-weight:500;color:var(--muted)}
input[type=text],textarea{width:100%;font:inherit;font-size:16px;color:var(--ink);background:#fff;border:1.5px solid var(--line);border-radius:12px;padding:12px 13px;outline:none;-webkit-appearance:none;appearance:none}
textarea{min-height:76px;resize:vertical}
input:focus,textarea:focus{border-color:var(--brand);box-shadow:0 0 0 3px rgba(122,18,32,.12)}
.note{background:#fff8ec;border:1px solid #f0dfbf;border-radius:14px;padding:13px 14px;font-size:14px;color:#5b4520}
.note p{margin:0}.note p+p{margin-top:8px}
.tick{display:flex;gap:10px;align-items:flex-start;margin-top:14px;font-size:14px;cursor:pointer}
.tick input{width:22px;height:22px;flex:none;margin:0;accent-color:var(--brand)}
.btn{display:block;width:100%;margin-top:14px;font:inherit;font-size:16px;font-weight:700;color:#fff;background:linear-gradient(135deg,var(--brand),var(--brand-dk));border:none;border-radius:14px;padding:15px;cursor:pointer;box-shadow:0 10px 24px rgba(122,18,32,.25)}
.btn.ghost{background:#fff;color:var(--brand);border:1.5px solid var(--brand);box-shadow:none}
.btn[disabled]{opacity:.6;cursor:default}
.formerr{display:none;margin-top:12px;color:var(--err);font-size:13.5px;text-align:center}
.hint{font-size:12.5px;color:var(--muted);margin-top:10px}
.center{text-align:center}.center .big{font-size:44px;line-height:1;margin-bottom:8px}
.media{width:100%;border-radius:12px;background:#000;display:block}
.foot{text-align:center;font-size:12px;color:var(--muted);margin-top:22px}
</style></head><body>
<div class="hero"><div class="logo"><img src="${TEAM_N_LOGO}" alt="Team N Makeovers"></div><div class="eyebrow">Team N Makeovers</div><h1>${esc(title)}</h1></div>
<div class="wrap">${inner}<div class="foot">Team N Makeovers · This page is private to you — please don’t share the link.</div></div>
</body></html>`;
