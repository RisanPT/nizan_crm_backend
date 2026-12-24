// The bride's booking page (public, no login; link from the verification / reminder message): every upcoming booking of hers in four
// steps — check it, fill in every detail, add the photos, confirm and send. Nothing can be sent while something is missing (the server
// checks the same: missingOf). What she types is kept on her phone until it is sent. Below it: "Need a change" and "Add an add-on".
// Self-contained HTML. Posts: routes/clientJourneyRoutes.js.
import { TEAM_N_LOGO } from '../assets/teamNLogo.js';
import { firstName } from './clientJourney.js';
import { CHANGE_TOPICS, EXTENSIONS, MAX_PER_KIND, OUTFITS, PHOTO_KINDS, addonsOf, missingOf, pageDays, waitingForCrm } from './bridalDetails.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const options = (map, chosen, empty) => `<option value="">${esc(empty)}</option>${Object.entries(map).map(([k, v]) => `<option value="${esc(k)}"${k === chosen ? ' selected' : ''}>${esc(v)}</option>`).join('')}`;

const CSS = `
:root{--brand:#7A1220;--ink:#2a1d20;--muted:#75676b;--line:#e6dadd;--bg:#f7f2ef;--ok:#1f7a45}
*{box-sizing:border-box}body{margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;background:var(--bg);color:var(--ink);line-height:1.5}
.hero{background:radial-gradient(120% 90% at 50% 0%,#9a1a2c 0%,var(--brand) 50%,#4A0B14 100%);color:#fff;text-align:center;padding:24px 20px 66px}
.logo{width:72px;height:72px;margin:0 auto 10px;background:#fff;border-radius:50%;padding:5px}.logo img{width:100%;height:100%;border-radius:50%;object-fit:contain}
.hero h1{margin:0;font-family:Georgia,serif;font-size:25px}.hero p{margin:6px auto 0;max-width:440px;opacity:.92;font-size:14.5px}
.wrap{max-width:600px;margin:-46px auto 0;padding:0 14px 40px}
.card{background:#fff;border-radius:16px;padding:16px;border:1px solid var(--line);box-shadow:0 8px 24px rgba(74,11,20,.07);margin-bottom:14px}
details>summary{list-style:none;cursor:pointer}details>summary::-webkit-details-marker{display:none}
.top{display:flex;align-items:center;gap:10px}.top>div{flex:1}.top b{font-family:Georgia,serif;font-size:18px;color:var(--brand);display:block}
.pill{display:inline-block;border-radius:999px;padding:4px 11px;font-size:12.5px;font-weight:700;background:#fdf0dc;color:#8a4b08}.pill.review{background:#e6eefc;color:#1d4a94}.pill.verified{background:#e2f4e9;color:var(--ok)}
.chev{width:10px;height:10px;border-right:2px solid var(--brand);border-bottom:2px solid var(--brand);transform:rotate(45deg);margin:0 6px 5px;transition:transform .2s}details[open] .chev{transform:rotate(225deg);margin-bottom:-4px}
.n{display:inline-flex;width:26px;height:26px;border-radius:50%;background:var(--brand);color:#fff;font-size:14px;align-items:center;justify-content:center;margin-right:8px;flex:none}
.step h2{display:flex;align-items:center}
.f.bad input,.f.bad select,.f.bad textarea{border-color:#b42318;background:#fff7f6}.f small{display:none;color:#b42318;font-size:12.5px;margin-top:3px}.f.bad small{display:block}
.quick{border:0;background:none;color:var(--brand);font:inherit;font-size:13.5px;font-weight:600;padding:8px 0;cursor:pointer;text-decoration:underline}
.tick{display:flex;gap:10px;align-items:flex-start;font-weight:600;font-size:14.5px}.tick input{width:22px;height:22px;flex:none;margin:0;accent-color:var(--brand)}
.bar{position:sticky;bottom:0;background:#fff;border:1px solid var(--line);border-radius:14px 14px 0 0;padding:10px 14px;font-size:13.5px;font-weight:600;box-shadow:0 -4px 16px rgba(74,11,20,.08);z-index:2}
.bar i{display:block;height:6px;border-radius:3px;background:#efe4e6;margin-top:6px;overflow:hidden}.bar i::after{content:'';display:block;height:100%;width:var(--w,0%);background:var(--ok);transition:width .3s}
h2{font-size:17px;margin:0 0 4px}h3{font-size:14.5px;margin:16px 0 6px;color:var(--brand)}
.muted{color:var(--muted);font-size:13.5px;margin:2px 0}
.day{border-left:3px solid var(--brand);padding:2px 0 2px 12px;margin:12px 0}
.day b{display:block}.row{display:flex;justify-content:space-between;gap:12px;padding:4px 0;font-size:14.5px}.row span:first-child{color:var(--muted)}.row span:last-child{text-align:right}
label{display:block;font-size:13.5px;font-weight:600;margin:12px 0 4px}label .muted{font-weight:400}
input,select,textarea{width:100%;border:1px solid #cdbfc3;border-radius:10px;padding:11px;font:inherit;font-size:16px;background:#fff;color:inherit}
textarea{min-height:80px}.two{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.btn{display:block;width:100%;margin-top:14px;border:0;border-radius:999px;padding:14px;font:inherit;font-weight:700;cursor:pointer;background:var(--brand);color:#fff}
.alt{background:#fff;color:var(--brand);border:2px solid var(--brand);padding:12px}.btn:disabled{opacity:.5}
.done{color:var(--ok);font-weight:600}.err{color:#b42318;font-size:14px;margin:8px 0 0}.err:empty,.say:empty{display:none}.say{color:var(--ok);font-weight:600;font-size:14.5px;margin:8px 0 0}
.pics{display:flex;flex-wrap:wrap;gap:8px}.pic{position:relative;width:88px}.pic img{width:88px;height:88px;object-fit:cover;border-radius:10px;border:1px solid var(--line);display:block}
.pic small{display:block;font-size:11.5px;color:var(--muted);text-align:center;line-height:1.3}.pic button{position:absolute;top:-6px;right:-6px;width:28px;height:28px;border-radius:50%;border:2px solid #fff;background:#2a1d20;color:#fff;font-size:15px;line-height:1;cursor:pointer}
.add{width:88px;height:88px;border:2px dashed #b99fa5;border-radius:10px;display:flex;align-items:center;justify-content:center;text-align:center;font-size:13px;font-weight:600;color:var(--brand);cursor:pointer;margin:0;position:relative}
.add input{position:absolute;inset:0;opacity:0;cursor:pointer}.add:focus-within{outline:3px solid #c98b95}
a{color:var(--brand)}[hidden]{display:none!important}ul{margin:4px 0 0;padding-left:20px;font-size:14.5px}
:focus-visible{outline:3px solid #c98b95;outline-offset:1px}`;

