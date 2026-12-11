// The finished works of the artists' gallery = Team N's Instagram posts credited to them (ContentItem) + the photos and videos added
// from Dropbox (PortfolioItem). One filter serves both (the fields are named alike); MongoDB reads them as one list ($unionWith), so the
// gallery's paging, sorting, counts and facets cover both. A Dropbox work comes back with source: 'dropbox'; a post has no source.
import mongoose from 'mongoose';
import ContentItem from '../models/ContentItem.js';
import PortfolioItem from '../models/PortfolioItem.js';

const union = (match) => ({ $unionWith: { coll: PortfolioItem.collection.collectionName, pipeline: [{ $match: match }, { $addFields: { source: 'dropbox' } }] } });

// an Instagram post that IS a Dropbox video of the gallery (Marketing posted it — services/readyToPost.js) is left out: the video
// stands for it, so the work is not there twice
const notPostedCopy = (match) => ({ $match: { $and: [match, { dropboxItemId: null }] } });

/** The pipeline's start: both kinds ('' — the default), only the Instagram posts, or only the Dropbox works. */
const start = (match, source = '') => {
  if (source === 'dropbox') return { model: PortfolioItem, head: [{ $match: match }, { $addFields: { source: 'dropbox' } }] };
  if (source === 'instagram') return { model: ContentItem, head: [notPostedCopy(match)] };
  return { model: ContentItem, head: [notPostedCopy(match), union(match)] };
};

/** The works matching [match] (ids already ObjectIds — an aggregate does not cast), newest first unless [sort] says otherwise. */
// [addFields] = fields worked out before the sort (Reels sorts on "when it went live, else when it was added")
export const findPortfolioPosts = (match, { source = '', sort = { publishedDate: -1, _id: -1 }, skip = 0, limit = 300, project = null, addFields = null } = {}) => {
  const { model, head } = start(match, source);
  return model.aggregate([
    ...head,
    ...(addFields ? [{ $addFields: addFields }] : []),
    { $sort: sort },
    ...(skip ? [{ $skip: skip }] : []),
    { $limit: limit },
    ...(project ? [{ $project: project }] : []),
  ]);
};

export const countPortfolioPosts = async (match, { source = '' } = {}) => {
  const { model, head } = start(match, source);
  const [r] = await model.aggregate([...head, { $count: 'n' }]);
  return r?.n ?? 0;
};

/** [match] over both kinds, then [rest] (a group, an unwind…). */
export const aggregatePortfolioPosts = (match, rest = [], { source = '' } = {}) => {
  const { model, head } = start(match, source);
  return model.aggregate([...head, ...rest]);
};

/** One work by id, whichever kind it is (ids are unique across collections). */
export const findPortfolioPost = async (id, select = '') => {
  if (!mongoose.isValidObjectId(id)) return null;
  const post = await ContentItem.findById(id).select(select).lean();
  if (post) return post;
  const item = await PortfolioItem.findById(id).select(select).lean();
  return item ? { ...item, source: 'dropbox' } : null;
};
