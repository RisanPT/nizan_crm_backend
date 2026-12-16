import test from 'node:test';
import assert from 'node:assert/strict';
import { renderPrintPdf } from '../controllers/whatsappController.js';

// POST /api/whatsapp/pdf — the Windows / mobile app's Print/Share gets the same
// PDF WhatsApp sends ("Client PDF"), rendered here; nothing is sent.

const mockRes = () => {
  const r = { statusCode: 200, headers: {}, body: null };
  r.status = (c) => { r.statusCode = c; return r; };
  r.set = (k, v) => { r.headers[k] = v; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.send = (b) => { r.body = b; return r; };
  return r;
};

test('pdf: needs a page', async () => {
  const res = mockRes();
  await renderPrintPdf({ body: {} }, res);
  assert.equal(res.statusCode, 400);
});

test('pdf: the print page comes back as a PDF', { timeout: 120000 }, async () => {
  const res = mockRes();
  await renderPrintPdf({ body: { html: '<html><body><h1>BOOKING CONFIRMATION</h1></body></html>' } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Content-Type'], 'application/pdf');
  assert.equal(Buffer.from(res.body).subarray(0, 5).toString('latin1'), '%PDF-');
});