const shell = (hero, body, script = '') => `<!doctype html><html lang="en"><head>
<meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/>
<meta name="theme-color" content="#7A1220"/><meta name="robots" content="noindex"/><meta name="referrer" content="no-referrer"/>
<title>Your booking · Team N Makeovers</title><style>${CSS}</style></head><body>
<div class="hero"><div class="logo"><img src="${TEAM_N_LOGO}" alt="Team N Makeovers"></div>${hero}</div>
<div class="wrap">${body}</div>${script}</body></html>`;

export const journeyPageGone = (message) => shell('<h1>Team N Makeovers</h1>', `<div class="card" style="text-align:center"><p>${esc(message)}</p></div>`);

const step = (n, title, body) => `<div class="card step"><h2><span class="n">${n}</span>${title}</h2>${body}</div>`;
/** One field: [control] with its label and the line shown when it is left empty. */
const field = (id, label, control, need = 'Please fill this in.') => `<div class="f"><label for="${id}">${label}</label>${control}<small>${need}</small></div>`;

const known = (facts, days) => step(1, 'Check your booking', `
${days.map((d) => `<div class="day"><b>${esc(d.label)}</b>${esc(d.packages.join(', '))}<br><span class="muted">${d.start ? `Makeup starts ${esc(d.start)}` : 'Time to be confirmed'}${d.bookingMap ? ` · <a href="${esc(d.bookingMap)}" target="_blank" rel="noopener">Map</a>` : ''}</span></div>`).join('')}
<div class="row"><span>Venue</span><span>${esc(facts.venue)}</span></div>
${facts.addons.length ? `<div class="row"><span>Add-ons</span><span>${esc(facts.addons.join(', '))}</span></div>` : ''}
<div class="row"><span>Your artist</span><span>${esc(facts.leadsText)}</span></div>
<div class="row"><span>Total</span><span>${esc(facts.total)}</span></div><div class="row"><span>Advance paid</span><span>${esc(facts.advance)}</span></div>
${facts.discount ? `<div class="row"><span>Discount</span><span>${esc(facts.discount)}</span></div>` : ''}
<div class="row"><span>Balance</span><span><b>${esc(facts.balance)}</b></span></div>
<button type="button" class="quick" data-jump>Something is wrong? Ask for a change</button>`);

