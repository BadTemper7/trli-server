import mongoose from 'mongoose';
import PreAdvice from '../models/PreAdvice.js';
import Invoice from '../models/Invoice.js';
import PaymentSubmission from '../models/PaymentSubmission.js';
import { releaseSlot } from '../utils/bookingSlots.js';
import {
  gateInPaymentDeadline, isOverdueUnpaidBooking,
} from '../utils/gateInPaymentDeadline.js';
import { auditAdminAction } from './adminAuditService.js';
import { createNotification } from './notificationService.js';
import { clearSummaryCache } from '../utils/summaryCache.js';
import { emitToAdminModule, getIO } from '../socket/index.js';
import { MODULES } from '../constants/permissions.js';

export const AUTO_CANCEL_REASON = 'Gate-in payment was not fully verified by the scheduled Gate-in deadline.';
const MAX_SCAN = 2500;
let activeRun = null;

function manilaToday(now) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const result = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${result.year}-${result.month}-${result.day}`;
}

function candidatesFilter(now) {
  return {
    deletedAt: null,
    status: 'READY_FOR_GATE_IN',
    workflowStage: { $in: ['READY_FOR_GATE_IN', 'GATE_IN_PAYMENT_SUBMITTED'] },
    'gateIn.actualGateInAt': null,
    scheduledGateDateIn: { $lte: manilaToday(now) },
  };
}

/** Idempotent and transaction-safe across multiple server processes. */
export async function cancelOneOverdueGateIn(id, now = new Date()) {
  const session = await mongoose.startSession();
  let outcome = null;
  try {
    await session.withTransaction(async () => {
      const booking = await PreAdvice.findOne({ _id: id, ...candidatesFilter(now) }).session(session);
      if (!booking) return;
      const invoice = await Invoice.findOne({ booking: booking._id, type: 'GATE_IN' }).session(session);
      if (!invoice) return; // No issued invoice: needs manual operational review.
      const evidence = await PaymentSubmission.find({ invoice: invoice._id, status: 'PENDING_VERIFICATION' })
        .select('status submittedAt createdAt').session(session).lean();
      if (!isOverdueUnpaidBooking(booking, invoice, evidence, now)) return;

      const deadline = gateInPaymentDeadline(booking);
      const previousInvoiceStatus = invoice.status;
      const credited = Number(invoice.paidAmount || 0);
      const pendingEvidence = evidence.length > 0;
      booking.status = 'CANCELLED';
      booking.cancellation = {
        cancelledAt: now, cancelledBy: null, reason: AUTO_CANCEL_REASON,
        source: 'GATE_IN_PAYMENT_DEADLINE', scheduledPaymentDeadlineAt: deadline,
      };
      booking.statusHistory.push({ status: 'CANCELLED', changedAt: now, note: AUTO_CANCEL_REASON });
      booking.gateIn.payment.status = 'CANCELLED';
      // Do not rewrite payment transactions, verified receipts or amounts.
      // Partially paid invoices stay available for manual refund/reconciliation.
      if (credited <= 0 && !pendingEvidence && ['UNPAID', 'PARTIALLY_PAID', 'PAYMENT_SUBMITTED'].includes(invoice.status)) {
        invoice.status = 'CANCELLED';
        await invoice.save({ session });
      }
      await booking.save({ session });
      await releaseSlot(booking._id, booking.scheduledGateDateIn, booking.scheduledGateTimeIn, session);
      await auditAdminAction({ action: 'GATE_IN_PAYMENT_DEADLINE_AUTO_CANCELLED',
        changes: {
          module: 'GATE_IN', actor: 'SYSTEM', bookingReference: booking.bookingReference,
          containerNumber: booking.containerNumber, companyId: String(booking.company),
          scheduledPaymentDeadlineAt: deadline, cancelledAt: now,
          invoiceId: String(invoice._id), invoiceNumber: invoice.number,
          oldInvoiceStatus: previousInvoiceStatus, newInvoiceStatus: invoice.status,
          verifiedPaidAmount: credited, remainingBalance: invoice.balance,
          requiresReconciliation: credited > 0 || pendingEvidence,
          reason: AUTO_CANCEL_REASON,
        }, session });
      outcome = {
        id: String(booking._id), company: String(booking.company),
        bookingReference: booking.bookingReference, invoiceId: String(invoice._id),
        requiresReconciliation: credited > 0 || pendingEvidence, cancelledAt: now,
      };
    });
  } finally { await session.endSession(); }

  if (outcome) {
    clearSummaryCache();
    const payload = { id: outcome.id, status: 'CANCELLED',
      cancellation: { cancelledAt: outcome.cancelledAt, reason: AUTO_CANCEL_REASON },
      bookingReference: outcome.bookingReference };
    emitToAdminModule(MODULES.GATE_IN, 'gate-in:updated', payload);
    emitToAdminModule(MODULES.PRE_ADVICE, 'pre-advice:cancelled', payload);
    emitToAdminModule(MODULES.PAYMENT_HISTORY, 'invoice:updated', { id: outcome.invoiceId, bookingId: outcome.id });
    getIO()?.to(`company:${outcome.company}`).emit('pre-advice:status-updated', payload);
    getIO()?.to(`company:${outcome.company}`).emit('invoice:updated', { id: outcome.invoiceId, bookingId: outcome.id });
    const detail = outcome.requiresReconciliation ? ' Existing payment records require staff reconciliation.' : '';
    await Promise.allSettled([
      createNotification({ company: outcome.company, audience: 'CLIENT',
        type: 'GATE_IN_BOOKING_EXPIRED', title: 'Gate-in booking automatically cancelled',
        message: `${outcome.bookingReference} was cancelled after its Gate-in payment deadline.${detail}`,
        data: { id: outcome.id, bookingId: outcome.id, invoiceId: outcome.invoiceId } }),
      createNotification({ company: outcome.company, audience: 'ADMIN',
        type: 'GATE_IN_BOOKING_EXPIRED', title: 'Gate-in booking expired (unpaid)',
        message: `${outcome.bookingReference} passed its payment deadline.${detail}`,
        data: { id: outcome.id, bookingId: outcome.id, invoiceId: outcome.invoiceId },
        module: MODULES.GATE_IN }),
    ]);
  }
  return outcome;
}

async function executeCancellationSweep(now = new Date()) {
  let scanned = 0, cancelled = 0, errors = 0;
  // Cursor bounds memory for large collections. Every candidate is rechecked
  // in a transaction immediately before the status/slot change commits.
  const cursor = PreAdvice.find(candidatesFilter(now))
    .select('_id scheduledGateDateIn scheduledGateTimeIn')
    .sort({ scheduledGateDateIn: 1, scheduledGateTimeIn: 1, _id: 1 })
    .limit(MAX_SCAN).lean().cursor({ batchSize: 50 });
  for await (const candidate of cursor) {
    scanned++;
    try { if (await cancelOneOverdueGateIn(candidate._id, now)) cancelled++; }
    catch (error) {
      errors++;
      console.error('[GATE_IN_AUTO_CANCEL_ONE_FAILED]', { bookingId: String(candidate._id), message: error.message });
    }
  }
  if (scanned === MAX_SCAN) console.warn('[GATE_IN_AUTO_CANCEL_SCAN_LIMIT]', { max: MAX_SCAN });
  if (cancelled || errors) console.info('[GATE_IN_AUTO_CANCEL_SWEEP]', { scanned, cancelled, errors });
  return { scanned, cancelled, errors };
}

/** Prevent a second sweep from running concurrently inside one Node process. */
export function runGateInAutoCancellation(now = new Date()) {
  if (activeRun) return activeRun;
  activeRun = executeCancellationSweep(now).finally(() => { activeRun = null; });
  return activeRun;
}
