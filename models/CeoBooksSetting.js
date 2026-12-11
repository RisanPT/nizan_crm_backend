import mongoose from 'mongoose';

// The CEO dashboard's setup (one record, key 'ceo'): the fiscal year it shows and which sections it has. Set by admin / manager or
// by the CEO / Executive Director themselves (routes/ceoBooksRoutes.js; the leadership guard lets this one write through).
//  • fyStartMonth: the month the fiscal year starts (4 = April, India's year: 1 Apr – 31 Mar);
//  • lockFy: true = the dashboard shows THIS fiscal year only (no year to choose); false = the last years can be picked;
//  • sections: each part of the dashboard on or off.
export const CEO_BOOKS_SECTIONS = ['receivables', 'quickCreate', 'cashFlow', 'incomeExpense', 'topExpenses', 'banking'];

const ceoBooksSettingSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'ceo', unique: true },
    fyStartMonth: { type: Number, default: 4, min: 1, max: 12 },
    // the name at the top of the dashboard (the company's registered name); empty = the server's COMPANY_NAME
    companyName: { type: String, default: '', trim: true, maxlength: 120 },
    lockFy: { type: Boolean, default: true },
    sections: {
      receivables: { type: Boolean, default: true },
      quickCreate: { type: Boolean, default: true },
      cashFlow: { type: Boolean, default: true },
      incomeExpense: { type: Boolean, default: true },
      topExpenses: { type: Boolean, default: true },
      banking: { type: Boolean, default: true },
    },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    updatedByName: { type: String, default: '' },
  },
  { timestamps: true },
);

export default mongoose.model('CeoBooksSetting', ceoBooksSettingSchema);