const PICK = 'Please choose one.';
const form = (id, booking, days, a) => {
  const f = (name) => `${id}-${name}`;
  const input = (name, key, value, more = '') => `<input id="${f(name)}" data-k="${key}" value="${esc(value)}" ${more}>`;
  const map = (name, value) => field(f(name), 'Google Maps link', input(name, 'mapUrl', value, 'type="url" inputmode="url" maxlength="600" placeholder="https://maps.app.goo.gl/…"'), 'Please paste the Google Maps link (it starts with https://).');
  const day = (d, i) => {
    const t = d.typed;
    return `<fieldset data-day="${esc(d.day)}" style="border:0;padding:0;margin:0"><h3>${esc(d.label)}</h3>
<div class="two">${field(f(`o${i}`), 'Outfit', `<select id="${f(`o${i}`)}" data-k="outfit">${options(OUTFITS, t.outfit, 'Choose')}</select>`, PICK)}${field(f(`g${i}`), 'Get-ready time', input(`g${i}`, 'getReady', t.getReady, 'type="time"'))}</div>
<div data-drape${t.outfit === 'saree' ? '' : ' hidden'}>${field(f(`d${i}`), 'Do you need saree draping?', `<select id="${f(`d${i}`)}" data-k="draping">${options({ yes: 'Yes', no: 'No' }, t.draping, 'Choose')}</select>`, PICK)}</div>
${field(f(`n${i}`), 'Outfit colour and style', input(`n${i}`, 'outfitNote', t.outfitNote, 'maxlength="300" placeholder="e.g. red Kanchipuram, gold border"'))}
${field(f(`p${i}`), 'Where will you get ready? <span class="muted">(house, hotel or hall)</span>', input(`p${i}`, 'place', t.place, 'maxlength="300"'))}${map(`m${i}`, t.mapUrl)}
${i ? '<button type="button" class="quick" data-same>Same place as the first day</button>' : ''}</fieldset>`;
  };
  const addon = (x, i) => {
    const t = a?.addons?.[i]?.service === x.service ? a.addons[i] : {};
    return `<fieldset data-addon="${esc(x.service)}" style="border:0;padding:0;margin:0"><h3>Add-on: ${esc(x.service)}${x.persons > 1 ? ` × ${x.persons}` : ''}</h3>
<div class="two">${field(f(`af${i}`), 'Start time', input(`af${i}`, 'from', t.from, 'type="time"'))}${field(f(`at${i}`), 'Finish by', input(`at${i}`, 'to', t.to, 'type="time"'))}</div>
${field(f(`ap${i}`), 'Place', input(`ap${i}`, 'place', t.place, 'maxlength="300"'))}${map(`am${i}`, t.mapUrl)}
<button type="button" class="quick" data-same>Same place as the first day</button></fieldset>`;
  };
  return step(2, 'Fill in your details', `<p class="muted">We plan your team and timing from these. Every field is needed.</p>
${days.map(day).join('')}${addonsOf(booking).map(addon).join('')}<h3>About you</h3>
${field(f('x'), 'Extra phone number <span class="muted">(a family member)</span>', `<input id="${f('x')}" type="tel" data-g="extraPhone" maxlength="20" value="${esc(a ? a.extraPhone : booking.secondaryContact)}">`, 'Please enter a phone number with at least 10 digits.')}
${field(f('e'), 'Hair extension', `<select id="${f('e')}" data-g="extension">${options(EXTENSIONS, a?.extension, 'Choose')}</select>`, PICK)}
${field(f('r'), 'Special requirements', `<textarea id="${f('r')}" data-g="requirements" maxlength="1500" placeholder="Allergies, skin concerns, anything we should know">${esc(a?.requirements)}</textarea>`)}
<button type="button" class="quick" data-none>I have no special requirements</button>`);
};

