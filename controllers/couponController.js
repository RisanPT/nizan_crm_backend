import Coupon from '../models/Coupon.js';

const CODE_RE = /^[A-Z0-9_-]{3,30}$/;

/// "teamn 10" → "TEAMN10"
export const normalizeCode = (code) => String(code ?? '').toUpperCase().replace(/\s+/g, '');

/// Checks a coupon body: { code, percent, description, status }.
export const cleanCoupon = (body = {}) => {
  const code = normalizeCode(body.code);
  if (!CODE_RE.test(code)) {
    return { error: 'Coupon code: 3–30 letters or numbers (no spaces), e.g. TEAMN10.' };
  }
  const percent = Number(body.percent);
  if (!Number.isFinite(percent) || percent < 1 || percent > 100) {
    return { error: 'The % off must be between 1 and 100.' };
  }
  const status = body.status === 'inactive' ? 'inactive' : 'active';
  const description = String(body.description ?? '').trim().slice(0, 200);
  const packageIds = [...new Set(
    (Array.isArray(body.packageIds) ? body.packageIds : []).map((x) => String(x ?? '').trim()).filter(Boolean)
  )];
  return { coupon: { code, percent: Math.round(percent * 100) / 100, description, status, packageIds } };
};

// @route GET /api/coupons            all coupons, newest first
// @route GET /api/coupons?active=1   only the ones Sales can apply
export const getCoupons = async (req, res) => {
  try {
    const filter = req.query.active ? { status: 'active' } : {};
    const coupons = await Coupon.find(filter).sort({ createdAt: -1 }).lean();
    res.json(coupons);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @route POST /api/coupons      @route PUT /api/coupons/:id
export const saveCoupon = async (req, res) => {
  try {
    const { coupon, error } = cleanCoupon(req.body);
    if (error) return res.status(400).json({ message: error });
    const id = req.params.id;
    const clash = await Coupon.findOne({ code: coupon.code, ...(id ? { _id: { $ne: id } } : {}) }).lean();
    if (clash) return res.status(409).json({ message: `A coupon called ${coupon.code} already exists.` });

    if (id) {
      const saved = await Coupon.findByIdAndUpdate(id, { $set: coupon }, { new: true, runValidators: true });
      if (!saved) return res.status(404).json({ message: 'Coupon not found' });
      return res.json(saved);
    }
    const saved = await Coupon.create({
      ...coupon,
      createdBy: req.user?._id ?? null,
      createdByName: req.user?.name || '',
    });
    return res.status(201).json(saved);
  } catch (error) {
    if (error?.code === 11000) return res.status(409).json({ message: 'A coupon with this code already exists.' });
    return res.status(500).json({ message: error.message });
  }
};

// @route DELETE /api/coupons/:id
// Quotes already sent keep their coupon (it is saved in the quote).
export const deleteCoupon = async (req, res) => {
  try {
    const removed = await Coupon.findByIdAndDelete(req.params.id);
    if (!removed) return res.status(404).json({ message: 'Coupon not found' });
    res.json({ message: 'Coupon removed' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};
