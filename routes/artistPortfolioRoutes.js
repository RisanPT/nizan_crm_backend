import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { portfolioLinkGuard } from '../middleware/portfolioLinkGuard.js';
import { postConsentAttach } from '../middleware/postConsentAttach.js';
import { portfolioPhotoUpload, profilePhotoUpload } from '../middleware/portfolioPhotoUpload.js';
import { isPortfolioArtist } from '../utils/portfolioAccess.js';
import {
  getMe, setMyInstagram, getMyPosts, getMyWork, getMyRaw, uploadMyPhotos, getOthers, getReels, getArtists, getFilters,
  putPeerReview, getMyReviews, putHeadReview, getHeadQueue, getHeadArtist, putRejection, resubmitMyWork,
} from '../controllers/artistPortfolioController.js';

// /api/artist-portfolio — the artists' portfolio (controllers/artistPortfolioController.js). Every handler checks who may (the artist
// herself, or the Artist Head / Creative Director / management).
import {
  addDropboxWorks, creditInstagramPost, getGalleryWorks, getInstagramPosts, getItemMedia, getTraining, removeDropboxWork, setItemOutcome,
  setItemCredits, setPersonSkills, getVersionMedia,
} from '../controllers/artistGalleryController.js';
import {
  PIECE_LIMIT_BYTES, cancelUpload, finishUpload, ownUpload, putUploadPiece, startEditedUpload, startRawVideo, startSubmissionVideo,
} from '../controllers/portfolioUploadController.js';
import {
  getRawClip, getSubmissions, reviewItem, submitWork, uploadVersion, withdrawSubmission,
} from '../controllers/portfolioSubmissionController.js';
import { getReadyToPost, setPosted } from '../controllers/readyToPostController.js';
import {
  createHighlight, deleteHighlight, deleteLibraryStory, deleteStory, getArtistStories, getHighlight, getProfilePhoto, getStories, getStoryArchive,
  getStoryFile, getStoryLibrary, getStoryViewers, markStorySeen, removeProfilePhoto, removeStory, setProfilePhoto, startProfilePhoto, startStoryUpload,
  updateHighlight,
} from '../controllers/artistStoryController.js';

const router = express.Router();
// no login (a photo / video player cannot send it): a story's file opens at an address made for one viewer, for a few hours; the profile
// photo an artist set opens at its own unguessable address, as HR's photos do (controllers/artistStoryController.js)
router.get('/story-file/:token', getStoryFile);
router.get('/photos/:token', getProfilePhoto);
// the Dropbox links go only to those who may open the works outside the app (middleware/portfolioLinkGuard.js) — and to them, each
// work with the bride's "OK to post" (middleware/postConsentAttach.js)
router.use(protect, portfolioLinkGuard, postConsentAttach);

// only an artist may make the server take in photos — checked BEFORE the upload is read
const artistsOnly = (req, res, next) => (isPortfolioArtist(req.user) ? next() : res.status(403).json({ message: 'The portfolio is for the artists and assistants.' }));

