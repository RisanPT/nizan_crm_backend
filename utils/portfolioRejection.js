// Rejecting an artist's work in the portfolio — the rules (pure; tests/portfolioRejection.test.js). Model: models/PortfolioRejection.js;
// routes: /api/artist-portfolio (controllers/artistPortfolioController.js).
//   - The Artist Head, the Creative Director or management (canHeadReview — never her own work) rejects ONE artist's work on ONE booking,
//     with the reasons (at least one) and a note. She is told why.
//   - While it is open (rejected, or sent again and not yet checked) her finished work of that booking is out of the portfolio for
//     everyone else: Other Artists, the Artist Gallery for Marketing and leadership, and the peer reviews. The reviewers above the
//     artists still see it, marked.
//   - She adds better photos (or says what she changed) and sends it again; it comes back to the head's queue, who accepts it (back in
//     the portfolio) or rejects it again (the next round).
const idOf = (v) => (v == null ? '' : String(v._id ?? v));

export const REJECTION_REASONS = [
  { key: 'photos_unclear', label: 'Photos blurry, dark or badly lit' },
  { key: 'photos_missing', label: 'Not enough photos or angles' },
  { key: 'look_finish', label: 'The look is not finished to our standard' },
  { key: 'wrong_files', label: 'Wrong or mixed-up files' },
  { key: 'other', label: 'Something else' },
];
// ONE photo or video kept out of the gallery (models/PortfolioItem.js status 'rejected'): the Creative Director marks it while adding it
// (or later; the Artist Head too). It stays in her own portfolio, marked, and in the Training list for the heads — what not to do, and
// why. Its reasons are about the picture or the film itself.
export const ITEM_REJECTION_REASONS = [
  { key: 'look_finish', label: 'The look is not finished to our standard' },
  { key: 'quality', label: 'Blurry, dark or badly lit' },
  { key: 'angles', label: 'Bad framing or angles' },
  { key: 'editing', label: 'Editing (colour, cuts, music)' },
  { key: 'wrong_file', label: 'Wrong or mixed-up file' },
  { key: 'other', label: 'Something else' },
];
export const REJECTION_STATES = ['rejected', 'resubmitted', 'accepted'];
/** Out of the portfolio: rejected, or sent again and not yet checked. */
export const OPEN_REJECTION_STATES = ['rejected', 'resubmitted'];
export const MAX_REJECTION_NOTE = 500;
/** Sent again with no new files: she says what she changed, in at least this many characters. */
export const MIN_RESUBMIT_NOTE = 5;

export const STATE_LABELS = {
  rejected: 'Rejected — waiting for the artist',
  resubmitted: 'Sent again — waiting for a check',
  accepted: 'Accepted',
};
export const HISTORY_LABELS = { rejected: 'Rejected', resubmitted: 'Sent again', accepted: 'Accepted' };

const fail = (message, status = 400) => ({ ok: false, message, status });
const labelOf = (key) => REJECTION_REASONS.find((r) => r.key === key)?.label ?? key;
const itemLabelOf = (key) => ITEM_REJECTION_REASONS.find((r) => r.key === key)?.label ?? key;

export const isOpenRejection = (r) => OPEN_REJECTION_STATES.includes(r?.state);

const noteOf = (v, what) => {
  if (v === undefined || v === null) return { ok: true, value: '' };
  if (typeof v !== 'string') return fail(`${what} must be text.`);
  const t = v.trim();
  return t.length > MAX_REJECTION_NOTE ? fail(`Keep ${what.toLowerCase()} to ${MAX_REJECTION_NOTE} characters.`) : { ok: true, value: t };
};

/** A note as sent (optional; text, at most MAX_REJECTION_NOTE characters) → { ok, value } or a refusal. */
export const cleanNote = (v) => noteOf(v, 'The note');

/**
 * A rejection as sent ({ reasons: ['photos_unclear', …] | 'photos_unclear', note }) → { ok, value: { reasons, note } } or a refusal.
 * [list] = the reasons it may give (a whole work's by default; ITEM_REJECTION_REASONS for one photo or video).
 */
export const cleanRejection = (body, list = REJECTION_REASONS) => {
  const b = body && typeof body === 'object' ? body : {};
  const raw = Array.isArray(b.reasons) ? b.reasons : b.reasons == null || b.reasons === '' ? [] : [b.reasons];
  const reasons = [...new Set(raw.map((r) => String(r ?? '').trim()).filter(Boolean))];
  const unknown = reasons.filter((r) => !list.some((x) => x.key === r));
  if (unknown.length) return fail(`Not a reason: ${unknown.join(', ')}.`);
  if (!reasons.length) return fail('Pick at least one reason, so she knows what to change.');
  const note = noteOf(b.note, 'The note');
  if (!note.ok) return note;
  if (reasons.includes('other') && note.value.length < 3) return fail('Say what is wrong ("Something else" needs a note).');
  // in the list's order, whatever order they were picked in
  return { ok: true, value: { reasons: list.map((r) => r.key).filter((k) => reasons.includes(k)), note: note.value } };
};

