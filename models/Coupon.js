import mongoose from 'mongoose';

/// A coupon Sales apply in Quotes: a % off the package price (add-ons and
/// travel stay full price). Made in Services → Coupons.
const couponSchema = mongoose.Schema(
  {
    code: {
      type: String,
      required: [true, 'Please add a coupon code'],
      trim: true,
      uppercase: true,
      unique: true,
      maxlength: 30,
    },
    percent: {
      type: Number,
      required: [true, 'Please add the % off'],
      min: 1,
      max: 100,
    },
    // Packages (Services ids) the coupon works on. Empty = every package.
    packageIds: { type: [String], default: [] },
    description: { type: String, default: '', trim: true, maxlength: 200 },
    status: { type: String, enum: ['active', 'inactive'], default: 'active' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    createdByName: { type: String, default: '' },
  },
  { timestamps: true }
);

const Coupon = mongoose.model('Coupon', couponSchema);

export default Coupon;
