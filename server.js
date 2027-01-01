import express from 'express';
// Must load before any route runs: forwards async handler errors to next().
import './utils/asyncErrors.js';
import {
  sanitizeErrorResponses,
  notFound,
  errorHandler,
} from './middleware/errorMiddleware.js';
import dotenv from 'dotenv';
import cors from 'cors';
import connectDB from './config/db.js';
import { ensureDefaultRoles } from './controllers/roleController.js';
import authRoutes from './routes/authRoutes.js';
import employeeRoutes from './routes/employeeRoutes.js';
import customerRoutes from './routes/customerRoutes.js';
import leadRoutes from './routes/leadRoutes.js';
import notificationRoutes from './routes/notificationRoutes.js';
import attendanceRoutes from './routes/attendanceRoutes.js';
import bookingRoutes from './routes/bookingRoutes.js';
import foodAllowanceRoutes from './routes/foodAllowanceRoutes.js';
import scheduleFoodRoutes from './routes/scheduleFoodRoutes.js';
import packageRoutes from './routes/packageRoutes.js';
import regionRoutes from './routes/regionRoutes.js';
import countryRoutes from './routes/countryRoutes.js';
import zoneRoutes from './routes/zoneRoutes.js';
import stateRoutes from './routes/stateRoutes.js';
import districtRoutes from './routes/districtRoutes.js';
import pincodeRoutes from './routes/pincodeRoutes.js';
import addonServiceRoutes from './routes/addonServiceRoutes.js';
import couponRoutes from './routes/couponRoutes.js';
import blockedDateRoutes from './routes/blockedDateRoutes.js';
import vehicleRoutes from './routes/vehicleRoutes.js';
import fuelExpenseRoutes from './routes/fuelExpenseRoutes.js';
import fuelPriceRoutes from './routes/fuelPriceRoutes.js';
import fleetAvailabilityRoutes from './routes/fleetAvailabilityRoutes.js';
import workProfitRoutes from './routes/workProfitRoutes.js';
import associateWorksRoutes from './routes/associateWorksRoutes.js';
import associatesRoutes from './routes/associatesRoutes.js';
import collectionRoutes from './routes/collectionRoutes.js';
import artistPayoutRoutes from './routes/artistPayoutRoutes.js';
import expenseRoutes from './routes/expenseRoutes.js';
import reportRoutes from './routes/reportRoutes.js';
import workFootageRoutes from './routes/workFootageRoutes.js';
import uploadRoutes from './routes/uploadRoutes.js';
import projectRoutes from './routes/projectRoutes.js';
import manpowerRoutes from './routes/manpowerRoutes.js';
import itTaskRoutes from './routes/itTaskRoutes.js';
import timeBlockRoutes from './routes/timeBlockRoutes.js';
import budgetRoutes from './routes/budgetRoutes.js';
import { seedAdminUser } from './utils/seedAdminUser.js';
import { migrateAndSyncAll } from './utils/syncUserEmployee.js';

