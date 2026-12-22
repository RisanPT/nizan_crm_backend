import mongoose from 'mongoose';
import { REGISTER_KEYS } from '../utils/crmRegisters.js';

// One row of a CRM register (utils/crmRegisters.js) — either a row the CRM typed by hand ("Add row", refId ''), or the CRM's own columns
// laid over a row that comes from an ERP record (refId = that record's id, e.g. a trial's complaint and action). The records themselves
// are never changed from here, except a booking's company (Booking.company).
const crmRegisterRowSchema = new mongoose.Schema(
  {
    register: { type: String, enum: REGISTER_KEYS, required: true },
    refId: { type: String, default: '' },
    day: { type: String, default: '' }, // the row's own date (its register's date column) — the period and the week's lock go by it
    cells: { type: mongoose.Schema.Types.Mixed, default: {} },
    reason: { type: String, default: '', maxlength: 200 }, // a row added by hand: what the ERP missed (2026-12-21)
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    createdByName: { type: String, default: '' },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    updatedByName: { type: String, default: '' },
  },
  { timestamps: true, minimize: false }
);

// one note per record and register; typed rows are found by register and day
crmRegisterRowSchema.index({ register: 1, refId: 1 }, { unique: true, partialFilterExpression: { refId: { $gt: '' } }, name: 'one_note_per_record' });
crmRegisterRowSchema.index({ register: 1, day: -1 });

export default mongoose.model('CrmRegisterRow', crmRegisterRowSchema);
