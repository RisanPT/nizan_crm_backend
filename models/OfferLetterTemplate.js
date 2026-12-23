import mongoose from 'mongoose';

// HR's own offer-letter layout (2026-12-23). One document (key 'offer'); when
// it does not exist, the app prints its built-in standard layout.
//
// A section is one movable block of the letter:
//   text             – heading + formatted text (Quill Delta JSON in `body`),
//                      with {{placeholders}} the app fills from the offer
//   responsibilities – the offer's own responsibilities
//   salary           – the offer's salary table and notes
//   signatures       – `rows` of left / right lines
export const letterSectionSchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    kind: { type: String, enum: ['text', 'responsibilities', 'salary', 'signatures'], default: 'text' },
    title: { type: String, default: '' },
    body: { type: String, default: '' },
    rows: {
      type: [
        new mongoose.Schema(
          {
            left: { type: String, default: '' },
            right: { type: String, default: '' },
            boldLeft: { type: Boolean, default: false },
            boldRight: { type: Boolean, default: false },
          },
          { _id: false }
        ),
      ],
      default: undefined,
    },
    spaceBefore: { type: Number, default: 0 },
    spacing: { type: String, enum: ['compact', 'normal', 'wide'], default: 'normal' },
    pageBreakBefore: { type: Boolean, default: false },
    onlyWithProbation: { type: Boolean, default: false },
  },
  { _id: false, id: false }
);

const offerLetterTemplateSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'offer', unique: true },
    sections: { type: [letterSectionSchema], default: [] },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    updatedByName: { type: String, default: '' },
  },
  { timestamps: true }
);

const OfferLetterTemplate = mongoose.model('OfferLetterTemplate', offerLetterTemplateSchema);
export default OfferLetterTemplate;