import fleetRoutes from './routes/fleetRoutes.js';
import gpsKmRoutes from './routes/gpsKmRoutes.js';
import inventoryRoutes from './routes/inventoryRoutes.js';
import marketingRoutes from './routes/marketingRoutes.js';
import marketingEodRoutes from './routes/marketingEodRoutes.js';
import marketingTeamRoutes from './routes/marketingTeamRoutes.js';
import marketingSocialsRoutes from './routes/marketingSocialsRoutes.js';
import creativeRoutes from './routes/creativeRoutes.js';
import ceoBooksRoutes from './routes/ceoBooksRoutes.js';
import financeHeadRoutes from './routes/financeHeadRoutes.js';
import hrHeadRoutes from './routes/hrHeadRoutes.js';
import shootCostRoutes from './routes/shootCostRoutes.js';
import artistPortfolioRoutes from './routes/artistPortfolioRoutes.js';
import reelReviewRoutes from './routes/reelReviewRoutes.js';
import marketingPortfolioRoutes from './routes/marketingPortfolioRoutes.js';
import marketingLeadReportRoutes from './routes/marketingLeadReportRoutes.js';
import marketingCampaignHubRoutes from './routes/marketingCampaignHubRoutes.js';
import marketingCoordinationsRoutes from './routes/marketingCoordinationsRoutes.js';
import marketingStrategiesRoutes from './routes/marketingStrategiesRoutes.js';
import marketingWeeklyRoutes from './routes/marketingWeeklyRoutes.js';
import marketingReportsRoutes from './routes/marketingReportsRoutes.js';
import marketingMediaRoutes from './routes/marketingMediaRoutes.js';
import { startMarketingReportScheduler } from './services/marketingReportScheduler.js';
import { startHrMetricsScheduler } from './services/hrMetricSnapshots.js';
import { seedMarketingMasterData } from './utils/seedMarketingMaster.js';
import { startMarketingEodReminders } from './services/marketingEodReminders.js';
import { startPortfolioReminders } from './services/portfolioReminders.js';
import { startPortfolioAutomation } from './services/portfolioAutomation.js';
import { startReelReviewSweep } from './services/reelReview.js';
import { startReviewAutoSend } from './services/reviewAutoSend.js';
import { startClientJourney } from './services/clientJourney.js';
import trialRoutes from './routes/trialRoutes.js';
import consultationRoutes from './routes/consultationRoutes.js';
import stylistClientRoutes from './routes/stylistClientRoutes.js';
import trialPackageRoutes from './routes/trialPackageRoutes.js';
import roleRoutes from './routes/roleRoutes.js';
import departmentRoutes from './routes/departmentRoutes.js';
import adminExpenseRoutes from './routes/adminExpenseRoutes.js';
import expenseCategoryRoutes from './routes/expenseCategoryRoutes.js';
import reviewRoutes from './routes/reviewRoutes.js';
import workVisitRoutes from './routes/workVisitRoutes.js';
import clientJourneyRoutes from './routes/clientJourneyRoutes.js';
import talentPublicRoutes from './routes/talentPublicRoutes.js';
import bookingFormRoutes from './routes/bookingFormRoutes.js';
import clientAuthRoutes from './routes/clientAuthRoutes.js';
import clientRoutes from './routes/clientRoutes.js';
import chatRoutes from './routes/chatRoutes.js';
import mailRoutes from './routes/mailRoutes.js';
import communityRoutes from './routes/communityRoutes.js';
import staffClientRoutes from './routes/staffClientRoutes.js';
import crmRoutes from './routes/crmRoutes.js';
import crmReportRoutes from './routes/crmReportRoutes.js';
import { brideRecordRoutes, calendarMarksRoutes } from './routes/brideCalendarRoutes.js';
import allocationRoutes from './routes/allocationRoutes.js';
import leaveCoverRoutes from './routes/leaveCoverRoutes.js';
import artistTeamRoutes from './routes/artistTeamRoutes.js';
import metaWebhookRoutes from './routes/metaWebhookRoutes.js';
import metaLeadRoutes from './routes/metaLeadRoutes.js';
import { startMetaLeadRetries } from './services/metaLeads.js';
import { startMetaAdsSync } from './services/metaAdsSync.js';
import { startMetaCapi } from './services/metaCapi.js';
import { startMetaIgSync } from './services/metaIgSync.js';
import { startLeadResponseWatch } from './services/leadResponse.js';
import websitePublicRoutes from './routes/websitePublicRoutes.js';
import websiteAdminRoutes from './routes/websiteAdminRoutes.js';
import subscriptionRoutes from './routes/subscriptionRoutes.js';
import salaryRoutes from './routes/salaryRoutes.js';
import salesReturnRoutes from './routes/salesReturnRoutes.js';
import hrBridgeRoutes from './routes/hrBridgeRoutes.js';
import timeboxRoutes from './routes/timeboxRoutes.js';
import { performTimeboxEmployeeSync } from './controllers/timeboxController.js';
import performanceRoutes from './routes/performanceRoutes.js';
import hraRoutes from './routes/hraRoutes.js';
import accountReportRoutes from './routes/accountReportRoutes.js';
import assetRoutes from './routes/assetRoutes.js';
import accountingRoutes from './routes/accountingRoutes.js';
import taxFilingRoutes from './routes/taxFilingRoutes.js';
import salesReportRoutes from './routes/salesReportRoutes.js';
import dashboardRoutes from './routes/dashboardRoutes.js';
import salesTargetRoutes from './routes/salesTargetRoutes.js';
import enquiryCountRoutes from './routes/enquiryCountRoutes.js';
import goalRoutes from './routes/goalRoutes.js';
import slotRoutes from './routes/slotRoutes.js';
import agentSettingsRoutes from './routes/agentSettingsRoutes.js';
import agentAuditRoutes from './routes/agentAuditRoutes.js';
import agentAlertRoutes from './routes/agentAlertRoutes.js';
import agentBotClientRoutes from './routes/agentBotClientRoutes.js';
import botRoutes from './routes/botRoutes.js';
import agentHandoverRoutes from './routes/agentHandoverRoutes.js';
import agentConversationRoutes from './routes/agentConversationRoutes.js';
import agentMessageRoutes from './routes/agentMessageRoutes.js';
import agentLeadRoutes from './routes/agentLeadRoutes.js';
import agentQuoteRoutes from './routes/agentQuoteRoutes.js';
import agentCallRoutes from './routes/agentCallRoutes.js';
import agentMarketingRoutes from './routes/agentMarketingRoutes.js';
import ceoRoutes from './routes/ceoRoutes.js';
import decisionRoutes, { policyRouter as decisionPolicyRoutes } from './routes/decisionRoutes.js';
import monthlyObjectiveRoutes from './routes/monthlyObjectiveRoutes.js';
import bankAccountRoutes from './routes/bankAccountRoutes.js';
import cashTransactionRoutes from './routes/cashTransactionRoutes.js';
import bookingAdvanceRoutes from './routes/bookingAdvanceRoutes.js';
import whatsappRoutes from './routes/whatsappRoutes.js';
import helpRoutes from './routes/helpRoutes.js';
import geoRoutes from './routes/geoRoutes.js';
import geographyRoutes from './routes/geographyRoutes.js';
import bookingIntelRoutes from './routes/bookingIntelRoutes.js';
import { startBookingIntelSweep } from './services/bookingIntel.js';
import companyReportRoutes from './routes/companyReportRoutes.js';
import ticketRoutes from './routes/ticketRoutes.js';
import contentRoutes from './routes/contentRoutes.js';
import backupRoutes from './routes/backupRoutes.js';
import okrRoutes from './routes/okrRoutes.js';
import strategicVisionRoutes from './routes/strategicVisionRoutes.js';
import projectDocRoutes from './routes/projectDocRoutes.js';
import leaveRoutes from './routes/leaveRoutes.js';
import approvalRoutes from './routes/approvalRoutes.js';
import designationRoutes from './routes/designationRoutes.js';
import employeeDocumentRoutes from './routes/employeeDocumentRoutes.js';
import shiftRoutes from './routes/shiftRoutes.js';
import timesheetRoutes from './routes/timesheetRoutes.js';
import regularizationRoutes from './routes/regularizationRoutes.js';
import recruitmentRoutes from './routes/recruitmentRoutes.js';
import onboardingRoutes from './routes/onboardingRoutes.js';
import offboardingRoutes from './routes/offboardingRoutes.js';
import employeeAssetRoutes from './routes/employeeAssetRoutes.js';
import auditRoutes from './routes/auditRoutes.js';
import reimbursementRoutes from './routes/reimbursementRoutes.js';
import travelRoutes from './routes/travelRoutes.js';
import compensationRoutes from './routes/compensationRoutes.js';
import engagementRoutes from './routes/engagementRoutes.js';
import letterRoutes from './routes/letterRoutes.js';
import lmsRoutes from './routes/lmsRoutes.js';
import grievanceRoutes from './routes/grievanceRoutes.js';
import hrAnalyticsRoutes from './routes/hrAnalyticsRoutes.js';

