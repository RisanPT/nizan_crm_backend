import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

// A Community group (utils/communityAccess.js decides who is in it).
//  - A TEAM group has a departmentId: everyone of that department is in it
//    automatically, joining and leaving it with their department.
//  - memberIds are the people added by hand (all of a normal group; extra
//    people from other departments in a team group).
//  - adminIds only marks who runs the group. It never makes anyone a member, so
//    a former team member who was a group admin does not keep access.
const communityGroupSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    description: { type: String, default: '', trim: true, maxlength: 500 },
    departmentId: { type: ObjectId, ref: 'Department', default: null },
    memberIds: { type: [{ type: ObjectId, ref: 'User' }], default: [] },
    adminIds: { type: [{ type: ObjectId, ref: 'User' }], default: [] },
    // Announcement style: only the group's admins can write.
    onlyAdminsPost: { type: Boolean, default: false },
    // false = deleted by its admin (hidden from everyone; nothing is erased).
    active: { type: Boolean, default: true },
    createdBy: { type: ObjectId, ref: 'User', default: null },
    createdByName: { type: String, default: '' },
  },
  { timestamps: true }
);

communityGroupSchema.index({ memberIds: 1, active: 1 });
// One live group per team.
communityGroupSchema.index(
  { departmentId: 1 },
  { unique: true, partialFilterExpression: { departmentId: { $type: 'objectId' }, active: true } }
);

const CommunityGroup = mongoose.model('CommunityGroup', communityGroupSchema);
export default CommunityGroup;
