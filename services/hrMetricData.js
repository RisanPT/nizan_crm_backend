// Reads the records the HR metrics are worked out from — read-only (find + lean), shared by the live metrics endpoint
// and the saved snapshots. `filter` limits every collection by department (use {} for the whole company).
import Employee from '../models/Employee.js';
import Onboarding from '../models/Onboarding.js';
import HiringPlan from '../models/HiringPlan.js';
import JobPost from '../models/JobPost.js';
import Candidate from '../models/Candidate.js';
import Offer from '../models/Offer.js';

export const loadMetricData = async (filter = {}) => {
  const [plans, posts, offers, onboardings, employees] = await Promise.all([
    HiringPlan.find(filter).select('designation department openings status raisedAt approvedAt decidedAt').lean(),
    JobPost.find(filter).select('title department postedOn').lean(),
    Offer.find(filter).select('candidateId candidateName designation department status decidedAt sentAt noShowAt joiningDate employeeId').lean(),
    Onboarding.find(filter).select('employeeName department joiningDate completedOn status').lean(),
    Employee.find(filter).select('name department dateOfJoining exitDate').lean(),
  ]);
  const candidates = await Candidate.find({
    $or: [{ jobPostId: { $in: posts.map((p) => p._id) } }, { _id: { $in: offers.map((o) => o.candidateId) } }],
  }).select('name jobTitle jobPostId stage stageHistory walkInCalledAt walkInDate walkInStatus appliedOn createdAt roundHistory').lean();
  return { plans, posts, candidates, offers, onboardings, employees };
};
