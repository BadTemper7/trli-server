import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import {
  scheduledGateInInstant, gateInPaymentDeadline, gateInPaymentWindowClosed,
  gateInCancellationDue, gateInInvoiceFullyPaid, pendingEvidenceBeforeDeadline,
  isOverdueUnpaidBooking, requireOpenGateInPaymentWindow,
} from '../src/utils/gateInPaymentDeadline.js';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const code = file => readFileSync(resolve(repo,file),'utf8');
const booking = (attrs={}) => ({status:'READY_FOR_GATE_IN',workflowStage:'READY_FOR_GATE_IN',
  scheduledGateDateIn:'2026-11-26',scheduledGateTimeIn:'16:00',gateIn:{actualGateInAt:null},...attrs});
const invoice = (attrs={}) => ({status:'UNPAID',total:4256,balance:4256,paidAmount:0,...attrs});
const at = time => new Date(time);

// November 26 at 16:00 in Manila is 08:00 UTC.
test('Historical gate-in payment deadline uses Asia/Manila and validates hourly slots',()=>{
  assert.equal(scheduledGateInInstant('2026-11-26','16:00').toISOString(),'2026-11-26T08:00:00.000Z');
  assert.equal(gateInPaymentDeadline(booking()).toISOString(),'2026-11-26T08:00:00.000Z');
  assert.equal(scheduledGateInInstant('2026-02-30','16:00'),null);
  assert.equal(scheduledGateInInstant('2026-11-26','16:30'),null);
  assert.equal(scheduledGateInInstant('2026-11-26','24:00'),null);
});

test('Payment window closes at scheduled time; auto-cancellation is due at 4:01 PM',()=>{
  assert.equal(gateInPaymentWindowClosed(booking(),at('2026-11-26T07:59:59Z')),false);
  assert.equal(gateInPaymentWindowClosed(booking(),at('2026-11-26T08:00:00Z')),true);
  assert.equal(gateInCancellationDue(booking(),at('2026-11-26T08:00:59Z')),false);
  assert.equal(gateInCancellationDue(booking(),at('2026-11-26T08:01:00Z')),true);
  assert.doesNotThrow(()=>requireOpenGateInPaymentWindow(booking(),at('2026-11-26T07:59:59Z')));
  assert.throws(()=>requireOpenGateInPaymentWindow(booking(),at('2026-11-26T08:00:00Z')),error=>error.status===409);
});

test('Fully paid and zero-rated invoices are never auto-cancelled',()=>{
  const now=at('2026-11-26T08:02:00Z');
  assert.equal(gateInInvoiceFullyPaid(invoice({status:'PAID',paidAmount:4256,balance:0})),true);
  assert.equal(gateInInvoiceFullyPaid(invoice({status:'PAID',balance:1})),false);
  assert.equal(gateInInvoiceFullyPaid(invoice({status:'PAID',total:0,balance:0})),true);
  assert.equal(isOverdueUnpaidBooking(booking(),invoice({status:'PAID',balance:0}),[],now),false);
  assert.equal(isOverdueUnpaidBooking(booking(),invoice({status:'PAID',total:0,balance:0}),[],now),false);
});

test('Timely submitted proof stays under review; late or rejected evidence does not block cancellation',()=>{
  const now=at('2026-11-26T08:02:00Z');
  const pending=[{status:'PENDING_VERIFICATION',submittedAt:at('2026-11-26T07:59:00Z')}];
  const late=[{status:'PENDING_VERIFICATION',submittedAt:at('2026-11-26T08:00:10Z')}];
  const rejected=[{status:'REJECTED',submittedAt:at('2026-11-26T07:59:00Z')}];
  assert.equal(pendingEvidenceBeforeDeadline(pending,gateInPaymentDeadline(booking())),true);
  assert.equal(isOverdueUnpaidBooking(booking({workflowStage:'GATE_IN_PAYMENT_SUBMITTED'}),invoice({status:'PAYMENT_SUBMITTED'}),pending,now),false);
  assert.equal(isOverdueUnpaidBooking(booking(),invoice(),late,now),true);
  assert.equal(isOverdueUnpaidBooking(booking(),invoice(),rejected,now),true);
  assert.equal(isOverdueUnpaidBooking(booking(),invoice(),[],now),true);
});

test('Cancelled, unapproved, deleted or physically entered containers never expire through this worker',()=>{
  const now=at('2026-11-26T08:02:00Z');
  assert.equal(isOverdueUnpaidBooking(booking({status:'CANCELLED'}),invoice(),[],now),false);
  assert.equal(isOverdueUnpaidBooking(booking({workflowStage:'BOOKING_SUBMITTED',status:'SUBMITTED'}),invoice(),[],now),false);
  assert.equal(isOverdueUnpaidBooking(booking({deletedAt:at('2026-11-26T07:00:00Z')}),invoice(),[],now),false);
  assert.equal(isOverdueUnpaidBooking(booking({gateIn:{actualGateInAt:at('2026-11-26T07:00:00Z')}}),invoice(),[],now),false);
  assert.equal(isOverdueUnpaidBooking(booking(),null,[],now),false);
  assert.throws(()=>requireOpenGateInPaymentWindow(booking({status:'CANCELLED'}),at('2026-11-26T07:00:00Z')),error=>error.status===409);
});

test('Auto cancellation and legacy pass recovery use audited transactional backend paths',()=>{
  const service=code('server/src/services/gateInAutoCancellationService.js');
  assert.match(service,/session\.withTransaction\(/);
  assert.match(service,/releaseSlot\(/);
  assert.match(service,/GATE_IN_PAYMENT_DEADLINE_AUTO_CANCELLED/);
  assert.match(service,/pendingEvidenceBeforeDeadline|isOverdueUnpaidBooking/);
  assert.match(service,/createNotification\(/);
  const app=code('server/src/server.js');
  assert.match(app,/GATE_IN_AUTO_CANCEL_ENABLED/);
  assert.match(app,/setInterval\(runDeadlineSweep, 15000\)/);
  const routes=code('server/src/routes/operationsRoutes.js');
  assert.match(routes,/release\/\:id\/pass\/ensure/);
  const ops=code('server/src/controllers/operationsController.js');
  assert.match(ops,/export const ensureReleasePassReference/);
  assert.match(ops,/requireValidGateOutPass\(item,req\.body\?\.passReference\)/);
  assert.match(ops,/item\.gateOut\.passUsedAt=now/);
  const release=code('admin/src/pages/ReleaseContainer/ReleaseContainerPage.jsx');
  assert.match(release,/Issue Missing Reference/);
  assert.match(release,/Verify Pass Reference/);
  assert.match(release,/setPassReference\(item\?\.gateOut\?\.passReference/);
});
