// The picture of a credited post, KEPT. Instagram's picture links (thumbnail_url / media_url) expire after a few days and the sync only
// re-reads the last 30 days, so a post in an artist's portfolio would lose its picture. The first time a post is credited, its picture
// is copied once into Cloudinary (folder team_n_portfolio/ig) and the copy's address is saved as ContentItem.portfolioThumbUrl.
// Cloudinary's settings are loaded only when a picture is really copied (config/cloudinary.js reads .env); tests put their own copier
// in its place ([_setThumbCopier]) — so a test never reaches Cloudinary. A failed copy is only logged: the post keeps Instagram's link
// and the next sync tries again.
import ContentItem from '../models/ContentItem.js';

let copier = null;
export const _setThumbCopier = (fn) => {
  copier = fn ?? null;
};
const cloud = async () => (await import('../config/cloudinary.js')).cloudinary;

const idOf = (v) => (v == null ? '' : String(v._id ?? v));
const isCloudinary = (url) => /^https:\/\/res\.cloudinary\.com\//i.test(url);
export const MAX_COPIES_PER_RUN = 40;

/** The picture to keep for [post]: Instagram's, else the one Marketing gave it. '' = none (only https links are copied). */
export const pictureSource = (post) => [post?.igPictureUrl, post?.thumbUrl].map((u) => String(u ?? '').trim()).find((u) => /^https:\/\/\S+$/.test(u)) ?? '';

/** Copy [post]'s picture → the kept address ('' = nothing to copy). A picture already in Cloudinary is kept where it is. */
export const keepPicture = async (post) => {
  const src = pictureSource(post);
  if (!src) return '';
  if (isCloudinary(src)) return src;
  const name = `ig_${String(post.igMediaId || idOf(post)).replace(/[^A-Za-z0-9_-]/g, '')}`;
  if (copier) return copier(src, name);
  const c = await cloud();
  const r = await c.uploader.upload(src, {
    folder: 'team_n_portfolio/ig',
    public_id: name,
    overwrite: false,
    resource_type: 'image',
    transformation: [{ width: 1080, height: 1350, crop: 'limit' }],
  });
  return String(r?.secure_url ?? '');
};

/** Keep the pictures of the credited posts matching [filter] that have none kept yet (at most [max] per call). → how many were kept */
export const keepPictures = async (filter = {}, { max = MAX_COPIES_PER_RUN } = {}) => {
  const posts = await ContentItem.find({
    $and: [
      filter,
      { 'artistIds.0': { $exists: true }, portfolioThumbUrl: { $in: ['', null] } },
      // only posts that have a picture to keep (else they would be picked again and again)
      { $or: [{ igPictureUrl: { $regex: '^https://' } }, { thumbUrl: { $regex: '^https://' } }] },
    ],
  })
    .select('igMediaId igPictureUrl thumbUrl')
    .limit(max)
    .lean();
  let kept = 0;
  for (const p of posts) {
    try {
      const url = await keepPicture(p);
      if (!url) continue;
      await ContentItem.updateOne({ _id: p._id, portfolioThumbUrl: { $in: ['', null] } }, { $set: { portfolioThumbUrl: url } });
      kept += 1;
    } catch (err) {
      console.error('[portfolio] could not keep a post picture:', err?.message ?? err);
    }
  }
  return kept;
};
