import mongoose from 'mongoose';

const documentSchema = new mongoose.Schema({
  type: String,
  name: String,
  storedName: String,
  mimeType: String,
  size: Number,
}, { _id: true });

const historySchema = new mongoose.Schema({
  status: String,
  changedAt: { type: Date, default: Date.now },
  note: String,
}, { _id: false });


const workflowHistorySchema = new mongoose.Schema({
  stage: {
    type: String,
    enum: [
      'BOOKING_SUBMITTED',
      'BOOKING_APPROVED',
      'READY_FOR_GATE_IN',
      'GATE_IN_PAYMENT_SUBMITTED',
      'GATE_IN',
      'INVENTORY',
      'STORAGE',
      'GATE_OUT_REQUESTED',
      'GATE_OUT_PAYMENT_PENDING',
      'GATE_OUT_PAYMENT_SUBMITTED',
      'GATE_OUT_APPROVED',
      'READY_FOR_RELEASE',
      'CONTAINER_RELEASED',
    ],
    required: true,
  },
  changedAt: { type: Date, default: Date.now },
  note: { type: String, default: '' },
}, { _id: false });


const paymentSchema = new mongoose.Schema({
  status: { type: String, enum: ['PENDING', 'SUBMITTED', 'CANCELLED', 'VERIFIED', 'REJECTED'], default: 'PENDING' },
  amountDue: { type: Number, default: 0, min: 0 },
  amountSubmitted: { type: Number, default: 0, min: 0 },
  referenceNumber: { type: String, default: '' },
  method: { type: String, default: '' },
  submittedAt: { type: Date, default: null },
  submittedBy: { type: String, default: null },
  cancelledAt: { type: Date, default: null },
  cancelledBy: { type: String, default: null },
  cancellationReason: { type: String, default: '' },
}, { _id: false });


const gateInInspectionSchema = new mongoose.Schema({
  status: { type: String, enum: ['PENDING', 'ACCEPTED', 'REJECTED'], default: 'PENDING' },
  sealNumber: { type: String, default: '' },
  sealIntact: { type: Boolean, default: null },
  containerCondition: [{
    type: String,
    enum: ['GOOD', 'DENTED', 'RUST', 'HOLE', 'DOOR DAMAGE', 'OTHER'],
  }],
  remarks: { type: String, default: '' },
  rejectionReason: { type: String, default: '' },
  inspectedAt: { type: Date, default: null },
  inspectedBy: { type: String, default: null },
}, { _id: false });

const gateInSchema = new mongoose.Schema({
  inspection: { type: gateInInspectionSchema, default: () => ({}) },
  payment: { type: paymentSchema, default: () => ({}) },
  actualGateInAt: { type: Date, default: null },
  passReference: {type:String,default:null},
  passUsedAt: {type:Date,default:null},
  processedBy: { type: String, default: null },
  remarks: { type: String, default: '' },
}, { _id: false });

const inventorySchema = new mongoose.Schema({
  status: { type: String, enum: ['PENDING', 'IN_YARD', 'IN_STORAGE', 'RELEASE_PENDING', 'RELEASED'], default: 'PENDING' },
  receivedAt: { type: Date, default: null },
  receivedBy: { type: String, default: null },
  condition: [{ type: String, enum: ['GOOD', 'DENTED', 'RUST', 'HOLE', 'DOOR DAMAGE', 'OTHER', 'DAMAGED', 'FOR_INSPECTION'] }],
  sealNumber: { type: String, default: '' },
  notes: { type: String, default: '' },
}, { _id: false });

