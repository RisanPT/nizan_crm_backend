import mongoose from 'mongoose';

// A saved copy of the company-wide HR recruitment & retention metrics for one COMPLETE week or month
// (HR metrics guide §5). Written by services/hrMetricSnapshots.js; nothing else touches it.
const metricSchema = new mongoose.Schema(
  {
    key: String,
    label: String,
    unit: String,
    value: { type: Number, default: null },
    target: { type: Number, default: null },
    better: { type: String, default: null },
    status: String, // met | missed | nodata | info
    sample: { type: Number, default: 0 },
    note: { type: String, default: '' },
  },
  { _id: false }
);

const hrMetricSnapshotSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ['week', 'month'], required: true },
    periodKey: { type: String, required: true }, // 2026-W50 | 2026-11
    label: { type: String, default: '' },
    from: { type: Date, required: true },
    to: { type: Date, required: true },
    metrics: { type: [metricSchema], default: [] },
    // Metrics that missed target here AND in the period before (worked out when the snapshot was taken).
    flags: { type: [{ key: String, label: String, unit: String, value: Number, previousValue: Number, target: Number, better: String, _id: false }], default: [] },
    takenBy: { type: String, default: 'Scheduled' },
  },
  { timestamps: true }
);

hrMetricSnapshotSchema.index({ kind: 1, periodKey: 1 }, { unique: true });

const HrMetricSnapshot = mongoose.model('HrMetricSnapshot', hrMetricSnapshotSchema);
export default HrMetricSnapshot;