router.get('/me', getMe);
router.put('/me/instagram', setMyInstagram);
router.get('/posts', getMyPosts);
router.get('/reviews', getMyReviews);
router.get('/others', getOthers);
router.get('/reels', getReels); // the artist login's first screen: every artist's videos, the last uploaded first
router.get('/artists', getArtists);
router.get('/filters', getFilters);
router.put('/others/:postId/reviews/:artistId', putPeerReview);
router.get('/works/:bookingId', getMyWork);
router.get('/works/:bookingId/raw', getMyRaw);
router.post('/works/:bookingId/photos', artistsOnly, portfolioPhotoUpload, uploadMyPhotos);
// her rejected work, sent again (utils/portfolioRejection.js)
router.post('/works/:bookingId/resubmit', resubmitMyWork);
// the Artist Gallery's two ways in — Meta (credit an Instagram post to a work) and Dropbox links (controllers/artistGalleryController.js)
router.get('/manage/works', getGalleryWorks);
router.get('/manage/instagram', getInstagramPosts);
router.post('/manage/instagram/:postId/credit', creditInstagramPost);
router.post('/manage/dropbox', addDropboxWorks);
router.delete('/manage/items/:id', removeDropboxWork);
// a photo / video kept out of the gallery as Rejected — for training (or put back); the heads' Training list of them
router.put('/manage/items/:id/outcome', setItemOutcome);
router.put('/manage/items/:id/credits', setItemCredits); // who did which part (Makeup / Hair / Draping)
router.put('/manage/people/:employeeId/skills', setPersonSkills);
router.get('/training', getTraining);
// files from the app into Dropbox, in pieces (controllers/portfolioUploadController.js): her raw videos; the Creative Director's edits.
// A piece is read only once the upload is known to be the sender's own.
router.post('/works/:bookingId/videos', startRawVideo);
router.post('/manage/uploads', startEditedUpload);
router.put('/uploads/:id', ownUpload, express.raw({ type: () => true, limit: PIECE_LIMIT_BYTES }), putUploadPiece);
router.post('/uploads/:id/finish', ownUpload, finishUpload);
router.delete('/uploads/:id', ownUpload, cancelUpload);
router.get('/items/:id/media', getItemMedia);
// an artist sends her edited video + raw clips to the Creative Director; the CD approves it or sends it back (locked for her till a new
// version is approved) — controllers/portfolioSubmissionController.js
router.post('/works/:bookingId/submission-video', startSubmissionVideo);
router.post('/works/:bookingId/submit', submitWork);
router.put('/items/:id/version', uploadVersion);
router.delete('/items/:id/submission', withdrawSubmission);
router.get('/items/:id/raw/:n', getRawClip);
router.get('/items/:id/versions/:n/media', getVersionMedia);
router.get('/manage/submissions', getSubmissions);
router.put('/manage/items/:id/review', reviewItem);
// the approved videos Marketing posts on Instagram: the list, and posted (its link) / not posting / undo (controllers/readyToPostController.js)
router.get('/manage/ready', getReadyToPost);
router.put('/manage/items/:id/post', setPosted);
// the artists' stories (24 hours; only what she posts — a work is never a story by itself), her Highlights and her own profile photo — the files go to
// the company Dropbox in pieces (PUT /uploads/:id, then POST /uploads/:id/finish) (controllers/artistStoryController.js)
router.get('/stories', getStories);
// the Creative Director's Stories tab: every story, kept for good (CD / admin / management only)
router.get('/manage/stories', getStoryLibrary);
router.delete('/manage/stories/:id', deleteLibraryStory);
router.get('/stories/archive', getStoryArchive);
router.post('/stories/upload', startStoryUpload);
router.post('/stories/:id/seen', markStorySeen);
router.get('/stories/:id/viewers', getStoryViewers);
router.put('/stories/:id/remove', removeStory);
router.delete('/stories/:id', deleteStory);
router.get('/people/:employeeId/stories', getArtistStories);
router.post('/highlights', createHighlight);
router.get('/highlights/:id', getHighlight);
router.put('/highlights/:id', updateHighlight);
router.delete('/highlights/:id', deleteHighlight);
router.post('/me/photo', artistsOnly, profilePhotoUpload, setProfilePhoto); // her photo → Cloudinary (2026-12-21)
router.post('/me/photo/upload', startProfilePhoto); // an older app's way (Dropbox pieces → copied into Cloudinary)
router.delete('/me/photo', removeProfilePhoto);
router.get('/head/queue', getHeadQueue);
router.get('/head/artist/:employeeId', getHeadArtist);
router.put('/head/works/:bookingId/reviews/:artistId', putHeadReview);
// reject an artist's work for the portfolio, or accept it again
router.put('/head/works/:bookingId/rejection/:artistId', putRejection);

export default router;