const gateOutSchema = new mongoose.Schema({
  approvalStatus: {type:String,enum:['NONE','PENDING_APPROVAL','APPROVED','REJECTED','RELEASED'],default:'NONE'},
  requestedAt: { type: Date, default: null },
  requestedBy: { type: String, default: null },
  scheduledDate: { type: String, default: '' },
  scheduledTime: { type: String, default: '' },
  truckPlateNumber: { type: String, default: '' },
  driverName: { type: String, default: '' },
  payment: { type: paymentSchema, default: () => ({}) },
  approvedAt: { type: Date, default: null },
  passReference: {type:String,default:null},
  passUsedAt: {type:Date,default:null},
  approvedBy: { type: String, default: null },
  readyForReleaseAt: { type: Date, default: null },
  // Recorded by the approving admin, before Gate-out payment verification.
  // These are retained independently of physical-release notes and cannot be
  // inferred from the Gate-in inspection.
  conditionUponRelease: [{type:String,enum:['GOOD','DENTED','RUST','HOLE','DOOR DAMAGE','OTHER']}],
  conditionRemarks: {type:String,default:''},
  conditionRecordedAt: {type:Date,default:null},
  conditionRecordedBy: {type:String,default:null},
  releasedAt: { type: Date, default: null },
  releasedBy: { type: String, default: null },
  remarks: { type: String, default: '' },
  finalDaysInTerminal: {type:Number,default:null},
}, { _id: false });

const storageSchema = new mongoose.Schema({
  status: {
    type: String,
    enum: ['WAITING_STORAGE', 'STORED', 'RELEASE_PENDING', 'RELEASED'],
    default: null,
  },
  block: { type: mongoose.Schema.Types.ObjectId, ref: 'StorageBlock', default: null },
  bay: { type: Number, default: null },
  row: { type: Number, default: null },
  tier: { type: Number, default: null },
  storedAt: { type: Date, default: null },
  storedBy: { type: String, default: null },
}, { _id: false });

const schema = new mongoose.Schema({
  deletedAt:{type:Date,default:null},
  deletedBy:{type:mongoose.Schema.Types.ObjectId,ref:'AdminUser',default:null},
  bookingReference: { type: String, unique: true, index: true },
  company: { type: mongoose.Schema.Types.ObjectId, ref: 'ClientCompany', required: true, index: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'ClientUser', required: true },
  containerNumber: { type: String, required: true, trim: true, uppercase: true, index: true },
  containerSize: { type: String, enum: ['20FT', '40FT'], required: true },
  containerType: { type: String, enum: ['DRY CONTAINER', 'REEFER', 'TANK CONTAINER', 'OPEN TOP', 'FLAT RACK'], required: true },
  loadStatus: { type: String, enum: ['EMPTY', 'LOADED'], required: true },
  transactionClassification: { type: String, enum: ['LOCAL', 'INTERNATIONAL'], required: true },
  scheduledGateDateIn: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  scheduledGateTimeIn: { type: String, required: true, match: /^([01]\d|2[0-3]):00$/ },
  shippingLine: { type: String, required: true },
  truckPlateNumber: { type: String, required: true },
  driverName: { type: String, required: true },
  driverLicenceNumber: { type: String, required: true },
  hauler: { type: String, required: true },
  blNumber: String,
  vesselVoyage: String,
  weight: { type: Number, required: true, min: 0 },
  cargoDescription: String,
  remarks: String,
  documents: [documentSchema],
  rateSnapshots: {type:[mongoose.Schema.Types.Mixed],default:undefined},
  billingSettingsSnapshot: {type:mongoose.Schema.Types.Mixed,default:undefined},
  manualRateAmounts: {type:Map,of:Number,default:()=>new Map()},
  status: { type: String, enum: ['DRAFT', 'SUBMITTED', 'REJECTED', 'SCHEDULED', 'READY_FOR_GATE_IN', 'GATED_IN', 'COMPLETED', 'CANCELLED'], default: 'SUBMITTED' },
  preAdviceReview: { decision: {type:String,enum:['PENDING','APPROVED','REJECTED'],default:'PENDING'},reason:{type:String,default:''},reviewedAt:Date,reviewedBy:{type:mongoose.Schema.Types.ObjectId,ref:'AdminUser'} },
  statusHistory: [historySchema],
  cancellation: {
    cancelledAt: { type: Date, default: null },
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'ClientUser', default: null },
    reason: { type: String, default: '' },
    source: { type: String, default: '' },
    scheduledPaymentDeadlineAt: { type: Date, default: null },
  },
  workflowStage: {
    type: String,
    enum: [
      'BOOKING_SUBMITTED', 'BOOKING_APPROVED', 'READY_FOR_GATE_IN',
      'GATE_IN_PAYMENT_SUBMITTED', 'GATE_IN', 'INVENTORY', 'STORAGE',
      'GATE_OUT_REQUESTED', 'GATE_OUT_PAYMENT_PENDING', 'GATE_OUT_PAYMENT_SUBMITTED',
      'GATE_OUT_APPROVED', 'READY_FOR_RELEASE', 'CONTAINER_RELEASED',
    ],
    default: 'BOOKING_SUBMITTED',
    index: true,
  },
  workflowHistory: [workflowHistorySchema],
  storage: { type: storageSchema, default: () => ({}) },
  gateIn: { type: gateInSchema, default: () => ({}) },
  inventory: { type: inventorySchema, default: () => ({}) },
  gateOut: { type: gateOutSchema, default: () => ({}) },
}, { timestamps: true });

