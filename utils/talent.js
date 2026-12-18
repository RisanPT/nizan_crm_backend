// TALENT — everyone in front of the camera (2026-12-17, Portfolio automation Phase 4). Pure — tests/talent.test.js.
//
//   • A shoot names its people as TALENT LINES: a bride (from her booking — never typed), a model, a celebrity, an influencer, others.
//   • Consent by kind: the BRIDE's comes from her booking (utils/postConsent.js — staff's answer + her review tick) and only WARNS;
//     a MODEL / INFLUENCER / OTHER needs a signed RELEASE; a CELEBRITY needs a signed AGREEMENT (an influencer may have one instead).
//   • RIGHTS of an output = the narrowest of the people in it: the earliest end day, the platforms all allow. Posting is BLOCKED when
//     someone has no release / agreement, the rights ended, or the platform is not allowed — a manager may override with a reason.
//   • Fees, phone numbers, emails and releases: Marketing managers, the Creative Director, Finance and admins only.

export const LINE_KINDS = ['bride', 'model', 'celebrity', 'influencer', 'other'];
export const KIND_LABELS = { bride: 'Bride', model: 'Model', celebrity: 'Celebrity', influencer: 'Influencer', other: 'Other' };
export const MAX_TALENT_LINES = 30;
export const RELEASE_DAYS = 14; // the signing page stays open this long
export const WATCH_DAYS = 7; // their "see it first" page
export const FINALS_DAYS = 30; // the bride's finals page
export const RIGHTS_WARN_DAYS = [30, 7];
export const PAST_AFTER_DAYS = 183; // no shoot for ~6 months → "worked with us"

const trim = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v ?? ''));
const isId = (v) => /^[a-f0-9]{24}$/i.test(String(v ?? ''));
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);

/** The number of a line key ("t7" → 7; anything else → 0). */
export const keyNumber = (key) => {
  const m = /^t(\d{1,6})$/.exec(String(key ?? ''));
  return m ? Number(m[1]) : 0;
};

/**
 * A short key for a new line ("t1", "t2"…): above every key in [lines] and above [seq] (the highest ever given on the shoot), so a
 * removed person's key — and their release — never passes to someone else (audit TL-4).
 */
export const nextKey = (lines = [], seq = 0) => `t${Math.max(Number(seq) || 0, ...lines.map((l) => keyNumber(l.key))) + 1}`;

