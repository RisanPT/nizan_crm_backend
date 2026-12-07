import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { portfolioPhotoUpload } from '../middleware/portfolioPhotoUpload.js';
import { isPortfolioArtist } from '../utils/portfolioAccess.js';
import {
  getMe, setMyInstagram, getMyPosts, getMyWork, getMyRaw, uploadMyPhotos, getOthers, getArtists, getFilters,
  putPeerReview, getMyReviews, putHeadReview, getHeadQueue, getHeadArtist,
} from '../controllers/artistPortfolioController.js';

// /api/artist-portfolio — the artists' portfolio (controllers/artistPortfolioController.js). Every handler checks who may (the artist
// herself, or the Artist Head / Creative Director / management).
import { addDropboxWorks, creditInstagramPost, getGalleryWorks, getInstagramPosts, getItemMedia, removeDropboxWork } from '../controllers/artistGalleryController.js';

const router = express.Router();
router.use(protect);

// only an artist may make the server take in photos — checked BEFORE the upload is read
const artistsOnly = (req, res, next) => (isPortfolioArtist(req.user) ? next() : res.status(403).json({ message: 'The portfolio is for the artists and assistants.' }));

router.get('/me', getMe);
router.put('/me/instagram', setMyInstagram);
router.get('/posts', getMyPosts);
router.get('/reviews', getMyReviews);
router.get('/others', getOthers);
router.get('/artists', getArtists);
router.get('/filters', getFilters);
router.put('/others/:postId/reviews/:artistId', putPeerReview);
router.get('/works/:bookingId', getMyWork);
router.get('/works/:bookingId/raw', getMyRaw);
router.post('/works/:bookingId/photos', artistsOnly, portfolioPhotoUpload, uploadMyPhotos);
// the Artist Gallery's two ways in — Meta (credit an Instagram post to a work) and Dropbox links (controllers/artistGalleryController.js)
router.get('/manage/works', getGalleryWorks);
router.get('/manage/instagram', getInstagramPosts);
router.post('/manage/instagram/:postId/credit', creditInstagramPost);
router.post('/manage/dropbox', addDropboxWorks);
router.delete('/manage/items/:id', removeDropboxWork);
router.get('/items/:id/media', getItemMedia);
router.get('/head/queue', getHeadQueue);
router.get('/head/artist/:employeeId', getHeadArtist);
router.put('/head/works/:bookingId/reviews/:artistId', putHeadReview);

export default router;