const STATUS = { pending: 'Being checked', approved: 'Approved ✓', rejected: 'Please send another' };
const pic = (p) => `<div class="pic" data-id="${esc(p._id)}" data-status="${esc(p.status)}"><img src="${esc(p.url)}" alt="" loading="lazy">${p.status === 'approved' ? '' : '<button type="button" aria-label="Remove this photo">×</button>'}<small>${STATUS[p.status]}${p.status === 'rejected' && p.reason ? `: ${esc(p.reason)}` : ''}</small></div>`;
const photos = (details) => step(3, 'Add your photos', `<p class="muted">At least one in each, up to ${MAX_PER_KIND}. Our team and your artist will see them.</p><div data-photos>
${Object.entries(PHOTO_KINDS).map(([kind, label]) => `<div class="f" data-need="${kind}"><h3>${esc(label)}</h3><div class="pics" data-kind="${kind}">${(details?.photos ?? []).filter((p) => p.kind === kind).map(pic).join('')}<label class="add"><span>+ Add</span><input type="file" accept="image/*" multiple aria-label="Add photos: ${esc(label)}"></label></div><small>Please add a photo here.</small></div>`).join('')}
<p class="err" role="alert"></p></div>`);

const confirm = (confirmed, sent) => step(4, 'Confirm and send', `<div class="f"><label class="tick"><input type="checkbox" data-ok${confirmed ? ' checked' : ''}><span>I have checked my booking. The dates, packages, venue and details are correct.</span></label><small>Please tick this to confirm.</small></div>
<button class="btn" type="submit">${sent ? 'Send my changes' : 'Confirm and send'}</button><p class="err" role="alert"></p><p class="say" role="status"></p>`);

const more = (id, addonNames) => `<div class="card"><h2>Need something else?</h2>
<button type="button" class="btn alt" data-open="change" aria-expanded="false">Ask for a change</button>
<form data-ask="change" hidden novalidate><label for="${id}-ct">What should change?</label><select id="${id}-ct" name="topic">${options(CHANGE_TOPICS, '', 'Choose')}</select>
<label for="${id}-cn">Tell us the change</label><textarea id="${id}-cn" name="note" maxlength="1000"></textarea><button class="btn" type="submit">Send request</button><p class="err" role="alert"></p></form><p class="say" data-said="change" role="status"></p>
${addonNames.length ? `<button type="button" class="btn alt" data-open="addon" aria-expanded="false">Add an add-on</button>
<form data-ask="addon" hidden novalidate><label for="${id}-as">Add-on</label><select id="${id}-as" name="service">${options(Object.fromEntries(addonNames.map((n) => [n, n])), '', 'Choose')}</select>
<div class="two"><div><label for="${id}-ap">How many people?</label><input id="${id}-ap" name="persons" type="number" min="1" max="50" value="1"></div><div><label for="${id}-aw">Date and time</label><input id="${id}-aw" name="when" maxlength="120"></div></div>
<label for="${id}-al">Place</label><input id="${id}-al" name="place" maxlength="300"><label for="${id}-an">Anything else?</label><input id="${id}-an" name="note" maxlength="500">
<p class="muted">Add-ons have extra charges. We will call you with the price and check that an artist is free.</p><button class="btn" type="submit">Ask for this add-on</button><p class="err" role="alert"></p></form><p class="say" data-said="addon" role="status"></p>` : ''}</div>`;

