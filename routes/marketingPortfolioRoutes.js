import express from 'express';
import multer from 'multer';
import { MAX_PDF_BYTES } from '../utils/shootBoard.js';
import asyncHandler from 'express-async-handler';
import { protect } from '../middleware/authMiddleware.js';
import { attachMarketingAccess } from '../controllers/marketingEodController.js';
import { canEnterCreative } from '../controllers/contentController.js';
import {
  addMoodboard, renameMoodboardItem, removeMoodboard, addCameraRefs, renameCameraRef, removeCameraRef, saveLogistics,
  tickChecklist,
  markFrameShot,
  uploadShootDocument,
  getShootDocument,
  renameShootDocument,
  removeShootDocument,
  listShoots, getShoot, createShoot, updateShoot, deleteShoot, getSetup, getCalendar, getReports, getBookingOptions, getShootOptions, getBookingContent,
} from '../controllers/marketingPortfolioController.js';
import { getQuality, getArtistQuality } from '../controllers/workQualityController.js';
import {
  listCelebrities, getCelebrity, createCelebrity, updateCelebrity, deleteCelebrity, addInteraction, removeInteraction,
  listVendors, getVendor, createVendor, updateVendor, deleteVendor,
} from '../controllers/marketingContactsController.js';
import { getEditSetup, listEdits, listShootEdits, makeShootEdits, updateEdit, startEdit, addEditVersion, reviewEdit } from '../controllers/shootEditController.js';
import * as TA from '../controllers/talentController.js';
import * as PA from '../controllers/portfolioAutomationController.js';
import { getOutputs, setOutputPost } from '../controllers/shootPostingController.js';
import { requestShootCost, saveShootCost } from '../controllers/shootCostController.js';

// /api/marketing/portfolio — the Creative Portfolio (Shoot Planner, Production Calendar, Shoot Reports, and a booking's Content card).
// The Gallery reads the shared
// asset library at /api/marketing/socials/assets. Marketing roles only; the CEO / Executive Director read it through the leadership guard.
const router = express.Router();

// a PDF arrives in memory (checked, then kept by services/shootFiles.js) — its own multer, so this router never loads config/cloudinary.js
const pdfMulter = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_PDF_BYTES, files: 1 } });
const pdfUpload = (req, res, next) =>
  pdfMulter.single('file')(req, res, (err) => {
    if (err?.code === 'LIMIT_FILE_SIZE') {
      res.status(413);
      return next(new Error('A PDF can be at most 25 MB — make it smaller, or share it as a link.'));
    }
    next(err);
  });
router.use(protect);
router.use(attachMarketingAccess);
router.use(
  asyncHandler(async (req, res, next) => {
    if (await canEnterCreative(req.user)) return next(); // Marketing, or the Creative Director
    res.status(403);
    throw new Error('Only the Marketing team can open Portfolio Management.');
  }),
);

