import multer from 'multer';

// Orientation plan PDF (2026-12-02): one PDF per request in the `file` field,
// held in memory and streamed to Cloudinary by utils/orientationMedia.js.
// Mounted after protect so anonymous callers can't make the server buffer files.

export const MAX_ORIENTATION_PDF_BYTES = 20 * 1024 * 1024; // 20 MB

// Browsers sometimes send PDFs as application/octet-stream, so the extension decides then.
export const isOrientationPdf = (file) => {
  const mime = String(file?.mimetype || '').split(';')[0].trim().toLowerCase();
  if (!/\.pdf$/i.test(String(file?.originalname || ''))) return false;
  return mime === 'application/pdf' || mime === 'application/octet-stream' || mime === 'application/x-pdf';
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_ORIENTATION_PDF_BYTES, files: 1, fields: 2, fieldSize: 1024 },
  fileFilter: (req, file, cb) => {
    if (isOrientationPdf(file)) return cb(null, true);
    return cb(new multer.MulterError('LIMIT_UNEXPECTED_FILE', file.fieldname), false);
  },
});

export const orientationDocUpload = (req, res, next) => {
  upload.single('file')(req, res, (err) => {
    if (!err) {
      if (!req.file) return res.status(400).json({ message: 'Choose a PDF to upload.' });
      return next();
    }
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ message: `That PDF is too large (max ${MAX_ORIENTATION_PDF_BYTES / 1048576} MB).` });
    }
    if (err.code === 'LIMIT_UNEXPECTED_FILE') {
      return res.status(400).json({ message: 'Only PDF files can be uploaded for an orientation plan.' });
    }
    return res.status(400).json({ message: 'Could not read the upload.' });
  });
};