const SCRIPT = `<script>
(function(){
var base=location.pathname.replace(/\\/+$/,'');
function all(el,s){return Array.prototype.slice.call(el.querySelectorAll(s));}
function post(id,what,body){var file=body instanceof FormData;
 return fetch(base+'/'+id+'/'+what,{method:'POST',headers:file?{}:{'Content-Type':'application/json'},body:file?body:JSON.stringify(body)})
 .catch(function(){throw new Error('No internet? Please try again.');})
 .then(function(r){return r.json().catch(function(){return{};}).then(function(j){if(!r.ok)throw new Error(j.message||'Could not send. Please try again.');return j;});});}
function busy(btn,on){btn.disabled=on;}
function shrink(file){return new Promise(function(ok){
 if(!window.createImageBitmap||file.size<900000)return ok(file);
 createImageBitmap(file,{imageOrientation:'from-image'}).then(function(b){var k=Math.min(1,2000/Math.max(b.width,b.height));var c=document.createElement('canvas');
 c.width=Math.round(b.width*k);c.height=Math.round(b.height*k);c.getContext('2d').drawImage(b,0,0,c.width,c.height);
 c.toBlob(function(x){ok(x&&x.size<file.size?x:file);},'image/jpeg',0.88);}).catch(function(){ok(file);});});}
all(document,'[data-booking]').forEach(function(box){
 var id=box.getAttribute('data-booking');
 var f=box.querySelector('[data-form]'),say=f.querySelector('.say'),err=say.previousElementSibling,ok=f.querySelector('[data-ok]'),key='cj:'+id+':'+f.getAttribute('data-form');
 function fields(){return all(f,'[data-k],[data-g]').filter(function(i){return !i.closest('[hidden]');});}
 function good(i){var v=i.value.trim();if(i.type==='url')return /^https?:\\/\\/\\S+\\.\\S+/i.test(v);if(i.type==='tel'){var n=v.replace(/\\D/g,'').length;return n>=10&&n<=15;}return v!=='';}
 function hasPic(k){return all(k,'.pic').some(function(p){return p.getAttribute('data-status')!=='rejected';});}
 function check(show){var all_=fields().map(function(i){return[i,good(i)];}).concat(all(f,'[data-need]').map(function(k){return[k,hasPic(k)];}),[[ok,ok.checked]]);
  var done=all_.filter(function(x){return x[1];}).length,bar=f.querySelector('.bar');
  bar.querySelector('span').textContent=done===all_.length?'Everything is filled in.':done+' of '+all_.length+' done';bar.style.setProperty('--w',Math.round(done*100/all_.length)+'%');
  all_.forEach(function(x){var b=x[0].closest('.f');if(x[1])b.classList.remove('bad');else if(show)b.classList.add('bad');if(!x[0].matches('[data-need]'))x[0].setAttribute('aria-invalid',String(b.classList.contains('bad')));});
  return all_.filter(function(x){return !x[1];}).map(function(x){return x[0];});}
 function keep(){try{var o={};all(f,'[data-k],[data-g]').forEach(function(i){o[i.id]=i.value;});localStorage.setItem(key,JSON.stringify(o));}catch(e){}}
 function drapes(){all(f,'[data-k=outfit]').forEach(function(s){s.closest('fieldset').querySelector('[data-drape]').hidden=s.value!=='saree';});}
 try{var old=JSON.parse(localStorage.getItem(key)||'{}');all(f,'[data-k],[data-g]').forEach(function(i){if(typeof old[i.id]==='string'&&old[i.id])i.value=old[i.id];});}catch(e){}
 drapes();check(false);
 f.addEventListener('input',function(){say.textContent='';err.textContent='';drapes();keep();check(false);});
 f.addEventListener('change',function(){drapes();keep();check(false);});
 all(f,'[data-same]').forEach(function(b){b.addEventListener('click',function(){var one=f.querySelector('[data-day]'),me=b.closest('fieldset');
  ['place','mapUrl'].forEach(function(k){me.querySelector('[data-k='+k+']').value=one.querySelector('[data-k='+k+']').value;});keep();check(false);});});
 f.querySelector('[data-none]').addEventListener('click',function(){f.querySelector('[data-g=requirements]').value='None';keep();check(false);});
 box.querySelector('[data-jump]').addEventListener('click',function(){var b=box.querySelector('[data-open=change]');if(b.getAttribute('aria-expanded')!=='true')b.click();b.scrollIntoView({behavior:'smooth',block:'center'});});
 function group(el){var o={};all(el,'[data-k]').forEach(function(i){o[i.getAttribute('data-k')]=i.value;});return o;}
 f.addEventListener('submit',function(ev){ev.preventDefault();err.textContent='';say.textContent='';var left=check(true);
  if(left.length){err.textContent=left.length===1?'One thing is still missing. It is marked in red.':left.length+' things are still missing. They are marked in red.';
   left[0].scrollIntoView({behavior:'smooth',block:'center'});if(left[0].focus)left[0].focus({preventScroll:true});return;}
  var b=f.querySelector('button[type=submit]');busy(b,true);
  var d={confirmed:true,days:all(f,'[data-day]').map(function(x){var o=group(x);o.day=x.getAttribute('data-day');return o;}),
   addons:all(f,'[data-addon]').map(function(x){var o=group(x);o.service=x.getAttribute('data-addon');return o;})};
  all(f,'[data-g]').forEach(function(i){d[i.getAttribute('data-g')]=i.value;});
  post(id,'details',d).then(function(){try{localStorage.removeItem(key);}catch(e){}
   var p=box.querySelector('.pill');p.className='pill review';p.textContent='Sent, being checked';b.textContent='Send my changes';
   say.textContent='✓ Thank you! We have everything. Our team will check it. You can still change it here.';}).catch(function(x){err.textContent=x.message;}).then(function(){busy(b,false);});});
 var ph=box.querySelector('[data-photos]'),perr=ph.querySelector('.err');
 function wire(p){var b=p.querySelector('button');if(b)b.addEventListener('click',function(){perr.textContent='';busy(b,true);
  post(id,'photo/remove',{id:p.getAttribute('data-id')}).then(function(){p.remove();check(false);}).catch(function(x){perr.textContent=x.message;busy(b,false);});});}
 all(ph,'.pic').forEach(wire);
 all(ph,'input[type=file]').forEach(function(inp){inp.addEventListener('change',function(){
  var list=inp.closest('[data-kind]'),add=inp.closest('.add'),word=add.querySelector('span'),files=Array.prototype.slice.call(inp.files);inp.value='';perr.textContent='';inp.disabled=true;
  files.reduce(function(prev,file,n){return prev.then(function(){word.textContent='Sending '+(n+1)+'/'+files.length;return shrink(file);}).then(function(x){
   var fd=new FormData();fd.append('kind',list.getAttribute('data-kind'));fd.append('photo',x,x===file?file.name:'photo.jpg');return post(id,'photo',fd);}).then(function(j){
   var p=document.createElement('div');p.className='pic';p.setAttribute('data-status','pending');p.setAttribute('data-id',j.photo.id);
   var im=document.createElement('img');im.src=j.photo.url;im.alt='';var b=document.createElement('button');b.type='button';b.setAttribute('aria-label','Remove this photo');b.textContent='×';
   var s=document.createElement('small');s.textContent='Being checked';p.append(im,b,s);list.insertBefore(p,add);wire(p);check(false);});},Promise.resolve())
  .catch(function(x){perr.textContent=x.message;}).then(function(){word.textContent='+ Add';inp.disabled=false;});});});
 all(box,'[data-open]').forEach(function(b){b.addEventListener('click',function(){var k=box.querySelector('[data-ask='+b.getAttribute('data-open')+']');k.hidden=!k.hidden;b.setAttribute('aria-expanded',String(!k.hidden));
  if(!k.hidden)k.querySelector('select').focus({preventScroll:true});});});
 all(box,'[data-ask]').forEach(function(k){k.addEventListener('submit',function(ev){ev.preventDefault();var what=k.getAttribute('data-ask'),e=k.querySelector('.err'),b=k.querySelector('button[type=submit]'),o={};e.textContent='';busy(b,true);
  all(k,'[name]').forEach(function(i){o[i.name]=i.value;});
  post(id,what,o).then(function(){k.reset();k.hidden=true;box.querySelector('[data-open='+what+']').setAttribute('aria-expanded','false');
   box.querySelector('[data-said='+what+']').textContent='✓ We have your request. Our team will call you.';}).catch(function(x){e.textContent=x.message;}).then(function(){busy(b,false);});});});
});})();
</script>`;