import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '.env'), override: true });

const app = express();

const allowedOrigins = new Set([
  'http://localhost:3000',
  'http://localhost:5000',
  'http://localhost:57903',
  'http://localhost:49705',
  'http://localhost:60815',
  'http://localhost:61883',
  'http://localhost:58037',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:5000',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:57709',
  'http://127.0.0.1:60350',
  'http://127.0.0.1:61883',
  'http://192.168.31.205:5001',
  'http://18.178.214.176:5001',
  'https://teamnmakeovers.netlify.app',
  ...(process.env.FRONTEND_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
]);

// Private LAN address (RFC1918) — lets a phone/device on the same Wi-Fi open the
// web build served from the dev machine's LAN IP without a CORS rejection.
function isPrivateLanHost(hostname) {
  return (
    /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname) ||
    /^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostname) ||
    /^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(hostname)
  );
}

function isAllowedOrigin(origin) {
  if (!origin) {
    return true;
  }

  if (allowedOrigins.has(origin)) {
    return true;
  }

  try {
    const { protocol, hostname } = new URL(origin);
    const isHttpOrigin = protocol === 'http:' || protocol === 'https:';

    if (!isHttpOrigin) {
      return false;
    }

    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      isPrivateLanHost(hostname) ||
      hostname.endsWith('.netlify.app') ||
      hostname === 'teamnmakeovers.com' ||
      hostname.endsWith('.teamnmakeovers.com')
    ) {
      return true;
    }
  } catch (error) {
    return false;
  }

  return false;
}