router.get('/setup', getSetup);
// Artist Quality: the clients' reviews of each artist's works, with the works' photos and videos
router.get('/quality', getQuality);
router.get('/quality/artist/:key', getArtistQuality);
router.get('/calendar', getCalendar);
router.get('/reports', getReports);
router.get('/booking-options', getBookingOptions); // works a shoot can be linked to
router.get('/shoot-options', getShootOptions); // shoots a post or an asset can be attached to
router.get('/bookings/:id/content', getBookingContent); // a booking's linked shoots and their content checklist
router.route('/shoots').get(listShoots).post(createShoot);
// the celebrities the team works with (their shoots and portfolio are read from the shoots) and the vendors it hires for shoots
router.route('/celebrities').get(listCelebrities).post(createCelebrity);
router.route('/celebrities/:id').get(getCelebrity).put(updateCelebrity).delete(deleteCelebrity);
router.post('/celebrities/:id/interactions', addInteraction);
router.delete('/celebrities/:id/interactions/:key', removeInteraction);
router.route('/vendors').get(listVendors).post(createVendor);
router.route('/vendors/:id').get(getVendor).put(updateVendor).delete(deleteVendor);
router.route('/shoots/:id').get(getShoot).put(updateShoot).delete(deleteShoot);
// the shoot's EDIT JOBS (each planned output: its editor, versions, review) and the Editing board (controllers/shootEditController.js)
router.get('/edits/setup', getEditSetup);
router.get('/edits', listEdits);
router.get('/shoots/:id/edits', listShootEdits);
router.post('/shoots/:id/edits/make', makeShootEdits);
router.put('/edits/:id', updateEdit);
router.post('/edits/:id/start', startEdit);
router.post('/edits/:id/version', addEditVersion);
router.put('/edits/:id/review', reviewEdit);
// Portfolio automation (2026-12-17): a shoot's Dropbox folder, the Automation settings, shoot templates, suggested shoots
router.post('/shoots/:id/dropbox/prepare', PA.prepareShootDropbox);
router.post('/shoots/:id/dropbox/check', PA.checkShootDropbox);
router.post('/shoots/:id/unsorted/assign', PA.assignUnsorted);
router.delete('/shoots/:id/unsorted', PA.dismissUnsorted);
router.post('/shoots/:id/template', PA.saveShootAsTemplate);
router.route('/automation').get(PA.getAutomation).put(PA.saveAutomation);
router.post('/automation/gather', PA.gatherVideos);
router.post('/automation/make-folders', PA.makeMissingFolders);
router.get('/automation/space', PA.getDropboxSpace);
router.route('/templates').get(PA.listTemplates).post(PA.createTemplate);
router.route('/templates/:id').put(PA.updateTemplate).delete(PA.archiveTemplate);
router.get('/suggested-shoots', PA.getSuggestedShoots);
// Ready to post → Shoot outputs: the approved outputs of shoots to post on Instagram (controllers/shootPostingController.js)
router.get('/outputs', getOutputs);
router.put('/outputs/:id/post', setOutputPost);
// TALENT (Phase 4): who is in each shoot, releases, agreements, "see it first" + finals links, ratings (Phase 5: vendors too), tags
router.route('/shoots/:id/talent').get(TA.getShootTalent).put(TA.saveShootTalent);
router.post('/shoots/:id/talent/:key/release', TA.sendRelease);
router.post('/shoots/:id/finals-link', TA.shootFinalsLink);
router.get('/shoots/:id/to-rate', TA.shootToRate);
router.post('/outputs/:id/watch-link', TA.outputWatchLink);
router.get('/talent/brides', TA.listBrides);
router.route('/talent/:id/agreements').get(TA.listAgreements).post(TA.createAgreement);
router.put('/agreements/:id', TA.updateAgreement);
router.post('/talent/:id/rate', TA.rateTalent);
router.put('/talent/:id/tag', TA.tagTalent);
router.post('/vendors/:id/rate', TA.rateVendor);
// Cost & Approval: the shoot's other cost lines, and sending the cost to the Finance Head (who decides at /api/shoot-costs)
router.put('/shoots/:id/cost', saveShootCost);
router.post('/shoots/:id/cost/request', requestShootCost);
// the moodboard (pictures and links) and Crew & Logistics, changed from their own tabs
router.route('/shoots/:id/moodboard').post(addMoodboard).patch(renameMoodboardItem).delete(removeMoodboard);
// Camera Movement: its reference pictures and video links (its PDFs: /documents with part=camera)
router.route('/shoots/:id/camera').post(addCameraRefs).patch(renameCameraRef).delete(removeCameraRef);
router.put('/shoots/:id/logistics', saveLogistics);
router.patch('/shoots/:id/logistics/check', tickChecklist); // one checklist line ticked (never undoes another person's tick)
router.patch('/shoots/:id/storyboard/:key', markFrameShot); // one frame ticked as filmed on the shoot day
// PDFs on the moodboard / storyboard: uploaded (25 MB at most), read in the app, renamed, removed
router.post('/shoots/:id/documents', pdfUpload, uploadShootDocument);
router.route('/shoots/:id/documents/:key').get(getShootDocument).patch(renameShootDocument).delete(removeShootDocument);

export default router;