/** Is [r] the same person as the line [l]? (a talent-list person by id, a bride by booking, anyone else by name) */
export const samePerson = (l, r) => {
  if (!l || !r) return false;
  if (l.talentId || r.talentId) return String(l.talentId ?? '') === String(r.talentId ?? '');
  if (l.bookingId || r.bookingId) return String(l.bookingId ?? '') === String(r.bookingId ?? '');
  const n = (x) => String(x ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  return n(l.name) === n(r.name);
};

/**
 * The talent lines sent by the app → the lines to keep, or why not. [old] = the shoot's lines now (a line keeps its key, release and
 * agreement; a fee sent by someone who may not see fees is ignored — the old one stays).
 */
export const cleanTalentLines = (raw, { old = [], canSeeFees = false, seq = 0 } = {}) => {
  if (!Array.isArray(raw)) return { ok: false, message: 'The talent list is not readable.' };
  if (raw.length > MAX_TALENT_LINES) return { ok: false, message: `Up to ${MAX_TALENT_LINES} people on one shoot.` };
  const byKey = new Map(old.map((l) => [l.key, l]));
  const out = [];
  const seen = new Set();
  const keysSent = new Set();
  for (const r of raw) {
    const kind = LINE_KINDS.includes(r?.kind) ? r.kind : null;
    if (!kind) return { ok: false, message: 'Say who each person is (bride, model, celebrity, influencer or other).' };
    // a key sent twice would hand one person's release to the other (audit TL-4)
    if (r.key) {
      if (keysSent.has(r.key)) return { ok: false, message: 'The list changed while you were editing it. Open it again.' };
      keysSent.add(r.key);
    }
    const talentId = kind !== 'bride' && isId(r.talentId) ? String(r.talentId) : null;
    const bookingId = kind === 'bride' && isId(r.bookingId) ? String(r.bookingId) : null;
    const name = trim(r.name, 120);
    // a bride is her booking's — a model or anyone else typed as a "bride" would skip their release (audit TL-3)
    if (kind === 'bride' && !bookingId) return { ok: false, message: 'A bride comes from her booking — pick the booking (someone else is added as a model or other).' };
    if (!talentId && !bookingId && !name) return { ok: false, message: 'Each person needs a name (or pick them from the Talent list).' };
    // the line keeps its key — and its release, agreement and fee — only while it is the same person (audit TL-4)
    const prev = r.key ? byKey.get(r.key) : null;
    const was = prev && prev.kind === kind && samePerson(prev, { talentId, bookingId, name: name || prev.name }) ? prev : null;
    const who = talentId ? `t:${talentId}` : bookingId ? `b:${bookingId}` : `n:${name.toLowerCase()}`;
    if (seen.has(who)) return { ok: false, message: `${name || 'Someone'} is on the list twice.` };
    seen.add(who);
    let fee = was ? was.fee ?? null : null;
    // a fee typed by someone who may not set fees is refused — never quietly dropped (audit TL-14)
    const sentFee = r.fee !== undefined && r.fee !== null && r.fee !== '' && Number(r.fee) !== Number(was?.fee ?? NaN);
    if (!canSeeFees && sentFee && kind !== 'bride' && Number(r.fee) > 0) return { ok: false, message: 'Only a Marketing Manager, the Creative Director or Finance sets a fee. Save without it and ask them.' };
    if (canSeeFees && r.fee !== undefined) {
      if (r.fee === null || r.fee === '') fee = null;
      else {
        const n = Number(r.fee);
        if (!Number.isFinite(n) || n < 0 || n > 1e8) return { ok: false, message: 'A fee must be an amount in rupees.' };
        fee = Math.round(n);
      }
    }
    out.push({
      key: was ? was.key : '',
      kind,
      talentId,
      bookingId,
      name,
      role: trim(r.role, 80),
      fee: kind === 'bride' ? null : fee,
      releaseId: was?.releaseId ?? null,
      agreementId: isId(r.agreementId) ? String(r.agreementId) : was?.agreementId ?? null,
    });
  }
  let top = Math.max(Number(seq) || 0, ...old.map((l) => keyNumber(l.key)));
  for (const l of out) {
    if (l.key) continue;
    top += 1;
    l.key = `t${top}`;
  }
  return { ok: true, value: out, seq: Math.max(top, ...out.map((l) => keyNumber(l.key))) };
};

/** A new Talent person sent without a kind: read it from their profession (audit TL-15 — all had become "celebrity"). */
export const kindFromProfession = (profession) => {
  const p = String(profession ?? '').toLowerCase();
  if (/\bmodel/.test(p)) return 'model';
  if (/influencer|creator|blogger|vlogger|youtuber/.test(p)) return 'influencer';
  if (/actor|actress|singer|celebrity|star|anchor|cricketer|athlete/.test(p)) return 'celebrity';
  return p ? 'other' : 'celebrity';
};

/** The talent-list people of [lines] (MarketingShoot.celebrityIds, kept in step). */
export const celebrityIdsOf = (lines = []) => [...new Set(lines.map((l) => l.talentId).filter(Boolean).map(String))];

/** The cost lines a shoot's talent fees make ("Talent: Riya", the celebrity's fee as a celebrity fee) — replacing the old ones. */
export const talentCostLines = (costLines = [], lines = []) => {
  const others = costLines.filter((c) => !c.talentKey);
  const fees = lines
    .filter((l) => l.kind !== 'bride' && Number(l.fee) > 0)
    .map((l) => ({ category: l.kind === 'celebrity' ? 'celebrity_fee' : 'talent', label: `Talent: ${l.name || 'unnamed'}`.slice(0, 120), amount: Number(l.fee), talentKey: l.key }));
  return [...others, ...fees];
};

/**
 * Where one person stands. [doc] = their signed release / agreement (or null); [bride] = consentOf(...) for a bride.
 * → { state: 'ok' | 'missing' | 'pending' | 'warn' | 'expired', label, until, platforms, mayTag, approvalNeeded, needs: 'release'|'agreement'|null }
 */
export const consentOf = (line, { release = null, agreement = null, bride = null, today }) => {
  if (line.kind === 'bride') {
    const yes = bride?.state === 'yes';
    // her recorded NO blocks (a manager may post anyway with a reason); not asked yet only warns (audit TL-16, Q1 default)
    const no = bride?.state === 'no';
    const label = yes ? 'She said yes to posting' : no ? 'She said no to posting' : 'Not asked about posting yet';
    return { state: yes ? 'ok' : no ? 'no' : 'warn', label, until: '', platforms: null, mayTag: !!bride?.mayTag, approvalNeeded: false, needs: null };
  }
  const needs = line.kind === 'celebrity' ? 'agreement' : 'release';
  // a celebrity: only an agreement; a model / influencer / other: a release, or an agreement (an influencer's collab). Of the signed
  // ones, a document still running wins over one that ended (audit TL-22: an ended agreement had beaten a fresh release)
  const live = (d) => !d.until || !today || d.until >= today;
  const signed = [agreement?.status === 'signed' ? agreement : null, needs === 'release' && release?.status === 'signed' ? release : null].filter(Boolean);
  const doc = signed.find(live) ?? signed[0] ?? null;
  if (!doc) {
    const pending = (needs === 'release' && release?.status === 'pending') || (agreement && agreement.status === 'draft');
    return { state: pending ? 'pending' : 'missing', label: pending ? (needs === 'release' ? 'Release sent, not signed' : 'Agreement not signed') : needs === 'release' ? 'No release' : 'No agreement', until: '', platforms: [], mayTag: false, approvalNeeded: false, needs };
  }
  const until = doc.until || '';
  if (until && today && until < today) return { state: 'expired', label: `Rights ended ${until}`, until, platforms: doc.platforms ?? [], mayTag: !!doc.mayTag, approvalNeeded: !!doc.approvalNeeded, needs };
  return { state: 'ok', label: until ? `Allowed until ${until}` : 'Allowed', until, platforms: doc.platforms ?? [], mayTag: doc.mayTag !== false, approvalNeeded: !!doc.approvalNeeded, needs: null };
};

/**
 * The rights of an output from the consents of the people in it ([{ name, kind, consent }]) — the narrowest:
 * → { until: '' | day, platforms: null (any) | [..], missing: [names], brideWarn, approvalNeeded: [names], expired }
 */
export const rightsOf = (people = [], today) => {
  let until = '';
  let platforms = null;
  const missing = [];
  const approvalNeeded = [];
  let brideWarn = false;
  let brideNo = false;
  let expired = false;
  for (const p of people) {
    const c = p.consent;
    if (p.kind === 'bride') {
      if (c.state === 'no') brideNo = true;
      else if (c.state !== 'ok') brideWarn = true;
      continue;
    }
    if (['missing', 'pending'].includes(c.state)) missing.push(p.name);
    if (c.state === 'expired') expired = true;
    if (c.until && (!until || c.until < until)) until = c.until;
    if (Array.isArray(c.platforms) && ['ok', 'expired'].includes(c.state)) platforms = platforms === null ? [...c.platforms] : platforms.filter((x) => c.platforms.includes(x));
    if (c.approvalNeeded) approvalNeeded.push(p.name);
  }
  if (until && today && until < today) expired = true;
  return { until, platforms, missing, brideWarn, brideNo, approvalNeeded, expired };
};

/**
 * May it be posted on [platform]? → { ok, block, warn, reasons[] } — block reasons stop it (a manager may override with a reason);
 * warn reasons are shown (the bride's OK — warned, never blocked).
 */
export const postingCheck = (rights, { platform = 'instagram', today } = {}) => {
  const reasons = [];
  const warn = [];
  if (!rights) return { ok: true, block: false, warn: false, reasons, warnings: warn };
  if (rights.missing?.length) reasons.push(`No signed release / agreement: ${rights.missing.join(', ')}.`);
  if (rights.expired || (rights.until && today && rights.until < today)) reasons.push(`The rights ended on ${rights.until}.`);
  if (Array.isArray(rights.platforms) && !rights.platforms.includes(platform)) reasons.push(`${platform[0].toUpperCase()}${platform.slice(1)} is not allowed by everyone in it.`);
  if (rights.brideNo) reasons.push('The bride said no to posting.');
  if (rights.brideWarn) warn.push('The bride has not said yes to posting.');
  return { ok: reasons.length === 0, block: reasons.length > 0, warn: warn.length > 0, reasons, warnings: warn };
};

/** An override of a blocked post: a manager, with a reason of 10+ characters. */
export const cleanOverride = (body = {}, { isManager }) => {
  if (!body.override) return { ok: false };
  if (!isManager) return { ok: false, message: 'Only a Marketing Manager or the Creative Director can post it anyway.', code: 403 };
  const reason = trim(body.overrideReason, 300);
  if (reason.length < 10) return { ok: false, message: 'Say why it may be posted anyway (a few words).', code: 400 };
  return { ok: true, reason };
};

/** What the release page asks to be filled: { signedName, agree, guardianName?, guardianSignedName? } → the signature or why not. */
export const cleanSignature = (body = {}, { isMinor = false, expectedName = '' } = {}) => {
  const signedName = trim(body.signedName, 120);
  if (signedName.length < 2) return { ok: false, message: 'Type your full name to sign.' };
  if (body.agree !== true) return { ok: false, message: 'Tick that you agree, then sign.' };
  const out = { signedName };
  if (isMinor) {
    out.guardianName = trim(body.guardianName, 120);
    out.guardianSignedName = trim(body.guardianSignedName, 120);
    if (out.guardianName.length < 2 || out.guardianSignedName.length < 2) return { ok: false, message: 'A parent or guardian must type their name and sign too.' };
  }
  // their own name: one whole word of it (3+ letters, or the whole of a shorter name) — no ID numbers asked, ever (audit TL-23: any
  // 2-letter part had passed)
  if (expectedName && !nameMatches(signedName, expectedName)) return { ok: false, message: `Sign with your own name (${expectedName}).` };
  return { ok: true, value: out };
};

/** Does a typed signature carry the person's name? A whole word of it — 3+ letters, or the whole of a name that is shorter. */
export const nameMatches = (signed, expected) => {
  const words = (x) => String(x ?? '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  const want = words(expected);
  if (!want.length) return true;
  const have = new Set(words(signed));
  const strong = want.filter((w) => w.length >= 3);
  return (strong.length ? strong : want).some((w) => have.has(w));
};

/** What the team asks in a release: platforms (from the allowed list), until (a day ahead, or none), tag, see-first. */
export const cleanReleaseTerms = (body = {}, allowed = [], today) => {
  const platforms = Array.isArray(body.platforms) ? [...new Set(body.platforms.filter((p) => allowed.includes(p)))] : ['instagram', 'facebook', 'website'];
  if (!platforms.length) return { ok: false, message: 'Pick at least one place it may be used.' };
  const until = trim(body.until, 10);
  if (until && (!isDay(until) || (today && until <= today))) return { ok: false, message: 'The end day must be a day after today (or none).' };
  return { ok: true, value: { platforms, until, mayTag: body.mayTag !== false, approvalNeeded: body.approvalNeeded === true } };
};

/** Active (a shoot in the last ~6 months or coming) / past — where a talent-list person stands now, from their shoots' days. */
export const relationshipStatus = (current, shootDays = [], today) => {
  if (current === 'do_not_contact') return 'do_not_contact';
  const recent = shootDays.some((d) => d >= addDays(today, -PAST_AFTER_DAYS));
  if (recent) return 'active';
  if (shootDays.length && ['active', 'in_talks', 'prospect'].includes(current)) return 'past';
  return current;
};

/** The same person on two shoots the same day → [{ name, day, shoots: [title, title] }]. [shoots] = [{ id, title, shootDate, talent }] */
export const talentClashes = (shoot, others = []) => {
  const out = [];
  for (const l of shoot.talent ?? []) {
    if (!l.talentId) continue;
    const same = others.filter((o) => String(o.id ?? o._id) !== String(shoot.id ?? shoot._id ?? '') && o.shootDate === shoot.shootDate && o.status !== 'cancelled' && (o.talent ?? []).some((x) => String(x.talentId) === String(l.talentId)));
    if (same.length) out.push({ name: l.name, day: shoot.shootDate, shoots: same.map((o) => o.title) });
  }
  return out;
};

/** Is today their birthday ([birthday] MM-DD)? */
export const isBirthday = (birthday, today) => !!birthday && today.slice(5) === birthday;

/** The rights warnings due today: 30 / 7 days before the end (each once — [warned] keys). → ['30'] | ['7'] | [] */
export const rightsWarningsDue = (rights, today) => {
  if (!rights?.until || rights.expired) return [];
  const left = daysBetween(today, rights.until);
  if (left < 0) return [];
  // the closest step only (inside 7 days the 30-day warning is past) — each once
  // keyed on the end day: a new end day warns again (audit TL-21)
  const step = [...RIGHTS_WARN_DAYS].sort((a, b) => a - b).find((d) => left <= d);
  return step && !(rights.warned ?? []).includes(`${step}:${rights.until}`) ? [String(step)] : [];
};

/** A model's average rating ([ratings] = [{ punctuality, onCamera }]) → 1 decimal, or null. */
export const averageRating = (ratings = []) => {
  const xs = ratings.flatMap((r) => [r.punctuality, r.onCamera].filter((n) => Number.isFinite(n)));
  return xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null;
};

/** The wa.me message staff send with a release link (they press Send themselves). */
export const releaseMessage = ({ name, shootTitle, shootDate, url }) =>
  `Hi ${name || ''}! Thank you for shooting with Team N Makeovers${shootTitle ? ` ("${shootTitle}"${shootDate ? `, ${shootDate}` : ''})` : ''}. Please read and sign your release here: ${url}`.replace(/\s+/g, ' ').trim();

export { addDays as _addDays, daysBetween as _daysBetween };
