// THE BRIDE'S DETAILS (2026-12-22 — pure; tests/bridalDetails.test.js): what her booking page asks, what is still missing, and what the
// CRM and the artists see. She only fills in what the CRM does not know; dates, package, venue and money come from the booking.
import { packagesOf, workDaysOf } from './galleryWorks.js';
import { VERIFY_DAYS, fmtDay, fmtTime, startTimeOn } from './clientJourney.js';
import { addDays } from './istDate.js';

export const PHOTO_KINDS = { bride: 'Your photo', outfit: 'Outfit', ornaments: 'Ornaments', hair: 'Hairstyle you like' };
export const OUTFITS = { saree: 'Saree', lehenga: 'Lehenga', gown: 'Gown', other: 'Other' };
export const EXTENSIONS = { none: 'Not needed', normal: 'Normal extension', long: 'Long extension', coloured: 'Coloured extension', unsure: 'Not sure, please advise' };
export const CHANGE_TOPICS = { date: 'Date', time: 'Time', venue: 'Venue', package: 'Package', other: 'Something else' };
export const MAX_PER_KIND = 6;
export const MAX_UPLOADS = 60; // over the life of one booking's page
export const MAX_VOICES = 10;

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const time = (v) => (HHMM.test(String(v ?? '')) ? String(v) : '');
const pick = (v, options) => (Object.hasOwn(options, String(v ?? '')) ? String(v) : '');
/** Only a web link (it is shown to staff as one to open). */
export const cleanLink = (v) => {
  const s = String(v ?? '').trim().slice(0, 600);
  if (!s) return '';
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : '';
  } catch {
    return '';
  }
};

/** The add-ons sold on [booking] (its own and its packages'), by name. */
export const addonsOf = (booking) =>
  [...(booking?.addons ?? []), ...(booking?.bookingItems ?? []).flatMap((it) => it?.addons ?? [])]
    .map((a) => ({ service: text(a?.service, 120), persons: Number(a?.persons) || 1 }))
    .filter((a) => a.service);

/** What she typed → { answers } or { error }. Days and add-ons that are not the booking's are dropped. */
export const parseAnswers = (raw, booking) => {
  const days = [];
  for (const day of workDaysOf(booking)) {
    const d = (Array.isArray(raw?.days) ? raw.days : []).find((x) => x?.day === day) ?? {};
    const link = String(d.mapUrl ?? '').trim();
    if (link && !cleanLink(link)) return { error: `${fmtDay(day)}: please paste the full Google Maps link (it starts with https://).` };
    const outfit = pick(d.outfit, OUTFITS);
    days.push({
      day,
      outfit,
      outfitNote: text(d.outfitNote, 300),
      draping: outfit === 'saree' && ['yes', 'no'].includes(d.draping) ? d.draping : '',
      getReady: time(d.getReady),
      place: text(d.place, 300),
      mapUrl: cleanLink(link),
    });
  }
  const typed = Array.isArray(raw?.addons) ? raw.addons : [];
  const addons = [];
  for (const [i, a] of addonsOf(booking).entries()) {
    const t = typed[i]?.service === a.service ? typed[i] : {};
    const link = String(t.mapUrl ?? '').trim();
    if (link && !cleanLink(link)) return { error: `${a.service}: please paste the full Google Maps link (it starts with https://).` };
    addons.push({ service: a.service, from: time(t.from), to: time(t.to), place: text(t.place, 300), mapUrl: cleanLink(link) });
  }
  const phone = String(raw?.extraPhone ?? '').replace(/[^\d+]/g, '');
  const digits = phone.replace(/\D/g, '').length;
  if (phone && (digits < 10 || digits > 15)) return { error: 'Please check the extra phone number.' };
  return { answers: { days, addons, extraPhone: phone, extension: pick(raw?.extension, EXTENSIONS), requirements: text(raw?.requirements, 1500) } };
};

