import express from 'express';
import {
  createUser,
  deleteUser,
  getMe,
  getUsers,
  login,
  updateUser,
  grantDriverLogin,
  setDriverLoginAccess,
  provisionEmployeeLogin,
  bulkProvisionEmployees,
  renderSetPasswordPage,
  submitSetPassword,
} from '../controllers/authController.js';
import { getArtistLogin, grantArtistLogin, setArtistLogin } from '../controllers/artistLoginController.js';
import { protect } from '../middleware/authMiddleware.js';

const router = express.Router();

router.post('/login', login);
router.get('/me', protect, getMe);
router.get('/users', protect, getUsers);
router.post('/users', protect, createUser);
router.post('/users/driver-login', protect, grantDriverLogin);
router.put('/users/driver-login/:employeeId', protect, setDriverLoginAccess);
// a temporary artist's login: only her own works (utils/temporaryArtist.js); before '/users/:id'
router.post('/users/artist-login', protect, grantArtistLogin);
router.route('/users/artist-login/:employeeId').get(protect, getArtistLogin).put(protect, setArtistLogin);
router.put('/users/:id', protect, updateUser);
router.delete('/users/:id', protect, deleteUser);

// ESS provisioning (HR-only) + the public set-password flow.
router.post('/provision-employee', protect, provisionEmployeeLogin);
router.post('/provision-employees', protect, bulkProvisionEmployees);
router.get('/set-password/:token', renderSetPasswordPage);
router.post('/set-password', submitSetPassword);

export default router;
