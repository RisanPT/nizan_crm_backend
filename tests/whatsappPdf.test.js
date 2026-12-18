import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createSendWhatsAppDocument, renderPrintPdf } from '../controllers/whatsappController.js';
import { closePdfBrowser } from '../utils/htmlToPdf.js';

after(() => closePdfBrowser());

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

test('sendWhatsAppDocument returns 500 when htmlToPdf fails without a fallback PDF', async () => {
  const handler = createSendWhatsAppDocument({
    renderHtml: async () => {
      throw new Error('Could not find Chrome');
    },
  });
  const res = mockRes();
  await handler({ params: { mode: 'handover' }, body: { kind: 'confirmation', html: '<html></html>' } }, res);
  assert.equal(res.statusCode, 500);
  assert.equal(res.body.error, 'Could not create the invoice PDF on the server. Nothing was sent.');
});

test('sendWhatsAppDocument falls back to uploaded PDF buffer when htmlToPdf fails', async () => {
  const handler = createSendWhatsAppDocument({
    renderHtml: async () => {
      throw new Error('Could not find Chrome');
    },
  });
  const res = mockRes();
  // Passes PDF check and reaches booking/quotation validation rather than failing 500 at htmlToPdf
  await handler(
    {
      params: { mode: 'handover' },
      body: { kind: 'quotation', html: '<html></html>', reference: 'Q-1', customer_name: 'Bride', phone: 'bad' },
      file: { buffer: Buffer.from('%PDF-1.4 mock') },
    },
    res
  );
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /WhatsApp number/);
});
