import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { denyClientOfficialDocument } from '../src/middleware/adminOnlyDocuments.js';
import { gateInPaymentPresentation } from '../../client/src/lib/gateInPaymentAccess.js';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

test('legacy official-document requests return a non-cacheable 403 without rendering a document', () => {
  for (const [method, path] of ['GET', 'HEAD'].flatMap(method => [
    '/api/client/container-tracking/live/example/pass/GATE_IN',
    '/api/client/container-tracking/historical/example/pass/GATE_OUT',
    '/api/invoices/example/pdf', '/api/invoices/example/receipt',
  ].map(path => [method, path]))) {
    const reply = { headers: {}, statusCode: 200, body: null };
    const res = {
      set(name, value) { reply.headers[name] = value; return this; },
      status(code) { reply.statusCode = code; return this; },
      json(body) { reply.body = body; return this; },
    };
    denyClientOfficialDocument({ method, path, user: { company: { _id: 'example' } } }, res);
    assert.equal(reply.statusCode, 403);
    assert.equal(reply.headers['Cache-Control'], 'private, no-store');
    assert.equal(reply.body.code, 'DOCUMENT_ADMIN_ONLY');
    assert.equal(reply.body.success, false);
  }
});

test('only admin routes can serve generated PDFs; billing JSON, proofs and payments retain their handlers', () => {
  const invoices = read('../src/routes/invoiceRoutes.js');
  const tracking = read('../src/routes/containerTrackingRoutes.js');
  const gateOut = read('../src/routes/clientGateOutRoutes.js');
  for (const path of ['/:id/pdf', '/:id/receipt']) {
    assert.ok(invoices.includes(`clientInvoices.get('${path}',denyClientOfficialDocument)`));
    assert.ok(invoices.includes(`adminInvoices.get('${path}',requirePermission(MODULES.PAYMENT_HISTORY,ACTIONS.VIEW),downloadFinancialPdf)`));
  }
  assert.ok(invoices.includes('clientInvoices.use(auth)'));
  assert.ok(invoices.includes('adminInvoices.use(adminAuth,requirePasswordChanged)'));
  assert.ok(invoices.includes("clientInvoices.get('/:id',getClientInvoice)"));
  assert.ok(invoices.includes("clientInvoices.get('/payments/:id/proof',proofFile)"));
  assert.ok(invoices.includes("clientInvoices.post('/:id/payment',requireVerified,paymentProofUpload.single('proof'),submitProof)"));
  assert.ok(invoices.includes("clientInvoices.post('/:id/cash-choice',requireVerified,selectClientCashPayment)"));
  assert.ok(tracking.includes("clientTracking.get('/:source/:id/pass/:type',denyClientOfficialDocument)"));
  assert.ok(tracking.includes("adminTracking.get('/:source/:id/pass/:type',requirePermission(MODULES.CONTAINER_TRACKING,ACTIONS.VIEW),printPass)"));
  assert.ok(gateOut.includes("adminGateOutReview.get('/:id/invoice/pdf',requirePermission(MODULES.GATE_OUT,ACTIONS.VIEW),adminGateOutPdf)"));
  assert.ok(gateOut.includes("adminGateOutReview.get('/:id/receipt',requirePermission(MODULES.GATE_OUT,ACTIONS.VIEW),adminGateOutPdf)"));
  assert.match(read('../src/controllers/invoiceController.js'), /downloadFinancialPdf = asyncHandler\(async \(req,res\) => \{\s*if\(!req\.admin\)/);
  assert.match(read('../src/controllers/containerTrackingController.js'), /printPass=asyncHandler\(async\(req,res\)=>\{\s*if\(!req\.admin\)/);
});

test('client source does not request official documents and preserves supporting-document previews', () => {
  const root = new URL('../../client/src/', import.meta.url);
  const files = readdirSync(root, { recursive: true }).filter(path => /\.(jsx|js)$/.test(path));
  for (const path of files) {
    const source = readFileSync(new URL(path.replaceAll('\\', '/'), root), 'utf8');
    assert.doesNotMatch(source, /PassPreview|downloadContainerPass|onPassPreview|View (?:Gate-in|Gate-out) receipt|View Invoice PDF|View receipt|\/invoices\/[^\n`'" ]+\/(?:pdf|receipt)\b|\/client\/container-tracking\/[^\n`'" ]+\/pass\//i, path);
  }
  assert.equal(existsSync(new URL('components/booking/PassPreview.jsx', root)), false);
  assert.equal(existsSync(new URL('lib/containerPass.js', root)), false);
  const detail = read('../../client/src/pages/portal/PreAdviceDetail.jsx');
  const payments = read('../../client/src/pages/portal/Invoices.jsx');
  const modal = read('../../client/src/components/payment/BookingPaymentModal.jsx');
  assert.match(detail, /DocumentPreview path=\{`\/files\/pre-advice\//);
  assert.match(payments, /View submitted proof/);
  assert.match(payments, /Payment verification history/);
  assert.match(payments, /Outstanding balance/);
  assert.match(modal, /<InvoiceTransactionBreakdown invoice=\{invoice\}/);
  assert.match(modal, /<BookingGateInPayment/);
});

test('verified Gate-in still opens billing details instead of advertising a receipt', () => {
  assert.equal(gateInPaymentPresentation({ status: 'PAID' }).action, 'View Gate-in payment details');
  assert.equal(gateInPaymentPresentation({ status: 'UNPAID' }).action, 'Pay Gate-in charges');
});
