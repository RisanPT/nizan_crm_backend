// Runs the payment-alert escalation ONCE (services/agentAlertEscalation.js). Nothing starts it automatically: call this from a task
// scheduler every minute, once the owner decides how it should run.   node scripts/runAlertEscalation.js
import 'dotenv/config';
import mongoose from 'mongoose';
import { runAlertEscalation } from '../services/agentAlertEscalation.js';

if (!process.env.MONGO_URI) {
  console.error('MONGO_URI is not set.');
  process.exit(1);
}
await mongoose.connect(process.env.MONGO_URI);
const r = await runAlertEscalation();
console.log(r.skipped ? `Nothing done (${r.skipped}).` : `Escalated ${r.escalated.length} alert(s).`);
await mongoose.disconnect();
