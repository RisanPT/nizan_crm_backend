// An artist's Instagram handle (Employee.instagram) and the handles a post's caption tags (pure — tests/instagramHandle.test.js).
// Stored lower case, without the @: Instagram handles are 1–30 letters, digits, dots and underscores, and case does not matter.

const HANDLE = /^[a-z0-9._]{1,30}$/;

/**
 * What the artist typed → { ok, handle } ('' = cleared) or { ok: false, message }. Takes "@name", "name", or a profile link
 * ("https://www.instagram.com/name/?igsh=…").
 */
export const parseInstagramHandle = (raw) => {
  if (raw == null) return { ok: true, handle: '' };
  if (typeof raw !== 'string') return { ok: false, message: 'Type your Instagram handle, like @yourname.' };
  let v = raw.normalize('NFKC').trim();
  const link = v.match(/^(?:https?:\/\/)?(?:www\.|m\.)?instagram\.com\/([^/?#\s]+)/i);
  if (link) v = link[1];
  v = v.replace(/^@+/, '').replace(/\/+$/, '').toLowerCase();
  if (!v) return { ok: true, handle: '' };
  if (!HANDLE.test(v) || v.startsWith('.') || v.endsWith('.') || v.includes('..')) {
    return { ok: false, message: 'That is not an Instagram handle — use letters, numbers, dots and underscores (up to 30), like @team.n.makeup.' };
  }
  return { ok: true, handle: v };
};

/** The handles a caption tags with @ (lower case, each once, in order). An e-mail address ("a@b.com") is not a tag. */
export const handlesInCaption = (caption) => {
  if (typeof caption !== 'string' || !caption) return [];
  const out = [];
  for (const m of caption.normalize('NFKC').matchAll(/(^|[^\w.@])@([A-Za-z0-9._]{1,30})/g)) {
    const h = m[2].replace(/\.+$/, '').toLowerCase();
    if (h && HANDLE.test(h) && !out.includes(h)) out.push(h);
  }
  return out;
};