const PHOTO_WORDS = { bride: 'your photo', outfit: 'outfit photo', ornaments: 'ornaments photo', hair: 'hairstyle photo' };

/** What she has not given yet, in words. Everything is needed: her page is only accepted when this is empty (user, 2026-12-23). */
export const missingOf = (details, booking) => {
  const a = details?.answers;
  const days = workDaysOf(booking).map((day) => (a?.days ?? []).find((d) => d.day === day) ?? {});
  const addons = addonsOf(booking).map((x, i) => (a?.addons?.[i]?.service === x.service ? a.addons[i] : {}));
  const out = [];
  const need = (missing, words) => missing && out.push(words);
  need(days.some((d) => !d.outfit), 'outfit');
  need(days.some((d) => d.outfit === 'saree' && !d.draping), 'saree draping');
  need(days.some((d) => !d.getReady), 'get-ready time');
  need(days.some((d) => !d.place || !d.mapUrl), 'get-ready location');
  need(days.some((d) => !d.outfitNote), 'outfit colour and style');
  need(addons.some((x) => !x.from || !x.to), 'add-on time');
  need(addons.some((x) => !x.place || !x.mapUrl), 'add-on location');
  need(!a?.extraPhone, 'extra phone number');
  need(!a?.extension, 'hair extension');
  need(!a?.requirements, 'special requirements');
  for (const kind of Object.keys(PHOTO_KINDS)) {
    need(!(details?.photos ?? []).some((p) => p.kind === kind && p.status !== 'rejected'), PHOTO_WORDS[kind]);
  }
  return out;
};

/** The missing list, short enough for one line of a WhatsApp message. */
export const shortMissing = (list) => (list.length > 4 ? `${list.slice(0, 3).join(', ')} and more` : list.join(', '));

/** Is something waiting for the CRM? Nothing is until she has submitted (photos are kept as she adds them). */
export const waitingForCrm = (details) =>
  Boolean(details?.submittedAt) && ((details.rev ?? 0) > (details.approvedRev ?? 0) || (details.photos ?? []).some((p) => p.status === 'pending'));

/**
 * Where [booking]'s verification stands (the CRM's label and filter):
 *   later     its message goes out 30 days before, not yet due      not_sent  due, but no message reached her
 *   pending   she has not submitted everything                      review    submitted, waiting for the CRM
 *   verified  submitted and approved
 */
export const verificationStatus = ({ details, booking, sent, today }) => {
  if (waitingForCrm(details)) return 'review';
  if (details?.submittedAt) return missingOf(details, booking).length ? 'pending' : 'verified';
  if (sent) return 'pending';
  return (workDaysOf(booking)[0] ?? '') > addDays(today, VERIFY_DAYS) ? 'later' : 'not_sent';
};

/** Answers as lines to read: [{ label, value, link? }] grouped by day, then the add-ons, then the rest. */
export const answerLines = (a) => {
  if (!a) return [];
  const groups = [];
  for (const d of a.days ?? []) {
    const rows = [];
    const outfit = [OUTFITS[d.outfit], d.outfitNote].filter(Boolean).join(' — ');
    if (outfit) rows.push({ label: 'Outfit', value: outfit });
    if (d.draping) rows.push({ label: 'Saree draping', value: d.draping === 'yes' ? 'Needed' : 'Not needed' });
    if (d.getReady) rows.push({ label: 'Get-ready time', value: fmtTime(d.getReady) });
    if (d.place || d.mapUrl) rows.push({ label: 'Location', value: d.place || 'Map link', link: d.mapUrl || '' });
    if (rows.length) groups.push({ title: fmtDay(d.day), rows });
  }
  for (const x of a.addons ?? []) {
    const rows = [];
    const when = [fmtTime(x.from), fmtTime(x.to)].filter(Boolean).join(' to ');
    if (when) rows.push({ label: 'Time', value: when });
    if (x.place || x.mapUrl) rows.push({ label: 'Location', value: x.place || 'Map link', link: x.mapUrl || '' });
    if (rows.length) groups.push({ title: `Add-on: ${x.service}`, rows });
  }
  const rest = [];
  if (a.extraPhone) rest.push({ label: 'Extra number', value: a.extraPhone });
  if (a.extension) rest.push({ label: 'Hair extension', value: EXTENSIONS[a.extension] ?? a.extension });
  if (a.requirements) rest.push({ label: 'Special requirements', value: a.requirements });
  if (rest.length) groups.push({ title: 'General', rows: rest });
  return groups;
};

