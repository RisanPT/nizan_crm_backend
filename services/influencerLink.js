// An influencer collaboration's influencer (2026-12-17): the booking form takes their Instagram handle; the work is tied to the
// Talent-list person with that handle (Booking.talentId — their Results then show the free work given against what their posts
// brought in). A handle with no one in the Talent list stays on the booking; Marketing ties it later (PUT /talent/:id/tag).
import MarketingCelebrity from '../models/MarketingCelebrity.js';
import { parseInstagramHandle } from '../utils/instagramHandle.js';

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The Talent-list person whose Instagram is [handle] (a parsed handle: lower case, no @), else null. */
export const talentIdForHandle = async (handle) => {
  if (!handle) return null;
  // stored as "@name", "name" or a profile link — match the handle as a whole word at the end
  const rx = new RegExp(`(^@?|instagram\\.com/)${esc(handle)}/?([?#].*)?$`, 'i');
  const hits = await MarketingCelebrity.find({ instagram: { $regex: rx }, archived: { $ne: true } }).select('_id instagram').limit(5).lean();
  const exact = hits.find((h) => parseInstagramHandle(h.instagram).handle === handle);
  return exact?._id ?? null;
};

/**
 * What a booking save sets for its influencer: { influencerHandle, talentId? } or { error }.
 * [raw] = the handle typed (undefined = not sent: nothing changes); [currentTalentId] = the booking's tag now (kept when set).
 */
export const influencerFields = async (raw, { currentTalentId = null } = {}) => {
  if (raw === undefined) return {};
  const parsed = parseInstagramHandle(raw === null ? '' : raw);
  if (!parsed.ok) return { error: "That is not the influencer's Instagram handle — like @name." };
  const out = { influencerHandle: parsed.handle };
  if (parsed.handle && !currentTalentId) {
    const id = await talentIdForHandle(parsed.handle);
    if (id) out.talentId = id;
  }
  return out;
};
