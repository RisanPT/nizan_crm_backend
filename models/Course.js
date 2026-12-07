import mongoose from 'mongoose';

export const COURSE_CATEGORIES = ['orientation', 'skills', 'compliance', 'leadership', 'product', 'management', 'other'];

// A learning course / module (LMS). `url` points at the resource (video, doc,
// external link). Employees enrol and track progress via Enrollment.
const courseSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    description: { type: String, default: '' },
    category: { type: String, enum: COURSE_CATEGORIES, default: 'skills' },
    department: { type: String, default: 'General', trim: true },
    targetRole: { type: String, default: '', trim: true },
    url: { type: String, default: '' },
    durationHours: { type: Number, default: 0 },
    // Training & LMS (2026-12-04): catalogue grouping, cover photo, the course's
    // modules and its presentation (PPT / PDF) HR uploads.
    group: { type: String, default: 'Operations', trim: true }, // e.g. Operations
    subject: { type: String, default: '', trim: true }, // e.g. Face Makeup
    durationText: { type: String, default: '', trim: true }, // e.g. "6h 40m"
    level: { type: String, default: 'Beginner to Advanced', trim: true },
    modules: {
      type: [{
        title: { type: String, trim: true },
        duration: { type: String, default: '', trim: true },
        // The module's video: a Dropbox share link to the file (2026-12-04), played in the
        // app through the same streaming as the Creative Portfolio.
        videoUrl: { type: String, default: '', trim: true },
        _id: false,
      }],
      default: [],
    },
    coverUrl: { type: String, default: '' },
    presentationUrl: { type: String, default: '' },
    presentationName: { type: String, default: '' },
    active: { type: Boolean, default: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

const Course = mongoose.model('Course', courseSchema);
export default Course;