const photoView = (p) => ({ id: String(p._id), kind: p.kind, label: p.kind === 'bride' ? 'Bride' : p.kind === 'hair' ? 'Hairstyle reference' : PHOTO_KINDS[p.kind], url: p.url, status: p.status, reason: p.reason ?? '' });
const voiceView = (v) => ({ id: String(v._id), url: v.url, durationMs: v.durationMs ?? 0, day: v.day ?? '', dayLabel: v.day ? fmtDay(v.day) : '', byName: v.byName ?? '', at: v.at });

/** What the CRM's card shows. */
export const crmView = (details, booking) => {
  const d = details ?? {};
  const version = d.version ?? 0;
  return {
    submittedAt: d.submittedAt ?? null,
    rev: d.rev ?? 0,
    answersWaiting: (d.rev ?? 0) > (d.approvedRev ?? 0),
    answers: answerLines(d.answers),
    approvedAt: d.approvedAt ?? null,
    approvedByName: d.approvedByName ?? '',
    photos: (d.photos ?? []).map(photoView),
    voices: (d.voices ?? []).map(voiceView),
    missing: missingOf(d, booking),
    waiting: waitingForCrm(d),
    confirmedAt: d.confirmedKey && d.confirmedKey === workDaysOf(booking)[0] ? d.confirmedAt : null,
    requests: (d.requests ?? []).map((r) => ({ kind: r.kind, topic: r.topic ?? '', note: r.note ?? '', at: r.at, caseId: r.caseId ? String(r.caseId) : '' })),
    days: workDaysOf(booking).map((day) => ({ day, label: fmtDay(day) })),
    checks: (d.checks ?? []).map((c) => ({ name: c.name ?? '', at: c.at, current: c.version === version })),
  };
};

/** What the artists see: only what the CRM approved, and the CRM's voice notes. */
export const artistView = (details, employeeId = '') => {
  const d = details ?? {};
  const version = d.version ?? 0;
  const mine = (d.checks ?? []).find((c) => String(c.employeeId) === String(employeeId));
  return {
    version,
    answers: answerLines(d.approved),
    photos: (d.photos ?? []).filter((p) => p.status === 'approved').map(photoView),
    voices: (d.voices ?? []).map(voiceView),
    checkedAt: version > 0 && mine?.version === version ? mine.at : null,
  };
};

/** The page's day rows: what the booking knows, with what she typed before (else the booking's start time) filled in. */
export const pageDays = (booking, answers) =>
  workDaysOf(booking).map((day) => {
    const typed = (answers?.days ?? []).find((d) => d.day === day) ?? {};
    const items = booking?.bookingItems ?? [];
    const onDay = packagesOf(booking).map((p, i) => ({ p, it: items[i] })).filter(({ p }) => p.days.includes(day));
    const start = startTimeOn(booking, day);
    const map = cleanLink(onDay.find(({ it }) => it?.mapUrl)?.it.mapUrl || booking?.mapUrl);
    return { day, label: fmtDay(day), packages: onDay.map(({ p }) => p.label), start: start ? fmtTime(start) : '', bookingMap: map, typed: { ...typed, getReady: typed.getReady || start, place: typed.place || text(booking?.address, 300), mapUrl: typed.mapUrl || map } };
  });