/** Her page. [bookings] = [{ booking, facts, details }], the soonest first. */
export const journeyConfirmPage = ({ bookings, customerName = '', addonNames = [], supportPhone = '' }) => {
  const many = bookings.length > 1;
  // the first one she still has to do is open
  const open = Math.max(0, bookings.findIndex((b) => !b.details?.submittedAt || missingOf(b.details, b.booking).length > 0));
  const one = ({ booking, facts, details }, i) => {
    const id = `b${i}`;
    const days = pageDays(booking, details?.answers);
    const sent = Boolean(details?.submittedAt);
    const [cls, label] = !sent || missingOf(details, booking).length ? ['', 'Verification pending'] : waitingForCrm(details) ? ['review', 'Sent, being checked'] : ['verified', 'Verified ✓'];
    const confirmed = sent && details.confirmedKey === days[0]?.day;
    const pill = `<span class="pill ${cls}">${label}</span>`;
    const head = `<div class="top"><div>${many ? `<span class="muted">Booking ${i + 1} of ${bookings.length}</span>` : ''}<b>${esc(facts.datesText)}</b>${pill}</div>${many ? '<span class="chev"></span>' : ''}</div>`;
    const body = `<form data-form="${details?.rev ?? 0}" novalidate>${known(facts, days)}${form(id, booking, days, details?.answers)}${photos(details)}${confirm(confirmed, sent)}<div class="bar" aria-live="polite"><span></span><i></i></div></form>${more(id, addonNames)}`;
    return many
      ? `<details data-booking="${esc(booking._id)}"${i === open ? ' open' : ''}><summary class="card">${head}</summary>${body}</details>`
      : `<section data-booking="${esc(booking._id)}"><div class="card">${head}</div>${body}</section>`;
  };
  const hero = `<h1>${many ? 'Your bookings' : 'Your booking'}</h1><p>Hi ${esc(firstName(customerName))}, four short steps and we are ready for your day.</p>`;
  const keep = `<div class="card"><h2>Good to know</h2><h3>We bring</h3><ul><li>Hair extension, lashes and non-powered lens</li><li>Pins, U-pins and everything to secure your hair</li></ul>
<h3>Please keep ready</h3><ul><li>Your outfit and ornaments</li><li>Hair accessories and flowers</li></ul>${supportPhone ? `<p class="muted" style="margin-top:12px">Questions? Call <a href="tel:${esc(supportPhone.replace(/\s/g, ''))}">${esc(supportPhone)}</a>.</p>` : ''}</div>`;
  return shell(hero, `${bookings.map(one).join('')}${keep}`, SCRIPT);
};
