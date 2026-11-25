import mongoose from 'mongoose';
const auditEntry=new mongoose.Schema({action:String,performedAt:{type:Date,default:Date.now},performedBy:{type:mongoose.Schema.Types.ObjectId,ref:'AdminUser'},before:mongoose.Schema.Types.Mixed,after:mongoose.Schema.Types.Mixed,note:String},{_id:false});
const schema=new mongoose.Schema({
  source:{type:String,enum:['HISTORICAL'],default:'HISTORICAL',immutable:true},
  company:{type:mongoose.Schema.Types.ObjectId,ref:'ClientCompany',required:true,index:true},
  containerNumber:{type:String,required:true,uppercase:true,trim:true,index:true},
  containerSize:{type:String,enum:['20FT','40FT','UNKNOWN'],default:'UNKNOWN'},
  containerType:{type:String,enum:['DRY CONTAINER','REEFER','TANK CONTAINER','OPEN TOP','FLAT RACK','UNKNOWN'],default:'UNKNOWN'},
  loadStatus:{type:String,enum:['EMPTY','LOADED','UNKNOWN'],default:'UNKNOWN'},
  transactionClassification:{type:String,enum:['LOCAL','INTERNATIONAL','UNKNOWN'],default:'UNKNOWN'},
  shippingLine:{type:String,default:''},truckPlateNumber:String,driverName:String,driverLicenceNumber:String,hauler:String,
  sealNumber:String,remarks:String,
  bookingReference:{type:String,default:''},invoiceReferences:[String],paymentReferences:[String],
  status:{type:String,enum:['UNKNOWN','BOOKED','GATED_IN','STORED','GATE_OUT_APPROVED','RELEASED','CANCELLED'],default:'UNKNOWN',index:true},
  gateIn:{actualGateInAt:Date,passReference:{type:String,default:null},passUsedAt:Date,remarks:String,inspection:{status:{type:String,enum:['PENDING','ACCEPTED','REJECTED'],default:'PENDING'},sealNumber:String,sealIntact:Boolean,containerCondition:[String],remarks:String}},
  inventory:{status:{type:String,enum:['IN_YARD','IN_STORAGE','RELEASE_PENDING','RELEASED'],default:'IN_YARD'},receivedAt:Date,condition:[String],sealNumber:String,notes:String},
  storage:{storedAt:Date,location:String,remarks:String,block:{type:mongoose.Schema.Types.ObjectId,ref:'StorageBlock',default:null},bay:Number,row:Number,tier:Number,status:{type:String,enum:['WAITING_STORAGE','STORED','RELEASED'],default:null}},
  gateOut:{approvedAt:Date,passReference:{type:String,default:null},passUsedAt:Date,scheduledDate:String,scheduledTime:String,releasedAt:Date,remarks:String,approvalStatus:{type:String,default:'NONE'}},
  approvals:{gateIn:{type:Boolean,default:false},gateOut:{type:Boolean,default:false}},
  originTransactionDate:Date,
  deletedAt:{type:Date,default:null},deletedBy:{type:mongoose.Schema.Types.ObjectId,ref:'AdminUser',default:null},
  history:[auditEntry],createdBy:{type:mongoose.Schema.Types.ObjectId,ref:'AdminUser'},updatedBy:{type:mongoose.Schema.Types.ObjectId,ref:'AdminUser'},
},{timestamps:true});
schema.index({'gateIn.passReference':1},{name:'unique_historical_gate_in_pass',unique:true,partialFilterExpression:{'gateIn.passReference':{$type:'string'}}});
schema.index({'gateOut.passReference':1},{name:'unique_historical_gate_out_pass',unique:true,partialFilterExpression:{'gateOut.passReference':{$type:'string'}}});
schema.index({'storage.block':1,status:1,deletedAt:1},{name:'idx_historical_active_storage'});
schema.index({containerNumber:1},{unique:true,partialFilterExpression:{deletedAt:null,status:{$in:['GATED_IN','STORED','GATE_OUT_APPROVED']}},name:'unique_active_imported_container'});
schema.index({deletedAt:1,company:1,createdAt:-1,_id:-1},{name:'idx_historical_company_created'});
schema.index({deletedAt:1,status:1,createdAt:-1,_id:-1},{name:'idx_historical_status_created'});
schema.index({deletedAt:1,createdAt:-1,_id:-1},{name:'idx_historical_created'});
schema.index({deletedAt:1,'gateOut.releasedAt':1,'gateIn.actualGateInAt':-1,_id:-1},{name:'idx_inventory_history_gatein'});
schema.index({deletedAt:1,company:1,'gateIn.actualGateInAt':-1,_id:-1},{name:'idx_report_historical_company_gatein'});
schema.index({deletedAt:1,company:1,'gateOut.releasedAt':-1,_id:-1},{name:'idx_report_historical_company_gateout'});
schema.index({deletedAt:1,'gateOut.releasedAt':-1,_id:-1},{name:'idx_report_historical_gateout'});

export default mongoose.model('HistoricalContainer',schema);
