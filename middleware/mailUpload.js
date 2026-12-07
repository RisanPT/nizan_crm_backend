import multer from 'multer';

// Internal-mail attachments: one file per request in the `file` field, held in
// memory and streamed to Cloudinary by utils/mailMedia.js (nothing on disk).
// Mounted AFTER protect so anonymous callers can't make the server buffer files.

export const MAX_MAIL_FILE_BYTES = 10 * 1024 * 1024; // 10 MB per file
export const MAX_MAIL_ATTACHMENTS = 5; // per mail (checked on send / draft save)

export const baseMime = (mime) => String(mime || '').split(';')[0].trim().toLowerCase();

export const MAIL_IMAGE_MIME = /^image\/(jpe?g|png|webp|gif)$/;
const DOC_MIME = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain',
  'text/csv',
]);
const ALLOWED_EXT = /\.(pdf|docx?|xlsx?|pptx?|txt|csv|jpe?g|png|webp|gif)$/i;

// Browsers often send Office files as application/octet-stream, so the file
// name's extension decides when the type is that generic.
export const isAllowedMailFile = (file) => {
  const mime = baseMime(file?.mimetype);
  const name = String(file?.originalname || '');
  if (!ALLOWED_EXT.test(name)) return false;
  return MAIL_IMAGE_MIME.test(mime) || DOC_MIME.has(mime) || mime === 'application/octet-stream';
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_MAIL_FILE_BYTES, files: 1, fields: 2, fieldSize: 1024 },
  fileFilter: (req, file, cb) => {
    if (isAllowedMailFile(file)) return cb(null, true);
    return cb(new multer.MulterError('LIMIT_UNEXPECTED_FILE', file.fieldname), false);
  },
});

export const mailUpload = (req, res, next) => {
  upload.single('file')(req, res, (err) => {
    if (!err) {
      if (!req.file) return res.status(400).json({ message: 'Choose a file to attach.' });
      return next();
    }
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ message: `That file is too large (max ${MAX_MAIL_FILE_BYTES / 1048576} MB).` });
    }
    if (err.code === 'LIMIT_UNEXPECTED_FILE') {
      return res.status(400).json({ message: 'Only PDF, Word, Excel, PowerPoint, text/CSV and image files can be attached.' });
    }
    if (err.code === 'LIMIT_FILE_COUNT') {
      return res.status(400).json({ message: 'Attach one file at a time.' });
    }
    return res.status(400).json({ message: 'Could not read the upload.' });
  });
};