schema.index(
  { 'storage.block': 1, 'storage.bay': 1, 'storage.row': 1, 'storage.tier': 1 },
  {
    unique: true,
    partialFilterExpression: {
      'storage.status': 'STORED',
      'storage.block': { $type: 'objectId' },
      'storage.bay': { $type: 'number' },
      'storage.row': { $type: 'number' },
      'storage.tier': { $type: 'number' },
    },
    name: 'unique_active_storage_position',
  },
);

// Efficient scheduled Gate-in payment cancellation scans.
schema.index({status:1,workflowStage:1,scheduledGateDateIn:1,scheduledGateTimeIn:1,_id:1},
  {name:'idx_gatein_unpaid_deadline'});

schema.index({'gateIn.passReference':1},{name:'unique_gate_in_pass_reference',unique:true,partialFilterExpression:{'gateIn.passReference':{$type:'string'}}});
schema.index({'gateOut.passReference':1},{name:'unique_gate_out_pass_reference',unique:true,partialFilterExpression:{'gateOut.passReference':{$type:'string'}}});

// Table and queue indexes: equality restrictions before stable sort + _id.
// Global admin chronology when the query has no company equality filter.
schema.index({ createdAt:-1, _id:-1 }, {name:'idx_booking_created'});
schema.index({ company:1, createdAt:-1, _id:-1 }, {name:'idx_booking_company_created'});
schema.index({ company:1, status:1, createdAt:-1, _id:-1 }, {name:'idx_booking_company_status_created'});
schema.index({ company:1, workflowStage:1, createdAt:-1, _id:-1 }, {name:'idx_booking_company_stage_created'});
schema.index({ company:1, containerNumber:1, createdAt:-1, _id:-1 }, {name:'idx_booking_company_number_created'});
schema.index({ workflowStage:1, updatedAt:-1, _id:-1 }, {name:'idx_ops_stage_updated'});
schema.index({ status:1, updatedAt:-1, _id:-1 }, {name:'idx_ops_status_updated'});
schema.index({ deletedAt:1, company:1, createdAt:-1, _id:-1 }, {name:'idx_tracking_company_created'});
schema.index({ deletedAt:1, createdAt:-1, _id:-1 }, {name:'idx_tracking_created'});
schema.index({ company:1, 'storage.status':1, createdAt:-1, _id:-1 }, {name:'idx_booking_company_storage'});
// Reports use physical movement dates, which differ from booking creation.
schema.index({deletedAt:1,'gateOut.releasedAt':1,'gateIn.actualGateInAt':-1,_id:-1},{name:'idx_inventory_live_gatein'});
schema.index({company:1,'gateIn.actualGateInAt':-1,_id:-1},{name:'idx_report_company_gatein'});
schema.index({company:1,'gateOut.releasedAt':-1,_id:-1},{name:'idx_report_company_gateout'});
schema.index({'gateIn.actualGateInAt':-1,_id:-1},{name:'idx_report_gatein'});
schema.index({'gateOut.releasedAt':-1,_id:-1},{name:'idx_report_gateout'});

export default mongoose.model('PreAdvice', schema);
