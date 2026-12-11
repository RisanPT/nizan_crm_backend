/**
 * LeaveRequest — one application for leave by an employee.
 *
 * On submit it creates a linked ApprovalRequest (employee → reporting manager /
 * dept head → HR). The request's status mirrors the approval outcome. Approved
 * leave is an INPUT to payroll (LOP) — raw attendance still lives in Timebox.
 */
import mongoose from 'mongoose';

export const LEAVE_STATUSES = ['pending', 'approved', 'rejected', 'cancelled'];
export const HALF_DAY = ['none', 'first', 'second'];

const leaveRequestSchema = mongoose.Schema(
  {
    employeeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Employee',
      required: [true, 'Employee is required'],
    },
    employeeName: { type: String, default: '', trim: true },
    department: { type: String, default: '', trim: true },

    leaveTypeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'LeaveType',
      default: null,
    },
    leaveTypeName: { type: String, default: '', trim: true },

    fromDate: { type: Date, required: true },
    toDate: { type: Date, required: true },
    days: { type: Number, default: 1, min: 0 },
    halfDay: { type: String, enum: HALF_DAY, default: 'none' },

    reason: { type: String, default: '' },
    documentUrl: { type: String, default: '' },

    // EMERGENCY LEAVE (2026-12-07): raised on the day or the day before — by the artist from My Works, or for her by the Artist
    // Head / CRM / HR — and approved at once (no approval chain): she is blocked for new works straight away and her works on those
    // days open cover cases (models/CoverCase.js). HR settles the pay afterwards.
    emergency: { type: Boolean, default: false },
    reportedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reportedByName: { type: String, default: '', trim: true },
    // HR's PAY REVIEW of an emergency leave (services/leavePayReview.js): from her balance of a paid leave type, or loss of pay. When
    // the balance is short the leave is SPLIT: this one keeps the paid days (the first ones), a second leave of the unpaid (LWP) type
    // takes the rest (`splitOf` = this one) — so balances, the payroll feed and Timebox's absence offsets read it as they read any leave.
    payReview: {
      status: { type: String, enum: ['', 'pending', 'done'], default: '' },
      mode: { type: String, enum: ['', 'balance', 'lop'], default: '' },
      paidDays: { type: Number, default: 0 },
      lopDays: { type: Number, default: 0 },
      paidTypeName: { type: String, default: '' },
      note: { type: String, default: '' },
      splitLeaveId: { type: mongoose.Schema.Types.ObjectId, ref: 'LeaveRequest', default: null },
      originalToDate: { type: Date, default: null }, // before a split (a later review starts again from the whole leave)
      originalDays: { type: Number, default: null },
      reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      reviewedByName: { type: String, default: '' },
      reviewedAt: { type: Date, default: null },
    },
    // the loss-of-pay part of a split emergency leave → the leave it came from
    splitOf: { type: mongoose.Schema.Types.ObjectId, ref: 'LeaveRequest', default: null },

    status: { type: String, enum: LEAVE_STATUSES, default: 'pending' },
    approvalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ApprovalRequest',
      default: null,
    },
    decidedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    decidedAt: { type: Date, default: null },
    decisionNote: { type: String, default: '' },

    // Set when a request (pending or approved) is cancelled.
    cancelledBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    cancelledAt: { type: Date, default: null },
    cancelReason: { type: String, default: '' },

    // Derived from fromDate for month-wise filtering / payroll feeds.
    month: { type: Number, min: 1, max: 12 },
    year: { type: Number },

    // When a comp-off is spent on this request.
    compOffId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'CompOff',
      default: null,
    },

    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },

    // ── External app webhook integration (Timebox / PHP Portal) ──────────────
    // The foreign request_id sent by the external app (e.g. 123).
    externalRequestId: {
      type: Number,
      default: null,
      index: true,
      sparse: true,
    },
    // The webhook callback URL to hit upon approval/rejection (e.g. leave_callback.php)
    callbackUrl: {
      type: String,
      default: '',
      trim: true,
    },
    // Origin tag (e.g. 'timebox', 'external_app', 'internal_ess')
    externalSource: {
      type: String,
      default: 'internal_ess',
      trim: true,
    },
    // External employee ID from the foreign system (e.g. 20)
    externalEmployeeId: {
      type: Number,
      default: null,
    },
    // Full raw payload received from the external app for auditing
    externalPayload: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    // Outbound webhook dispatch delivery tracking
    callbackStatus: {
      type: String,
      enum: ['none', 'pending', 'delivered', 'failed'],
      default: 'none',
    },
    callbackDeliveredAt: {
      type: Date,
      default: null,
    },
    callbackError: {
      type: String,
      default: '',
      trim: true,
    },
    callbackResponse: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
  },
  { timestamps: true }
);

leaveRequestSchema.index({ employeeId: 1, fromDate: -1 });
leaveRequestSchema.index({ status: 1, fromDate: -1 });
leaveRequestSchema.index({ year: 1, month: 1 });
leaveRequestSchema.index({ emergency: 1, 'payReview.status': 1 });

export default mongoose.model('LeaveRequest', leaveRequestSchema);

