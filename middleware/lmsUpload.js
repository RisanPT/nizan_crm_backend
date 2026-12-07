import multer from 'multer';

// Training & LMS uploads (2026-12-04), one file per request in the `file` field,
// held in memory and sent to Cloudinary by utils/lmsMedia.js.
//  - images: course cover photos and training result photos (JPG / PNG / WebP, ≤ 10 MB)
//  - presentations: the course's PPT / PPTX / PDF (≤ 25 MB)

export const MAX_LMS_IMAGE = 10 * 1024 * 1024;
export const MAX_LMS_PRESENTATION = 25 * 1024 * 1024;
const baseMime = (m) => String(m || '').split(';')[0].trim().toLowerCase();

export const isLmsImage = (f) =>
  /\.(jpe?g|png|webp)$/i.test(String(f?.originalname || '')) &&
  (/^image\/(jpe?g|png|webp)$/.test(baseMime(f?.mimetype)) || baseMime(f?.mimetype) === 'application/octet-stream');

export const isLmsPresentation = (f) =>
  /\.(pdf|pptx?)$/i.test(String(f?.originalname || '')) &&
  [
    'application/pdf',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/octet-stream',
  ].includes(baseMime(f?.mimetype));

const make = (limit, accept, kind) => {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: limit, files: 1, fields: 2, fieldSize: 1024 },
    fileFilter: (req, file, cb) =>
      accept(file) ? cb(null, true) : cb(new multer.MulterError('LIMIT_UNEXPECTED_FILE', file.fieldname), false),
  });
  return (req, res, next) => {
    upload.single('file')(req, res, (err) => {
      if (!err) {
        if (!req.file) return res.status(400).json({ message: `Choose a ${kind} to upload.` });
        return next();
      }
      if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ message: `That file is too large (max ${limit / 1048576} MB).` });
      if (err.code === 'LIMIT_UNEXPECTED_FILE') {
        return res.status(400).json({ message: kind === 'photo' ? 'Only JPG, PNG or WebP photos can be uploaded.' : 'Only PDF, PPT or PPTX files can be uploaded.' });
      }
      return res.status(400).json({ message: 'Could not read the upload.' });
    });
  };
};

export const lmsImageUpload = make(MAX_LMS_IMAGE, isLmsImage, 'photo');
export const lmsPresentationUpload = make(MAX_LMS_PRESENTATION, isLmsPresentation, 'file');
