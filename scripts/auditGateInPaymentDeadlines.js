/** Read-only preview of bookings the Gate-in payment deadline worker will expire.
 * Does not update bookings, slots, invoices, or payment submissions.
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import PreAdvice from '../src/models/PreAdvice.js';
import Invoice from '../src/models/Invoice.js';
import PaymentSubmission from '../src/models/PaymentSubmission.js';
import { gateInPaymentDeadline, isOverdueUnpaidBooking } from '../src/utils/gateInPaymentDeadline.js';

const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
if (!uri) throw new Error('Set MONGODB_URI (or MONGO_URI) before running the audit.');
const now = new Date();
const fmt = new Intl.DateTimeFormat('en-US', {timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'});
const day = Object.fromEntries(fmt.formatToParts(now).map(p=>[p.type,p.value]));
const today = `${day.year}-${day.month}-${day.day}`;
const filter = {deletedAt:null,status:'READY_FOR_GATE_IN',
  workflowStage:{$in:['READY_FOR_GATE_IN','GATE_IN_PAYMENT_SUBMITTED']},
  'gateIn.actualGateInAt':null, scheduledGateDateIn:{$lte:today}};
let scanned=0,eligible=0,waitingReview=0,paid=0,missingInvoices=0,notYetDue=0;
try {
  await mongoose.connect(uri, {autoIndex:false,serverSelectionTimeoutMS:10000});
  for await (const booking of PreAdvice.find(filter).select('_id bookingReference company scheduledGateDateIn scheduledGateTimeIn gateIn status workflowStage')
    .lean().cursor({batchSize:50})) {
    scanned++;
    const deadline = gateInPaymentDeadline(booking);
    if (!deadline || now.getTime() < deadline.getTime() + 60000) {notYetDue++;continue;}
    const invoice = await Invoice.findOne({booking:booking._id,type:'GATE_IN'}).select('_id status paidAmount balance total').lean();
    if (!invoice) {missingInvoices++;continue;}
    const evidence = await PaymentSubmission.find({invoice:invoice._id,status:'PENDING_VERIFICATION'})
      .select('status submittedAt createdAt').lean();
    if (isOverdueUnpaidBooking(booking,invoice,evidence,now)) {
      eligible++;
      if (eligible<=30) console.log('[WOULD_AUTO_CANCEL]', JSON.stringify({bookingId:String(booking._id),bookingReference:booking.bookingReference,
        scheduledGateInAt:deadline.toISOString(),invoiceStatus:invoice.status,paidAmount:invoice.paidAmount,balance:invoice.balance}));
    } else if (evidence.some(e=>new Date(e.submittedAt||e.createdAt)<deadline)) waitingReview++;
    else paid++;
  }
  console.log('[GATE_IN_DEADLINE_DRY_RUN]',JSON.stringify({scanned,eligible,waitingReview,paid,missingInvoices,notYetDue}));
  console.log('NO CHANGES MADE. Check historic bookings before enabling GATE_IN_AUTO_CANCEL_ENABLED=true.');
} finally {await mongoose.disconnect();}
