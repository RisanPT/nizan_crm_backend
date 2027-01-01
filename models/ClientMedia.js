// THE BRIDE'S OWN PHOTOS AND VIDEOS of her day (the user, 2026-12-15: "the link to collect the photos and videos of client directly for
// the CRM"; chose: event photos & videos, Dropbox's own upload page, sent with the completion message and from a button). One per
// booking: the Dropbox upload link (a file request — she needs no Dropbox account) into "Client uploads" in the bride's folder, and the
// files found there (controllers/clientMediaController.js).
import mongoose from 'mongoose';

const fileSchema = new mongoose.Schema(
  {
    path: { type: String, default: '' },
    name: { type: String, default: '' },
    size: { type: Number, default: 0 },
    // 'picture' | 'video' | 'other' (utils/dropboxFolder.js folderMediaOf)
    kind: { type: String, default: 'other' },
    at: { type: Date, default: null },
  },
  { _id: false }
);

const clientMediaSchema = new mongoose.Schema(
  {
    bookingId: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: true, unique: true },
    // where her files go, and the upload page into it
    folderPath: { type: String, default: '' },
    // the upload page's own folder (services/uploadPages.js): her files are moved to folderPath when they arrive; '' = the page drops them
    // straight into folderPath (a link made before 2027-01-01)
    uploadPath: { type: String, default: '' },
    fileRequestId: { type: String, default: '' },
    url: { type: String, default: '' },
    // what is in the folder, as last read (newest first)
    files: { type: [fileSchema], default: [] },
    checkedAt: { type: Date, default: null },
    // the newest file's time (the Client photos list, newest first)
    lastFileAt: { type: Date, default: null },
    // how many files Marketing has been told about (told once per new batch)
    told: { type: Number, default: 0 },
    // the link sent to her by hand (Manage Booking) — how often, last when and by whom
    sentCount: { type: Number, default: 0 },
    lastSentAt: { type: Date, default: null },
    lastSentByName: { type: String, default: '' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    createdByName: { type: String, default: '' },
  },
  { timestamps: true }
);

clientMediaSchema.index({ lastFileAt: -1 });
clientMediaSchema.index({ checkedAt: 1 });

export default mongoose.models.ClientMedia || mongoose.model('ClientMedia', clientMediaSchema);
