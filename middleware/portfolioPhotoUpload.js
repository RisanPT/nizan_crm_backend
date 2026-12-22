import multer from 'multer';

// The artists' portfolio photo upload (field `photos`): straight from the phone into the work's Dropbox folder
// (controllers/artistPortfolioController.js). Buffered in memory and sent to Dropbox one at a time — nothing touches the server's disk.
// Mounted after the login and the artist checks, so nobody else can make the server buffer files. What a file really is comes from its
// bytes ([photoTypeOf]), never from its name or the type the phone claims.

export const MAX_PHOTOS_PER_UPLOAD = 10;
export const MAX_PHOTOS_PER_DAY = 40;
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

// the types a phone may claim for a photo (iPhones often send HEIC as octet-stream); the bytes decide
const CLAIMED = /^(image\/(jpe?g|png|webp|heic|heif)|application\/octet-stream)$/;

/** What a photo really is, from its first bytes → 'jpg' | 'png' | 'webp' | 'heic' | null (not a photo the portfolio takes). */
export const photoTypeOf = (buf) => {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG') return 'png';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  // ISO base media: "....ftyp" + an image brand (HEIC / HEIF from a phone camera)
  if (buf.toString('latin1', 4, 8) === 'ftyp' && ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'].includes(buf.toString('latin1', 8, 12))) return 'heic';
  return null;
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PHOTO_BYTES, files: MAX_PHOTOS_PER_UPLOAD, fields: 5 },
  fileFilter: (req, file, cb) => {
    const claimed = String(file.mimetype || '').split(';')[0].trim().toLowerCase();
    if (CLAIMED.test(claimed)) return cb(null, true);
    return cb(new multer.MulterError('LIMIT_UNEXPECTED_FILE', file.fieldname), false);
  },
});

export const portfolioPhotoUpload = (req, res, next) => {
  upload.array('photos', MAX_PHOTOS_PER_UPLOAD)(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ message: `Each photo must be under ${MAX_PHOTO_BYTES / 1024 / 1024} MB.` });
    if (err.code === 'LIMIT_FILE_COUNT') return res.status(400).json({ message: `Add at most ${MAX_PHOTOS_PER_UPLOAD} photos at a time.` });
    if (err.code === 'LIMIT_UNEXPECTED_FILE') return res.status(415).json({ message: 'Only photos (JPEG, PNG, WebP or HEIC) can be added here. Videos go through "Upload videos".' });
    return res.status(400).json({ message: 'Could not read those photos.' });
  });
};

// Her own profile photo (field `photo`, one file) — kept in Cloudinary (controllers/artistStoryController.js setProfilePhoto). Mounted
// after the login and the artist check, like the work photos.
export const MAX_PROFILE_PHOTO_UPLOAD_BYTES = 10 * 1024 * 1024;
const oneProfilePhoto = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PROFILE_PHOTO_UPLOAD_BYTES, files: 1, fields: 2 },
  fileFilter: (req, file, cb) => {
    const claimed = String(file.mimetype || '').split(';')[0].trim().toLowerCase();
    if (CLAIMED.test(claimed)) return cb(null, true);
    return cb(new multer.MulterError('LIMIT_UNEXPECTED_FILE', file.fieldname), false);
  },
});

export const profilePhotoUpload = (req, res, next) => {
  oneProfilePhoto.single('photo')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ message: `The photo must be under ${MAX_PROFILE_PHOTO_UPLOAD_BYTES / 1024 / 1024} MB.` });
    if (err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT') return res.status(415).json({ message: 'Choose one photo (JPEG, PNG or WebP).' });
    return res.status(400).json({ message: 'Could not read that photo.' });
  });
};