// Middleware
// First, so every error response (including CORS / JSON-parse failures) is
// humanised before it reaches the client.
app.use(sanitizeErrorResponses);
app.use(
  cors({
    origin: (origin, callback) => {
      if (isAllowedOrigin(origin)) {
        callback(null, true);
        return;
      }
      callback(new Error(`CORS blocked for origin: ${origin}`));
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    // + the "assign anyway" confirmations the app repeats a booking save with (fleet and artist clash guards) — without them a
    // browser's preflight refuses the retry, so "assign anyway" never reached the server from the web app
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Confirm-Fleet-Conflict', 'X-Confirm-Artist-Conflict'],
    // A browser app can only read Retry-After (the 429 of the bot API and the console) when it is exposed.
    exposedHeaders: ['Retry-After'],
  })
);
app.options('*', cors());
// A GPS km report can run to a few thousand rows — more than the default 100 kb body limit —
// so this one route reads its own, larger body before the global parser below.
app.use('/api/fleet/gps-km', express.json({ limit: '4mb' }), gpsKmRoutes);
// Meta Lead Ads webhook: Meta signs the RAW body, so it is read as bytes here, before the JSON parser. No login (Meta calls it).
app.use('/api/meta/webhook', express.raw({ type: () => true, limit: '1mb' }), metaWebhookRoutes);
// Internal mail: a long formatted mail can pass the 100 kb default, so it gets its own limit (routes are mounted below).
app.use('/api/mail', express.json({ limit: '1mb' }));
app.use(express.json());

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/roles', roleRoutes);
app.use('/api/departments', departmentRoutes);
app.use('/api/employees', employeeRoutes);
app.use('/api/customers', customerRoutes);
app.use('/api/leads', leadRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/attendances', attendanceRoutes);
app.use('/api/bookings', bookingRoutes);
app.use('/api/packages', packageRoutes);
app.use('/api/regions', regionRoutes);
app.use('/api/countries', countryRoutes); // marketing geography: Country → City (a lead is placed in one)
app.use('/api/zones', zoneRoutes);
app.use('/api/states', stateRoutes);
app.use('/api/districts', districtRoutes);
app.use('/api/pincodes', pincodeRoutes);
app.use('/api/addon-services', addonServiceRoutes);
app.use('/api/coupons', couponRoutes);                 // Services → Coupons (% off package price, applied in Quotes)
app.use('/api/blocked-dates', blockedDateRoutes);
app.use('/api/vehicles', vehicleRoutes);
app.use('/api/fuel-expenses', fuelExpenseRoutes);
app.use('/api/fuel-prices', fuelPriceRoutes);
app.use('/api/fleet/availability', fleetAvailabilityRoutes);
app.use('/api/work-profit', workProfitRoutes);
app.use('/api/associates', associatesRoutes); // outside and temporary artists: their own list, works, fees and payments (never employees)
app.use('/api/associate-works', associateWorksRoutes); // the Associate Works report
app.use('/api/collections', collectionRoutes);
app.use('/api/artist-payouts', artistPayoutRoutes);
app.use('/api/expenses', expenseRoutes);
app.use('/api/food-allowances', foodAllowanceRoutes);
app.use('/api/schedule-food', scheduleFoodRoutes); // Artist Food: food by the CRM's schedule (Accounts)
app.use('/api/reports', reportRoutes);
app.use('/api/upload', uploadRoutes);
app.use('/api/projects', projectRoutes);
app.use('/api/manpower', manpowerRoutes);
app.use('/api/it-tasks', itTaskRoutes);
app.use('/api/okrs', okrRoutes);
app.use('/api/strategic-vision', strategicVisionRoutes);
app.use('/api/project-docs', projectDocRoutes); // Versioned project documents (SRS, design, API specs)
app.use('/api/tickets', ticketRoutes);
app.use('/api/content', contentRoutes);          // Marketing content planning
app.use('/api/backup', backupRoutes);            // Per-department + full data backup
app.use('/api/time-blocks', timeBlockRoutes);
app.use('/api/budgets', budgetRoutes);
app.use('/api/fleet', fleetRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/marketing/media', marketingMediaRoutes); // gallery videos played through our server (BEFORE /api/marketing: the stream needs no login)
app.use('/api/marketing', marketingRoutes);
app.use('/api/marketing/eod', marketingEodRoutes);
app.use('/api/marketing/team', marketingTeamRoutes); // Team Dashboard + Log Activity
app.use('/api/marketing/lead-report', marketingLeadReportRoutes); // Lead Report: overview, leads, stages, sources, follow-ups, conversion, reports
app.use('/api/marketing/campaign-hub', marketingCampaignHubRoutes); // Campaigns hub: overview, performance, creatives, budget, leads & conversions, reports
app.use('/api/marketing/coordinations', marketingCoordinationsRoutes); // Coordinations: requests, handovers, approvals, meetings, follow-ups
app.use('/api/marketing/strategies', marketingStrategiesRoutes); // Strategies & Developments: plans, projects, roadmap, initiatives, research, reviews
app.use('/api/marketing/weekly', marketingWeeklyRoutes); // Marketing Weekly Report
app.use('/api/marketing/reports', marketingReportsRoutes); // Saved + scheduled reports (Team Dashboard, Campaigns, Lead Report)
app.use('/api/marketing/portfolio', marketingPortfolioRoutes); // Creative Portfolio: shoot planner, production calendar, shoot reports
app.use('/api/work-footage', workFootageRoutes); // footage from works: the artists' Dropbox links / upload page → Creative Portfolio → Footage
app.use('/api/marketing/socials', marketingSocialsRoutes); // Socials module: overview, calendar, assets, accounts, performance, reports
app.use('/api/ceo-books', ceoBooksRoutes); // the CEO dashboard (Zoho-style books view) and its setup
app.use('/api/finance-head', financeHeadRoutes); // the Finance Head dashboard (cards, revenue vs expenses, sales, receivables, departments)
app.use('/api/hr-head', hrHeadRoutes); // the HR Head dashboard (staff, today, requests, hiring, what needs action)
app.use('/api/shoot-costs', shootCostRoutes); // marketing shoot costs waiting for the Finance Head, and the decision
app.use('/api/creative', creativeRoutes); // the Creative Director dashboard (shoots, posts, gallery approvals, creative tasks — read-only)
app.use('/api/reel-reviews', reelReviewRoutes); // the reel review panel: reels rated blind by people the Creative Director chooses
app.use('/api/artist-portfolio', artistPortfolioRoutes); // the artists' portfolio: their works (Instagram posts + Dropbox raw files), colleagues' work, reviews
app.use('/api/trials', trialRoutes);
app.use('/api/consultations', consultationRoutes);       // Stylist video consultations (SRS v1.2)
app.use('/api/stylist-clients', stylistClientRoutes);    // Stylist client files (Team N + Nizan)
app.use('/api/trial-packages', trialPackageRoutes);
app.use('/api/admin-expenses', adminExpenseRoutes);
app.use('/api/expense-categories', expenseCategoryRoutes); // Per-department expense categories (CRUD)
app.use('/api/subscriptions', subscriptionRoutes);
app.use('/api/salaries', salaryRoutes);
app.use('/api/sales-returns', salesReturnRoutes);
app.use('/api/hr', hrBridgeRoutes);               // PHP attendance bridge
app.use('/api/timebox', timeboxRoutes);           // Timebox attendance + payroll
app.use('/api/performance', performanceRoutes);   // HR 5-pillar evaluations
app.use('/api/hra', hraRoutes);                   // House Rent Allowance (separate from salary)
app.use('/api/leave', leaveRoutes);               // HR: leave types, requests, balances, holidays, comp-off
app.use('/api/approvals', approvalRoutes);        // HR: generic approvals inbox/engine
app.use('/api/designations', designationRoutes);  // HR: job titles / designations
app.use('/api/employee-documents', employeeDocumentRoutes); // HR: per-employee document vault (Files)
app.use('/api/shifts', shiftRoutes);              // HR: shifts + roster assignments
app.use('/api/timesheets', timesheetRoutes);      // HR: time tracker / timesheets
app.use('/api/regularizations', regularizationRoutes); // HR: attendance regularization
app.use('/api/recruitment', recruitmentRoutes);   // HR: job posts, candidates, offers
app.use('/api/onboarding', onboardingRoutes);     // HR: new-hire onboarding checklists
app.use('/api/offboarding', offboardingRoutes);   // HR: employee exit / clearance
app.use('/api/employee-assets', employeeAssetRoutes); // HR: assets issued to employees (returned at exit)
app.use('/api/audit', auditRoutes);               // HR: change history (salary / personal data)
app.use('/api/reimbursements', reimbursementRoutes); // HR: expense claims (→ ledger on pay)
app.use('/api/travel', travelRoutes);             // HR: travel requests
app.use('/api/compensation', compensationRoutes); // HR: salary bands + revisions
app.use('/api/engagement', engagementRoutes);     // HR: announcements / events feed
app.use('/api/letters', letterRoutes);            // HR: letter templates + generated letters
app.use('/api/lms', lmsRoutes);                   // HR: courses + enrolments (training)
app.use('/api/grievances', grievanceRoutes);      // HR: employee grievances
app.use('/api/hr-analytics', hrAnalyticsRoutes);  // HR: headcount / attrition dashboard
app.use('/api/account-reports', accountReportRoutes);
app.use('/api/assets', assetRoutes);              // Company asset register (Finance)
app.use('/api/accounting', accountingRoutes);     // Double-entry ledger (Finance)
app.use('/api/tax-filings', taxFilingRoutes);     // GST/TDS filing-status tracker
app.use('/api/sales-reports', salesReportRoutes); // Sales analytics reports
app.use('/api/dashboard', dashboardRoutes);         // Main dashboard analytics tabs
app.use('/api/sales-targets', salesTargetRoutes); // Monthly salesperson targets
app.use('/api/enquiry-counts', enquiryCountRoutes); // Manual daily enquiry counts (verification vs saved leads)
app.use('/api/goals', goalRoutes); // Company day / week / month goals + day-wise report
app.use('/api/slots', slotRoutes);                // Day-wise booking slot capacity
app.use('/api/agent-settings', agentSettingsRoutes); // AI agents: booking window, quote validity, lock, modes, admin stop (admin writes)
app.use('/api/agent-audit', agentAuditRoutes); // AI agents: append-only audit log (admin, manager; read only)
app.use('/api/agent-alerts', agentAlertRoutes); // AI agents: alerts for staff (acknowledge, resolve with a note)
app.use('/api/agent-bot-clients', agentBotClientRoutes); // AI agents: bot service logins (admin; secret shown once)
app.use('/api/agent-handovers', agentHandoverRoutes); // AI agents: leads handed to a person (assign, take over, return to AI, resolve)
app.use('/api/agent-conversations', agentConversationRoutes); // AI agents: conversations and staff notes (names masked per role)
app.use('/api/agent-messages', agentMessageRoutes); // AI agents: approve / edit / reject a draft (status only; nothing is ever sent)
app.use('/api/agent-leads', agentLeadRoutes); // AI agents: reason for not booking (set, report)
app.use('/api/agent-quotes', agentQuoteRoutes); // AI agents: the bot's quotes (list, expire; read-only prices from the CRM; Phase B, off by default)
app.use('/api/agent-calls', agentCallRoutes); // AI agents: the calling agent's call records and do-not-call (no audio, no call placed; off by default)
app.use('/api/agent-marketing', agentMarketingRoutes); // AI agents: ad briefs, draft review and the demand map (drafts only, no Meta call; off by default)
app.use('/api/bot', botRoutes); // AI bot API: login, leads/upsert, availability (read only), alerts; own token type, rate limited
app.use('/api/monthly-objectives', monthlyObjectiveRoutes); // Company Projects → Monthly objectives per department
app.use('/api/ceo', ceoRoutes);                  // CEO home: decisions inbox + watch list
app.use('/api/decisions', decisionRoutes);        // CEO / Executive Director desk: what waits for them, deciding
app.use('/api/decision-policy', decisionPolicyRoutes); // what is escalated to them (limits set by hand)
app.use('/api/bank-accounts', bankAccountRoutes); // Manual bank balances (Finance)
app.use('/api/cash-transactions', cashTransactionRoutes); // Accounts' Cash In / Out / Transfer entries
app.use('/api/booking-advances', bookingAdvanceRoutes); // Accounts verifies booking advances
app.use('/api/help', helpRoutes);                     // In-app help bot (manual-grounded; no business data)
app.use('/api/whatsapp', whatsappRoutes);           // TeamN Chat: send quotation / invoice PDFs on WhatsApp
app.use('/api/booking-intel', bookingIntelRoutes); // booking intelligence: capacity, date levels, dead slots, open-dates worklist
app.use('/api/geography', geographyRoutes); // the Geography screen: tree, search, things to fix, bulk pincode changes
app.use('/api/geo', geoRoutes);                    // Road distance from HQ (OpenRouteService)
app.use('/api/company-reports', companyReportRoutes); // Per-department report library
app.use('/api/talent', talentPublicRoutes);                // Portfolio talent pages: a model's release, "see it first", a bride's finals (token links)
app.use('/api/reviews', reviewRoutes);                // Post-service client review forms
app.use('/api/work-visits', workVisitRoutes);         // Day-of work: Start Trip → client code → timer → instant review → code
app.use('/api/client-journey', clientJourneyRoutes);   // Client journey: booking-details check page (public) + message status (staff)
app.use('/api/booking-form', bookingFormRoutes);      // Bride's one-time booking confirmation form (public link + staff card)
app.use('/api/client/auth', clientAuthRoutes);        // Client app: phone-OTP / magic-link login (public)
app.use('/api/client', clientRoutes);                 // Client app: my-profile / my-bookings (protectClient)
app.use('/api/chat', chatRoutes);                     // Concierge chat (client + staff)
app.use('/api/mail', mailRoutes);                     // Internal staff-to-staff mail (Gmail-style, never leaves the CRM)
app.use('/api/community', communityRoutes);           // Community: private team groups (members only)
app.use('/api/app-clients', staffClientRoutes);       // Staff: view bridal app clients (brides)
app.use('/api/meta', metaLeadRoutes);                  // Meta: Lead Ads (who gets leads, missed-lead check) + the ad spend sync (/ads); the webhook is above
app.use('/api/allocation', allocationRoutes);          // smart booking allocation: suggestions, confirm, the Allocation Board, extras
app.use('/api/leave-cover', leaveCoverRoutes);         // works that need another artist (an artist's leave — an emergency one at once)
app.use('/api/artist-teams', artistTeamRoutes);       // Artist Management: the in-house teams (main artist, assistants, places, rotation)
app.use('/api/crm', crmRoutes);                       // CRM team: queue, assigning work, cases, re-engagement, settings
app.use('/api/crm-report', crmReportRoutes);           // CRM Weekly & Monthly Report: dashboard, registers, weekly form, export
app.use('/api/bride-record', brideRecordRoutes);        // the bride record: typed fields, review / photo status, her team
app.use('/api/calendar-marks', calendarMarksRoutes);    // calendar shoots + approved leave + work teams, leave clashes, calendar export
app.use('/api/website/public', websitePublicRoutes); // Public website: content, packages, availability (read-only, no login)
app.use('/api/website/admin', websiteAdminRoutes);   // Team N Website menu (staff, 'website' permission)

app.get('/api', (req, res) => {
  res.json({ message: 'API is running...' });
});

app.get('/', (req, res) => {
  res.send('API is running...');
});

// Unknown API routes → JSON 404; then the global error handler (last).
app.use('/api', notFound);
app.use(errorHandler);

// A failed promise nobody awaited must not crash the server (Node >= 15
// exits on unhandled rejections). Log it so it can be fixed.
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
});

const PORT = process.env.PORT || 5000;

const startServer = async () => {
  if (
    process.env.MONGO_URI &&
    process.env.MONGO_URI !== 'your_mongodb_connection_string_here'
  ) {
    await connectDB();
    await ensureDefaultRoles(); // seed any new system roles (e.g. artist_head)
    await seedAdminUser();
    await migrateAndSyncAll();
    await seedMarketingMasterData();
    startMarketingEodReminders();
    startReelReviewSweep(); // the reel review panel: overdue reviews expire and go to someone else, reminders (off with REEL_REVIEWS=off)
    startPortfolioReminders(); // artists' portfolio: 10:00 IST reminders for work days whose photos and videos are not in Dropbox (off with PORTFOLIO_REMINDERS=off)
    startPortfolioAutomation(); // Portfolio Management on autopilot: shoots move, Dropbox pickups, daily reminders (off with PORTFOLIO_AUTOMATION=off)
    startMarketingReportScheduler(); // scheduled marketing reports (off with MARKETING_REPORT_SCHEDULER=off)
    startHrMetricsScheduler(); // saved weekly/monthly HR metrics + two-period alerts: OFF unless HR_METRICS_SNAPSHOTS=on
    startReviewAutoSend(); // off unless REVIEW_AUTO_SEND_FROM is set
    startClientJourney(); // T-30 verification + 48 h greeting; off unless CLIENT_JOURNEY_FROM is set
    startMetaLeadRetries(); // Meta Lead Ads: off unless META_APP_SECRET, META_ACCESS_TOKEN and META_WEBHOOK_VERIFY_TOKEN are set
    startMetaAdsSync(); // Meta ad spend sync: off unless META_APP_SECRET, META_ACCESS_TOKEN and META_AD_ACCOUNTS are set
    startMetaCapi(); // lead results back to Meta: off unless META_CAPI_DATASET_ID is set AND switched on in the app
    startBookingIntelSweep(); // dead slots every 30 min, only with BOOKING_INTEL_SWEEP=on; alerts only when switched on in its settings
    startMetaIgSync(); // Instagram insights → Socials: off unless META_APP_SECRET, META_ACCESS_TOKEN and META_IG_ACCOUNTS are set
    startLeadResponseWatch(); // speed to lead: a lead from a form left waiting past the alert time tells its salesperson and the sales managers

    // Auto-sync Timebox employees on server boot
    performTimeboxEmployeeSync()
      .then((res) => console.log(`[Timebox] Auto-sync complete: ${res.message}`))
      .catch((err) => console.error('[Timebox] Boot sync failed:', err?.message || err));

    // Auto-sync Timebox employees periodically every 30 minutes
    const TIMEBOX_AUTO_SYNC_INTERVAL_MS = 30 * 60 * 1000;
    setInterval(() => {
      performTimeboxEmployeeSync()
        .then((res) => console.log(`[Timebox] Periodic sync: ${res.message}`))
        .catch((err) => console.error('[Timebox] Periodic sync failed:', err?.message || err));
    }, TIMEBOX_AUTO_SYNC_INTERVAL_MS);
  } else {
    console.log(
      'MongoDB connection skipped: Please provide a valid MONGO_URI in the .env file'
    );
  }

  const server = app.listen(PORT, '0.0.0.0', () => console.log(`Server running on port ${PORT}`));
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`\n⚠️  [Port In Use] Port ${PORT} is already in use by another running instance.`);
      console.error(`   The backend is already active on http://localhost:${PORT}`);
      console.error(`   If you need to restart, terminate the existing process on port ${PORT} first.\n`);
      process.exit(0);
    }
    throw err;
  });
};

startServer();

