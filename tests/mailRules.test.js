// Pure unit tests: node --test tests/mailRules.test.js
// Internal mail rules that need no database: which files may be attached, which attachment links a mail accepts,
// and that leadership logins can use their own mail (but still can't write elsewhere).
// The full flow (send, threads, BCC, privacy, trash) is in tests/e2e/internal-mail.e2e.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isAllowedMailFile, MAX_MAIL_FILE_BYTES, MAX_MAIL_ATTACHMENTS } from '../middleware/mailUpload.js';
import { isOurMailAttachmentUrl, MAIL_FOLDER } from '../utils/mailMedia.js';
import { ceoVerdict } from '../utils/ceoAccess.js';

const file = (originalname, mimetype) => ({ originalname, mimetype });

test('attachment types: documents and images in, everything else out', () => {
  for (const [n, m] of [
    ['offer.pdf', 'application/pdf'],
    ['notice.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['old.doc', 'application/msword'],
    ['sheet.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['deck.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    ['list.csv', 'text/csv'],
    ['note.txt', 'text/plain'],
    ['photo.JPG', 'image/jpeg'],
    ['shot.png', 'image/png'],
    // browsers often send Office files as a generic type: the extension decides
    ['budget.xlsx', 'application/octet-stream'],
  ]) assert.equal(isAllowedMailFile(file(n, m)), true, n);
  for (const [n, m] of [
    ['run.exe', 'application/octet-stream'],
    ['page.html', 'text/html'],
    ['script.js', 'text/javascript'],
    ['icon.svg', 'image/svg+xml'],
    ['fake.pdf.exe', 'application/pdf'],
    ['noext', 'application/pdf'],
    ['photo.jpg', 'text/html'],
  ]) assert.equal(isAllowedMailFile(file(n, m)), false, n);
  assert.equal(MAX_MAIL_FILE_BYTES, 10 * 1024 * 1024);
  assert.equal(MAX_MAIL_ATTACHMENTS, 5);
});

test('a mail only carries files uploaded to CRM mail', () => {
  const prev = process.env.CLOUDINARY_CLOUD_NAME;
  process.env.CLOUDINARY_CLOUD_NAME = 'teamn';
  try {
    assert.equal(isOurMailAttachmentUrl(`https://res.cloudinary.com/teamn/raw/upload/v1/${MAIL_FOLDER}/a.pdf`), true);
    assert.equal(isOurMailAttachmentUrl(`https://res.cloudinary.com/teamn/image/upload/v1/${MAIL_FOLDER}/a.jpg`), true);
    assert.equal(isOurMailAttachmentUrl(`https://res.cloudinary.com/other/raw/upload/v1/${MAIL_FOLDER}/a.pdf`), false, 'other account');
    assert.equal(isOurMailAttachmentUrl('https://res.cloudinary.com/teamn/raw/upload/v1/team_n_crm/chat/a.pdf'), false, 'other folder');
    assert.equal(isOurMailAttachmentUrl(`http://res.cloudinary.com/teamn/raw/upload/${MAIL_FOLDER}/a.pdf`), false, 'not https');
    assert.equal(isOurMailAttachmentUrl(`https://evil.example/${MAIL_FOLDER}/a.pdf`), false);
    assert.equal(isOurMailAttachmentUrl(''), false);
  } finally {
    if (prev === undefined) delete process.env.CLOUDINARY_CLOUD_NAME;
    else process.env.CLOUDINARY_CLOUD_NAME = prev;
  }
});

test('opening an attachment: the right file type; documents a browser can show open inline, Office files download', async () => {
  const { attachmentDelivery } = await import('../controllers/mailController.js');
  assert.deepEqual(attachmentDelivery('Offer Letter.PDF'), { mime: 'application/pdf', inline: true });
  assert.deepEqual(attachmentDelivery('photo.jpg'), { mime: 'image/jpeg', inline: true });
  assert.equal(attachmentDelivery('notes.txt').inline, true);
  assert.deepEqual(attachmentDelivery('policy.docx'), {
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    inline: false,
  });
  assert.equal(attachmentDelivery('budget.xlsx').inline, false);
  assert.deepEqual(attachmentDelivery('weird.bin'), { mime: 'application/octet-stream', inline: false });
  // leadership may open attachments (a read)
  assert.equal(ceoVerdict('GET', '/api/mail/attachments/abc/0?token=x').ok, true);
});

test('a stored Cloudinary link → the asset for a signed download (works when plain PDF delivery is blocked)', async () => {
  const { cloudinaryAssetFromUrl, signedMailDownloadUrl } = await import('../utils/mailMedia.js');
  assert.deepEqual(
    cloudinaryAssetFromUrl(`https://res.cloudinary.com/teamn/raw/upload/v1764500000/${MAIL_FOLDER}/Offer%20Letter_ab12.pdf`),
    { resourceType: 'raw', publicId: `${MAIL_FOLDER}/Offer Letter_ab12.pdf`, format: '' },
  );
  assert.deepEqual(
    cloudinaryAssetFromUrl(`https://res.cloudinary.com/teamn/image/upload/v17/${MAIL_FOLDER}/photo_x1.jpg`),
    { resourceType: 'image', publicId: `${MAIL_FOLDER}/photo_x1`, format: 'jpg' },
  );
  assert.deepEqual(
    cloudinaryAssetFromUrl(`https://res.cloudinary.com/teamn/raw/upload/${MAIL_FOLDER}/a.docx`),
    { resourceType: 'raw', publicId: `${MAIL_FOLDER}/a.docx`, format: '' },
  );
  assert.equal(cloudinaryAssetFromUrl('https://evil.example/x.pdf'), null);
  const signed = signedMailDownloadUrl(`https://res.cloudinary.com/teamn/raw/upload/v1/${MAIL_FOLDER}/a.pdf`);
  assert.match(signed, /^https:\/\/api\.cloudinary\.com\/v1_1\/[^/]*\/raw\/download\?/);
  assert.match(signed, /public_id=team_n_crm%2Fmail%2Fa\.pdf/);
  assert.match(signed, /signature=/);
  assert.match(signed, /expires_at=/);
});

test('Phase 2: record link labels, who manages shared templates, leadership may keep their own signature / templates', async () => {
  const { linkLabel } = await import('../controllers/mailController.js');
  const { canManageSharedTemplates } = await import('../controllers/mailExtrasController.js');
  assert.equal(linkLabel('lead', { name: 'Fathima' }), 'Lead · Fathima');
  assert.equal(linkLabel('booking', { bookingNumber: 'TN-1042', customerName: 'Anu' }), 'Booking TN-1042 · Anu');
  assert.equal(linkLabel('booking', { _id: '64b7f0c2a1b2c3d4e5f60718', customerName: 'Anu' }), 'Booking F60718 · Anu');
  assert.equal(linkLabel('employee', { name: 'Binu Raj', employeeCode: 'NZ-1003' }), 'Binu Raj (NZ-1003)');
  assert.equal(linkLabel('employee', null), '');

  assert.equal(canManageSharedTemplates({ role: 'admin' }), true);
  assert.equal(canManageSharedTemplates({ role: 'HR' }), true);
  for (const role of ['manager', 'crm', 'sales', 'ceo', '']) assert.equal(canManageSharedTemplates({ role }), false, role);

  for (const [m, u] of [
    ['PUT', '/api/mail/settings'],
    ['POST', '/api/mail/templates'],
    ['PUT', '/api/mail/templates/abc'],
    ['DELETE', '/api/mail/templates/abc'],
    ['GET', '/api/mail/linked?type=lead&id=abc'],
  ]) assert.equal(ceoVerdict(m, u).ok, true, `${m} ${u}`);
});

test('leadership logins can use their own mail, and are still read-only elsewhere', () => {
  for (const [m, u] of [
    ['GET', '/api/mail/folders/inbox'],
    ['GET', '/api/mail/threads/abc'],
    ['POST', '/api/mail/send'],
    ['POST', '/api/mail/drafts'],
    ['PUT', '/api/mail/drafts/abc'],
    ['DELETE', '/api/mail/drafts/abc'],
    ['PATCH', '/api/mail/threads/abc'],
    ['DELETE', '/api/mail/threads/abc'],
    ['POST', '/api/mail/attachments'],
    ['POST', '/api/mail/send?x=1'],
  ]) assert.equal(ceoVerdict(m, u).ok, true, `${m} ${u}`);
  for (const [m, u] of [
    ['POST', '/api/mail/send/extra'],
    ['POST', '/api/mail/recipients'],
    ['POST', '/api/leads'],
  ]) assert.equal(ceoVerdict(m, u).ok, false, `${m} ${u}`);
});