/**
 * What the one adding a photo / video decided ({ outcome: 'approved' | 'rejected', reasons, note }) → { ok, value: { rejected, reasons,
 * note } } or a refusal. Nothing said = approved (into the gallery, as before).
 */
export const cleanOutcome = (body) => {
  const b = body && typeof body === 'object' ? body : {};
  const outcome = String(b.outcome ?? 'approved').trim().toLowerCase() || 'approved';
  if (outcome === 'approved') return { ok: true, value: { rejected: false, reasons: [], note: '' } };
  if (outcome !== 'rejected') return fail('Choose Approved or Rejected.');
  const r = cleanRejection(b, ITEM_REJECTION_REASONS);
  return r.ok ? { ok: true, value: { rejected: true, ...r.value } } : r;
};

/** A rejected photo / video's why, as the app shows it → { reasons: [{ key, label }], note, byName, at } (null when it is not rejected). */
export const itemRejectionView = (it) => {
  if (it?.status !== 'rejected' || !it.rejection) return null;
  const r = it.rejection;
  return {
    reasons: (r.reasons ?? []).map((key) => ({ key, label: itemLabelOf(key) })),
    note: r.note ?? '',
    byName: r.byName ?? '',
    at: r.at ?? null,
  };
};

/** The reasons of one photo / video in words, for the notification. */
export const itemReasonsText = (keys) => (keys ?? []).map(itemLabelOf).join('; ');

/** May [decision] ('reject' | 'accept') be made on the work's rejection as it stands ([current], or null)? → { ok } or a refusal. */
export const checkDecision = ({ current, decision }) => {
  if (decision === 'reject') {
    if (current?.state === 'rejected') return fail('This work is already rejected — it is waiting for the artist to send it again.', 409);
    return { ok: true };
  }
  if (decision === 'accept') {
    if (!isOpenRejection(current)) return fail('This work is not rejected — there is nothing to accept.', 409);
    return { ok: true };
  }
  return fail('Choose reject or accept.');
};

/**
 * Why the artist may not send her rejected work again (null = she may). [changedSince] = files or links were added to the work since it
 * was rejected; otherwise she says what she changed ([note], at least MIN_RESUBMIT_NOTE characters).
 */
export const resubmitRefusal = ({ current, changedSince = false, note = '' }) => {
  if (current?.state === 'resubmitted') return fail('You sent it again already — it is waiting for the Artist Head.', 409);
  if (current?.state !== 'rejected') return fail('This work was not rejected.', 409);
  const n = noteOf(note, 'The note');
  if (!n.ok) return n;
  if (!changedSince && n.value.length < MIN_RESUBMIT_NOTE) return fail('Add the better photos first — or say what you changed.');
  return null;
};

/** The work's rejection as the screens show it (null = never rejected). */
export const rejectionView = (r) => {
  if (!r) return null;
  return {
    state: r.state,
    label: STATE_LABELS[r.state] ?? r.state,
    open: isOpenRejection(r),
    reasons: (r.reasons ?? []).map((key) => ({ key, label: labelOf(key) })),
    note: r.note ?? '',
    byName: r.rejectedByName ?? '',
    at: r.rejectedAt ?? null,
    round: r.round ?? 1,
    resubmittedAt: r.resubmittedAt ?? null,
    resubmitNote: r.resubmitNote ?? '',
    decidedByName: r.decidedByName ?? '',
    decidedAt: r.decidedAt ?? null,
    history: [...(r.history ?? [])]
      .reverse()
      .slice(0, 12)
      .map((h) => ({ at: h.at ?? null, action: h.action, label: HISTORY_LABELS[h.action] ?? h.action, byName: h.byName ?? '', reasons: (h.reasons ?? []).map(labelOf), note: h.note ?? '' })),
  };
};

/** "Photos blurry…; Not enough photos…" — the reasons in words, for a notification. */
export const reasonsText = (keys) => (keys ?? []).map(labelOf).join('; ');

/**
 * The open rejections ([{ bookingId, artistId }]) as a query that leaves their finished work out: a post (or Dropbox work) of that
 * booking credited to that artist. null when nothing is open. The ids stay as they came (an aggregate does not cast).
 */
export const hideRejectedFilter = (open) => {
  const pairs = (open ?? []).filter((r) => r?.bookingId && r?.artistId);
  return pairs.length ? { $nor: pairs.map((r) => ({ bookingId: r.bookingId, artistIds: r.artistId })) } : null;
};

/** Is [post] (bookingId, artistIds) the finished work of an open rejection in [open]? */
export const isRejectedPost = (post, open) => {
  const bid = idOf(post?.bookingId);
  if (!bid) return false;
  const credited = new Set((post?.artistIds ?? []).map(idOf));
  return (open ?? []).some((r) => idOf(r.bookingId) === bid && credited.has(idOf(r.artistId)));
};
