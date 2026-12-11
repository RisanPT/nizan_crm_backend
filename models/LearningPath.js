import mongoose from 'mongoose';

// Training & LMS (2026-12-04): the ordered courses for a role, e.g.
// "Makeup Artist path" → Face Makeup Fundamentals → Bridal Makeup Techniques.
const learningPathSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    role: { type: String, default: '', trim: true },
    description: { type: String, default: '' },
    courseIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Course' }],
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

const LearningPath = mongoose.model('LearningPath', learningPathSchema);
export default LearningPath;
