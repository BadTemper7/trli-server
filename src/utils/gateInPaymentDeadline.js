import { AppError } from './http.js';

// Gate appointments are saved as local civil dates/hours, not UTC timestamps.
// The Philippines observes UTC+08:00 without daylight-saving transitions.
export const MANILA_TIME_ZONE = 'Asia/Manila';
export const AUTO_CANCEL_AFTER_SCHEDULE_MS = 60_000;

export function scheduledGateInInstant(date, time) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ||
      !/^([01]\d|2[0-3]):00$/.test(String(time || ''))) return null;
  const civilDay = new Date(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(civilDay.getTime()) || civilDay.toISOString().slice(0, 10) !== date) return null;
  const instant = new Date(`${date}T${time}:00+08:00`);
  return Number.isFinite(instant.getTime()) ? instant : null;
}

export function gateInPaymentDeadline(booking) {
  return scheduledGateInInstant(booking?.scheduledGateDateIn, booking?.scheduledGateTimeIn);
}

export function gateInPaymentWindowClosed(booking, now = new Date()) {
  const deadline = gateInPaymentDeadline(booking);
  return Boolean(deadline && now.getTime() >= deadline.getTime());
}

export function gateInCancellationDue(booking, now = new Date()) {
  const deadline = gateInPaymentDeadline(booking);
  return Boolean(deadline && now.getTime() >= deadline.getTime() + AUTO_CANCEL_AFTER_SCHEDULE_MS);
}

export function gateInInvoiceFullyPaid(invoice) {
  if (!invoice) return false;
  const balance = Number(invoice.balance);
  const total = Number(invoice.total);
  return Number.isFinite(balance) && balance <= 0.005 &&
    (invoice.status === 'PAID' || (total === 0 && invoice.status !== 'CANCELLED'));
}

export function pendingEvidenceBeforeDeadline(payments, deadline) {
  if (!deadline) return false;
  return (payments || []).some(payment => {
    if (payment.status !== 'PENDING_VERIFICATION') return false;
    const submitted = payment.submittedAt || payment.createdAt;
    const timestamp = submitted ? new Date(submitted) : null;
    return timestamp && Number.isFinite(timestamp.getTime()) && timestamp.getTime() < deadline.getTime();
  });
}

export function isOverdueUnpaidBooking(booking, invoice, payments = [], now = new Date()) {
  if (!booking || booking.deletedAt || booking.status !== 'READY_FOR_GATE_IN' ||
      !['READY_FOR_GATE_IN', 'GATE_IN_PAYMENT_SUBMITTED'].includes(booking.workflowStage) ||
      booking.gateIn?.actualGateInAt || !invoice || gateInInvoiceFullyPaid(invoice) ||
      !gateInCancellationDue(booking, now)) return false;
  // A customer may have paid before the deadline but be waiting for an admin
  // to review the submitted evidence. Never cancel that booking automatically.
  if (pendingEvidenceBeforeDeadline(payments, gateInPaymentDeadline(booking))) return false;
  return true;
}

export function requireOpenGateInPaymentWindow(booking, now = new Date()) {
  if (!booking || ['CANCELLED', 'REJECTED'].includes(booking.status))
    throw new AppError('This booking is cancelled or rejected and cannot accept Gate-in payments.', 409);
  const deadline = gateInPaymentDeadline(booking);
  if (!deadline) throw new AppError('Booking does not have a valid scheduled Gate-in date and time.', 409);
  if (now.getTime() >= deadline.getTime())
    throw new AppError('The scheduled Gate-in payment deadline has passed. Contact the terminal to arrange a new booking.', 409);
  return deadline;
}
