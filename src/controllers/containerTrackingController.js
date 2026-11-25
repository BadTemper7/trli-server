import {newGatePassReference,passReferenceFor} from '../utils/gatePassReference.js';
import mongoose from 'mongoose';
import PreAdvice from '../models/PreAdvice.js';
import HistoricalContainer from '../models/HistoricalContainer.js';
import Invoice from '../models/Invoice.js';
import PaymentSubmission from '../models/PaymentSubmission.js';
import StorageMovement from '../models/StorageMovement.js';
import StorageBlock from '../models/StorageBlock.js';
import { emitBlockOccupancy } from './storageController.js';
import { assignStorageClaim, clearStorageClaim, slotIsSame } from '../services/storageAssignmentService.js';
import { emitToAdminModule } from '../socket/index.js';
import ClientCompany from '../models/ClientCompany.js';
import {AppError,asyncHandler} from '../utils/http.js';
import {validateHistoryChronology,HISTORIC_STATUSES} from '../utils/containerTracking.js';
import {canPrintHistorical,canPrintGateIn,canPrintGateOut} from '../utils/passAccess.js';
import {renderGatePassPdf} from '../services/printableDocuments.js';
import {calculateInvoice} from '../services/invoicingService.js';
import { buildContainerFilters } from '../services/tableFilters.js';
import { getContainerSummary } from '../services/tableSummaries.js';
import { pageOptions } from '../utils/tableQuery.js';
import { parseContainerCursor, serializeContainerCursor, sourceAfterCursor, compareContainers } from '../utils/containerCursor.js';
import { clearSummaryCache } from '../utils/summaryCache.js';
import {auditAdminAction} from '../services/adminAuditService.js';
import {hasPermission} from '../middleware/requirePermission.js';
import {MODULES,ACTIONS} from '../constants/permissions.js';
const truthy=v=>v===true||v==='true';
const isValid=id=>mongoose.isValidObjectId(id);
const searchRx=v=>new RegExp(String(v).trim().replace(/[.*+?^${}()|[\]\\]/g,'\\$&').slice(0,90),'i');
const allowed=['company','containerNumber','containerSize','containerType','loadStatus','transactionClassification','shippingLine','truckPlateNumber','driverName','driverLicenceNumber','hauler','sealNumber','remarks','bookingReference','invoiceReferences','paymentReferences','status','gateIn','storage','gateOut','approvals','originTransactionDate'];
function cleanInput(body={}){
  const x={};for(const key of allowed)if(Object.prototype.hasOwnProperty.call(body,key))x[key]=body[key];
  for(const field of ['containerNumber','bookingReference','shippingLine','truckPlateNumber','driverName','driverLicenceNumber','hauler','remarks'])if(x[field]!==undefined)x[field]=String(x[field]||'').trim().slice(0,200);
  if(x.containerNumber)x.containerNumber=x.containerNumber.toUpperCase();
  if(x.status)x.status=String(x.status).toUpperCase();
  if(x.status&&!HISTORIC_STATUSES.includes(x.status))throw new AppError('Unsupported container status.',400);
  if(x.invoiceReferences&&!Array.isArray(x.invoiceReferences))throw new AppError('Invoice references must be a list.',400);
  if(x.paymentReferences&&!Array.isArray(x.paymentReferences))throw new AppError('Payment references must be a list.',400);
  for(const field of ['gateIn','gateOut','storage','approvals']) {
    if(x[field]!==undefined && (!x[field]||typeof x[field]!=='object'||Array.isArray(x[field])))throw new AppError(`${field} must be a structured object.`,400);
  }
  return x;
}
function dto(doc,source){
  return {...doc,id:String(doc._id),source,companyName:doc.company?.companyName||'',gateInAt:doc.gateIn?.actualGateInAt||null,storageAt:doc.storage?.storedAt||null,gateOutAt:doc.gateOut?.releasedAt||null,status:source==='HISTORICAL'?doc.status:(doc.gateOut?.releasedAt?'RELEASED':doc.storage?.status==='STORED'?'STORED':doc.gateOut?.approvedAt?'GATE_OUT_APPROVED':doc.gateIn?.actualGateInAt?'GATED_IN':doc.workflowStage||doc.status)};
}
async function load(source,id,company=null,allowArchived=false){
  if(!isValid(id))throw new AppError('Invalid container identifier.',400);
  const model=source==='historical'?HistoricalContainer:source==='live'?PreAdvice:null;
  if(!model)throw new AppError('Unknown container source.',400);
  const filter={_id:id};if(!allowArchived)filter.deletedAt=null;if(company)filter.company=company;
  const row=await model.findOne(filter).populate('company','companyName').populate('storage.block','name').lean();
  if(!row)throw new AppError('Container not found or unavailable.',404);
  return row;
}
async function ensureNoActiveDuplicate(number,exclude=null){
  const active={containerNumber:number, 'gateOut.releasedAt':null,'gateIn.actualGateInAt':{$ne:null}};
  const [live,legacy]=await Promise.all([
    PreAdvice.exists({...active,...(exclude?.source==='live'?{_id:{$ne:exclude.id}}:{})}),
    HistoricalContainer.exists({containerNumber:number,deletedAt:null,status:{$in:['GATED_IN','STORED','GATE_OUT_APPROVED']},...(exclude?.source==='historical'?{_id:{$ne:exclude.id}}:{})}),
  ]);
  if(live||legacy)throw new AppError('An active container with this number already exists. Record historical movement separately only after its previous release.',409);
}
// A cursor merges LIVE and HISTORICAL sources without fetching page*limit
// records into Express memory. The offset branch remains for old consumers.
const LIVE_FIELDS = 'bookingReference company containerNumber containerSize containerType loadStatus transactionClassification shippingLine status workflowStage gateIn storage gateOut createdAt deletedAt';
const HISTORICAL_FIELDS = 'bookingReference company containerNumber containerSize containerType loadStatus transactionClassification shippingLine status gateIn storage gateOut createdAt originTransactionDate deletedAt';
export const listContainers = asyncHandler(async(req,res)=>{
  const filters = buildContainerFilters(req.query,{company:req.companyId||null,isAdmin:!req.companyId});
  const paging = pageOptions(req.query,{defaultLimit:25,maxLimit:100,sorts:['createdAt']});
  // This two-collection merge is intentionally newest-first. Never silently
  // accept an ascending order that the cursor comparator cannot honor.
  if (paging.order !== 'desc') throw new AppError('Container tracking supports descending creation order only.',400);
  if (paging.paginationMode === 'cursor') {
    const cursor = parseContainerCursor(req.query, filters);
    const [live, historical] = await Promise.all([
      PreAdvice.find(sourceAfterCursor(filters.live,cursor,'LIVE')).select(LIVE_FIELDS)
        .populate('company','companyName').populate('storage.block','name').sort({createdAt:-1,_id:-1}).limit(paging.limit+1).lean(),
      HistoricalContainer.find(sourceAfterCursor(filters.historical,cursor,'HISTORICAL')).select(HISTORICAL_FIELDS)
        .populate('company','companyName').populate('storage.block','name').sort({createdAt:-1,_id:-1}).limit(paging.limit+1).lean(),
    ]);
    const merged=[...live.map(x=>dto(x,'LIVE')),...historical.map(x=>dto(x,'HISTORICAL'))].sort(compareContainers);
    const hasMore=merged.length>paging.limit;
    const items=merged.slice(0,paging.limit);
    const nextCursor=hasMore?serializeContainerCursor(items.at(-1),filters):null;
    return res.json({success:true,data:{items,limit:paging.limit,nextCursor,hasMore,
      pagination:{limit:paging.limit,nextCursor,hasMore}}});
  }
  // Legacy offset pagination retained so deployed portals and integrations do
  // not break; cursor mode is recommended for deep pages / >100k containers.
  const [live,historical,liveTotal,historicalTotal]=await Promise.all([
    PreAdvice.find(filters.live).select(LIVE_FIELDS).populate('company','companyName').populate('storage.block','name')
      .sort({createdAt:-1,_id:-1}).limit(paging.page*paging.limit).lean(),
    HistoricalContainer.find(filters.historical).select(HISTORICAL_FIELDS).populate('company','companyName').populate('storage.block','name')
      .sort({createdAt:-1,_id:-1}).limit(paging.page*paging.limit).lean(),
    PreAdvice.countDocuments(filters.live),HistoricalContainer.countDocuments(filters.historical),
  ]);
  const rows=[...live.map(x=>dto(x,'LIVE')),...historical.map(x=>dto(x,'HISTORICAL'))].sort(compareContainers);
  const total=liveTotal+historicalTotal;
  res.json({success:true,data:{items:rows.slice((paging.page-1)*paging.limit,paging.page*paging.limit),
    total,page:paging.page,limit:paging.limit,pages:Math.ceil(total/paging.limit)}});
});
export const containersSummary = asyncHandler(async(req,res)=>{
  const {scope,summary}=await getContainerSummary(req.query,req.companyId||null,!req.companyId);
  res.json({success:true,data:{...summary,scope,summary}});
});
export const adminContainers=listContainers;
export const clientContainers=(req,res,next)=>{req.companyId=req.user.company._id;return listContainers(req,res,next);};
export const details=asyncHandler(async(req,res)=>{
  const source=req.params.source,doc=await load(source,req.params.id,req.companyId,req.allowArchived);
  const isLive=source==='live';
  const [invoices,movements]=isLive?await Promise.all([
    Invoice.find({booking:doc._id}).lean(),StorageMovement.find({container:doc._id}).sort({performedAt:1}).lean(),
  ]):[[],[]];
  const payments=invoices.length?await PaymentSubmission.find({invoice:{$in:invoices.map(i=>i._id)}}).select('invoice status reference amount method verifiedAt receiptNumber rejectionReason').lean():[];
  res.json({success:true,data:{container:dto(doc,isLive?'LIVE':'HISTORICAL'),invoices,payments,movements,history:doc.history||[],passAvailability:{gateIn:!doc.deletedAt&&(isLive?canPrintGateIn(doc):canPrintHistorical(doc,'GATE_IN')),gateOut:!doc.deletedAt&&(isLive?canPrintGateOut(doc):canPrintHistorical(doc,'GATE_OUT'))}}});
});
export const adminDetail=(req,res,next)=>{req.allowArchived=true;return details(req,res,next);};
export const clientDetail=(req,res,next)=>{req.companyId=req.user.company._id;return details(req,res,next);};
export const companies=asyncHandler(async(req,res)=>{
  const items=await ClientCompany.find({}).select('companyName').sort({companyName:1}).lean();res.json({success:true,data:{items}});
});
const REQUIRED_IMPORTED = {
  containerSize:['20FT','40FT'],
  containerType:['DRY CONTAINER','REEFER','TANK CONTAINER','OPEN TOP','FLAT RACK'],
  loadStatus:['EMPTY','LOADED'],
  transactionClassification:['LOCAL','INTERNATIONAL'],
  status:['BOOKED','GATED_IN','STORED','GATE_OUT_APPROVED','RELEASED','CANCELLED'],
};
function validateHistoricalFields(data, isNew=false) {
  for (const [field,choices] of Object.entries(REQUIRED_IMPORTED)) {
    if ((isNew || data[field] !== undefined) && !choices.includes(data[field])) {
      throw new AppError(`${field} must be selected from the configured values. Unknown is not allowed.`,400);
    }
  }
  if (isNew && ['GATED_IN','STORED','GATE_OUT_APPROVED','RELEASED'].includes(data.status) && !data.gateIn?.actualGateInAt) {
    throw new AppError('Gated-in and released historical containers require their actual Gate-in date.',400);
  }
  if (data.status === 'STORED' && !data.storage?.block) {
    throw new AppError('Choose a storage block and available slot for a container currently in storage.',400);
  }
}
function requestedHistoricalPosition(doc, updates) {
  const next = { ...(doc.storage?.toObject?.() || doc.storage || {}), ...(updates.storage || {}) };
  if (updates.status && !['GATED_IN','STORED','GATE_OUT_APPROVED'].includes(updates.status)) return null;
  const active = ['GATED_IN','STORED','GATE_OUT_APPROVED'].includes(updates.status || doc.status) && !doc.gateOut?.releasedAt && !updates.gateOut?.releasedAt;
  if (!active || !next.block) return null;
  return next;
}
function historicalSlotInput(data) {
  const value=data.storage || {};
  if (value.block && (!['GATED_IN','STORED','GATE_OUT_APPROVED'].includes(data.status) || !data.gateIn?.actualGateInAt)) {
    throw new AppError('Storage assignment requires an active gated-in container with an actual Gate-in date.',400);
  }
  if (value.block && data.status === 'GATED_IN') data.status='STORED';
  if (value.block) value.status='STORED';
  return value;
}
export const addHistorical=asyncHandler(async(req,res)=>{
  const data=cleanInput(req.body);
  if(!data.containerNumber||!isValid(data.company))throw new AppError('Container number and existing client company are required.',400);
  if (!await ClientCompany.exists({_id:data.company})) throw new AppError('Select an existing client company.',400);
  historicalSlotInput(data);
  validateHistoricalFields(data,true);
  if(['GATED_IN','STORED','GATE_OUT_APPROVED'].includes(data.status))await ensureNoActiveDuplicate(data.containerNumber);
  const doc=new HistoricalContainer({...data,createdBy:req.admin._id,updatedBy:req.admin._id});
  validateHistoryChronology(doc.toObject());
  // Only issue references after the historical approval evidence is present.
  if(doc.approvals?.gateIn && doc.gateIn?.actualGateInAt){doc.gateIn.passReference=newGatePassReference('GATE_IN',new Date(doc.gateIn.actualGateInAt));doc.gateIn.passUsedAt=doc.gateIn.actualGateInAt;}
  if(doc.approvals?.gateOut && doc.gateOut?.approvedAt){doc.gateOut.passReference=newGatePassReference('GATE_OUT',new Date(doc.gateOut.approvedAt));if(doc.gateOut.releasedAt)doc.gateOut.passUsedAt=doc.gateOut.releasedAt;}
  const session=await mongoose.startSession();
  try { await session.withTransaction(async()=>{
    if (doc.storage?.block) {
      const position=await assignStorageClaim({blockId:doc.storage.block,position:doc.storage,containerSize:doc.containerSize,
        source:'HISTORICAL',containerId:doc._id,session});
      doc.storage={...doc.storage.toObject(),...position,status:'STORED',storedAt:doc.storage.storedAt||doc.gateIn.actualGateInAt};
    }
    doc.inventory.status=doc.status==='RELEASED'?'RELEASED':doc.storage?.block?'IN_STORAGE':'IN_YARD';
    doc.inventory.receivedAt=doc.gateIn?.actualGateInAt||null;
    doc.history.push({action:'HISTORICAL_IMPORT',performedBy:req.admin._id,after:doc.toObject(),note:'Registered existing container with verified storage assignment'});
    await doc.save({session});
    await auditAdminAction({performedBy:req.admin._id,action:'HISTORICAL_CONTAINER_IMPORTED',changes:{id:String(doc._id),containerNumber:doc.containerNumber,company:String(doc.company),status:doc.status,containerSize:doc.containerSize,containerType:doc.containerType,loadStatus:doc.loadStatus,gateInAt:doc.gateIn?.actualGateInAt,storage:doc.storage},session});
  });} finally {await session.endSession();}
  clearSummaryCache();
  emitToAdminModule(MODULES.INVENTORY,'inventory:updated',{id:String(doc._id),source:'HISTORICAL'});
  if(doc.storage?.block){
    emitToAdminModule(MODULES.STORAGE_MONITORING,'storage:container-assigned',{
      id:String(doc._id),source:'HISTORICAL',containerNumber:doc.containerNumber,containerSize:doc.containerSize,size:doc.containerSize,containerType:doc.containerType,type:doc.containerType,
      company:doc.company,storage:{block:String(doc.storage.block),bay:doc.storage.bay,row:doc.storage.row,tier:doc.storage.tier,storedAt:doc.storage.storedAt},
    });
    await emitBlockOccupancy(doc.storage.block);
  }
  res.status(201).json({success:true,data:{item:dto(doc.toObject(),'HISTORICAL')}});
});
export const editContainer=asyncHandler(async(req,res)=>{
  const source=req.params.source,updates=cleanInput(req.body);
  const doc=await load(source,req.params.id);
  if(source==='live'){
    if(updates.status||updates.approvals||updates.company)throw new AppError('Active booking ownership, approval, and workflow status cannot be edited here.',409);
    const supported=['containerNumber','containerSize','containerType','loadStatus','transactionClassification','shippingLine','truckPlateNumber','driverName','driverLicenceNumber','hauler','remarks','gateIn','storage','gateOut'];
    for(const key of Object.keys(updates))if(!supported.includes(key))throw new AppError(`Direct changes to ${key} are not supported for live bookings.`,409);
    const invoice=await Invoice.findOne({booking:doc._id,type:'GATE_OUT'}).lean();
    const paidGateIn=await Invoice.exists({booking:doc._id,type:'GATE_IN',status:'PAID'});
    if(paidGateIn && ['containerSize','containerType','loadStatus','transactionClassification'].some(k=>updates[k]!==undefined && updates[k]!==doc[k])) throw new AppError('An approved Gate-in invoice is immutable. Request an audited billing adjustment before changing the charge classification.',409);
    if(invoice&&['PAID','PAYMENT_SUBMITTED'].includes(invoice.status)&&(['gateIn','storage','gateOut'].some(k=>k in updates)))throw new AppError('The Gate-out invoice is already submitted or paid. Request a traceable billing adjustment before correcting charge-affecting timestamps.',409);
    const before=structuredClone(doc);
    const next=structuredClone(doc);
    Object.assign(next,Object.fromEntries(Object.entries(updates).filter(([key])=>!['gateIn','gateOut','storage'].includes(key))));
    for(const key of ['gateIn','storage','gateOut'])if(updates[key]){
      const safeFields={gateIn:['actualGateInAt','remarks'],storage:['storedAt','remarks'],gateOut:['approvedAt','releasedAt','remarks']};
      const fields=Object.keys(updates[key]);if(fields.some(f=>!safeFields[key].includes(f)))throw new AppError(`Unsupported ${key} correction field.`,400);
      next[key]={...(next[key]||{}),...updates[key]};
    }
    validateHistoryChronology(next);
    if(next.gateOut?.releasedAt && !next.gateOut?.approvedAt) throw new AppError('A released live container must retain its Gate-out approval timestamp.',400);
    if(doc.gateIn?.actualGateInAt && !next.gateIn?.actualGateInAt)throw new AppError('Cannot clear a recorded physical Gate-in. Correct the date instead.',409);
    if(doc.gateOut?.approvedAt && !next.gateOut?.approvedAt)throw new AppError('Cannot clear an existing Gate-out approval timestamp.',409);
    if(doc.gateOut?.releasedAt && !next.gateOut?.releasedAt)throw new AppError('Cannot clear a recorded physical release.',409);
    if(updates.containerNumber && updates.containerNumber!==doc.containerNumber && doc.gateIn?.actualGateInAt && !doc.gateOut?.releasedAt) await ensureNoActiveDuplicate(updates.containerNumber,{source:'live',id:doc._id});
    const corrections=Object.fromEntries([
      ...Object.entries(updates).filter(([key])=>!['gateIn','gateOut','storage'].includes(key)),
      ...['gateIn','storage','gateOut'].flatMap(key=>Object.entries(updates[key]||{}).map(([field,value])=>[`${key}.${field}`,value])),
    ]);
    const repriceGateOut=invoice?.status==='UNPAID'&&['gateIn','storage','gateOut','containerSize','containerType','loadStatus','transactionClassification'].some(k=>Object.prototype.hasOwnProperty.call(updates,k));
    // Repricing an existing unpaid invoice preserves the invoice's tax basis.
    // New invoices use VAT-exclusive rates; old issued invoices stay unchanged.
    const adjustedInvoice=repriceGateOut?await calculateInvoice(next,'GATE_OUT',{
      optionalRateIds:invoice.optionalRateIds||[], existingInvoiceVatInclusive:invoice.vatInclusive===true,
    }):null;
    const session=await mongoose.startSession();
    try{await session.withTransaction(async()=>{
      if(adjustedInvoice)await Invoice.updateOne({_id:invoice._id,status:'UNPAID'},{$set:{lines:adjustedInvoice.lines,optionalRateIds:adjustedInvoice.optionalRateIds,subtotal:adjustedInvoice.subtotal,
        vat:adjustedInvoice.vat,total:adjustedInvoice.total,balance:adjustedInvoice.total,vatRate:adjustedInvoice.vatRate,
        vatInclusive:adjustedInvoice.vatInclusive,vatableSales:adjustedInvoice.vatableSales,
        nonVatableSales:adjustedInvoice.nonVatableSales}},{session});
      await PreAdvice.updateOne({_id:doc._id},{$set:corrections,$push:{statusHistory:{status:'RECORD_CORRECTION',changedAt:new Date(),note:String(req.body.changeReason||'').slice(0,300)}}},{session});
      await auditAdminAction({performedBy:req.admin._id,action:'LIVE_CONTAINER_CORRECTED',changes:{containerId:String(doc._id),module:'CONTAINER_TRACKING',containerNumber:next.containerNumber,reason:String(req.body.changeReason||'').slice(0,300),before:{containerNumber:before.containerNumber,containerSize:before.containerSize,containerType:before.containerType,loadStatus:before.loadStatus,gateIn:before.gateIn,storage:before.storage,gateOut:before.gateOut},after:{containerNumber:next.containerNumber,containerSize:next.containerSize,containerType:next.containerType,loadStatus:next.loadStatus,gateIn:next.gateIn,storage:next.storage,gateOut:next.gateOut}},session});
    });}finally{await session.endSession();}
  } else {
    if(updates.containerNumber && updates.containerNumber!==doc.containerNumber && ['GATED_IN','STORED','GATE_OUT_APPROVED'].includes(updates.status||doc.status))await ensureNoActiveDuplicate(updates.containerNumber,{source:'historical',id:doc._id});
    const session=await mongoose.startSession();
    try{await session.withTransaction(async()=>{
      const historical=await HistoricalContainer.findOne({_id:doc._id,deletedAt:null}).session(session);
      if(!historical)throw new AppError('Historical container was updated or archived. Refresh before editing.',409);
      const before=historical.toObject();delete before.history;
      for(const [key,value]of Object.entries(updates)){
        if(['gateIn','storage','gateOut','approvals'].includes(key))historical[key]={...historical[key]?.toObject?.(),...value};
        else historical[key]=value;
      }
      if (historical.storage?.block && historical.status==='GATED_IN') historical.status='STORED';
      validateHistoricalFields(historical.toObject());
      if (['GATED_IN','STORED','GATE_OUT_APPROVED','RELEASED'].includes(historical.status) && !historical.gateIn?.actualGateInAt) throw new AppError('Historical movement requires an actual Gate-in date.',400);
      if (historical.storage?.block && !historical.gateIn?.actualGateInAt) throw new AppError('A storage assignment requires an actual Gate-in date.',400);
      const beforeSlot=before.storage?.block && ['GATED_IN','STORED','GATE_OUT_APPROVED'].includes(before.status)
        && !before.gateOut?.releasedAt ? before.storage : null;
      const afterSlot=requestedHistoricalPosition(historical,{});
      if (afterSlot && (!beforeSlot || !slotIsSame(beforeSlot,afterSlot))) {
        await assignStorageClaim({blockId:afterSlot.block,position:afterSlot,containerSize:historical.containerSize,
          source:'HISTORICAL',containerId:historical._id,session});
        historical.storage.status='STORED';
      } else if (!afterSlot && beforeSlot) {
        await clearStorageClaim({source:'HISTORICAL',containerId:historical._id,session});
        historical.storage.block=null;historical.storage.bay=null;historical.storage.row=null;historical.storage.tier=null;
        historical.storage.status='RELEASED';
      }
      validateHistoryChronology(historical.toObject());
      historical.inventory.status=historical.status==='RELEASED'?'RELEASED':historical.storage?.block?'IN_STORAGE':'IN_YARD';
      historical.inventory.receivedAt=historical.gateIn?.actualGateInAt||null;
      historical.updatedBy=req.admin._id;
      historical.history.push({action:'HISTORICAL_CORRECTION',performedBy:req.admin._id,before,after:updates,note:String(req.body.changeReason||'').slice(0,300)});
      await historical.save({session});
      await auditAdminAction({performedBy:req.admin._id,action:'HISTORICAL_CONTAINER_CORRECTED',changes:{id:String(doc._id),module:'CONTAINER_TRACKING',containerNumber:historical.containerNumber,reason:String(req.body.changeReason||'').slice(0,300),before:{containerNumber:before.containerNumber,status:before.status,containerSize:before.containerSize,containerType:before.containerType,loadStatus:before.loadStatus,storage:before.storage,gateIn:before.gateIn,gateOut:before.gateOut},after:{containerNumber:historical.containerNumber,status:historical.status,containerSize:historical.containerSize,containerType:historical.containerType,loadStatus:historical.loadStatus,storage:historical.storage,gateIn:historical.gateIn,gateOut:historical.gateOut}},session});
    });} finally {await session.endSession();}
  }
  clearSummaryCache();
  emitToAdminModule(MODULES.INVENTORY,'inventory:updated',{id:req.params.id,source:req.params.source});
  if(source==='historical'){
    const changed=await HistoricalContainer.findById(req.params.id).lean();
    if(doc.storage?.block)await emitBlockOccupancy(doc.storage.block);
    if(changed?.storage?.block)await emitBlockOccupancy(changed.storage.block);
    emitToAdminModule(MODULES.STORAGE_MONITORING,'storage:container-relocated',{
      id:String(changed._id),source:'HISTORICAL',containerNumber:changed.containerNumber,
      size:changed.containerSize,type:changed.containerType,containerSize:changed.containerSize,containerType:changed.containerType,
      storage:{block:changed.storage?.block?String(changed.storage.block):null,bay:changed.storage?.bay,row:changed.storage?.row,tier:changed.storage?.tier,storedAt:changed.storage?.storedAt},
    });
  }
  res.json({success:true,message:'Container changes saved and audited.'});
});
export const deleteContainer=asyncHandler(async(req,res)=>{
  const {source,id}=req.params;const doc=await load(source,id);
  if(source==='live'){
    const invoiced=await Invoice.exists({booking:doc._id});
    if(invoiced||doc.gateIn?.actualGateInAt||!['CANCELLED','REJECTED'].includes(doc.status))throw new AppError('Container is linked to active operations or financial records. It cannot be deleted.',409);
  } else if(['GATED_IN','STORED','GATE_OUT_APPROVED'].includes(doc.status) && !doc.gateOut?.releasedAt) {
    // Archiving a physical occupant would hide it from occupancy queries while
    // leaving its unique slot claim reserved, and could cause a double booking.
    // Require a documented physical release before the record can be archived.
    throw new AppError('An active historical container must be physically released before it can be archived.',409);
  }
  const session=await mongoose.startSession();
  try{
    await session.withTransaction(async()=>{
      const timestamp=new Date();
      if(source==='live'){
        const result=await PreAdvice.updateOne({_id:id,deletedAt:null},{$set:{deletedAt:timestamp,deletedBy:req.admin._id}},{session});
        if(result.modifiedCount!==1)throw new AppError('Container has already been archived.',409);
      }else{
        const result=await HistoricalContainer.updateOne({_id:id,deletedAt:null},{$set:{deletedAt:timestamp,deletedBy:req.admin._id},$push:{history:{action:'SOFT_DELETED',performedBy:req.admin._id,before:{status:doc.status},note:'Retained for audit and recovery'}}},{session});
        if(result.modifiedCount!==1)throw new AppError('Container has already been archived.',409);
      }
      await auditAdminAction({performedBy:req.admin._id,action:'CONTAINER_SOFT_DELETED',changes:{module:'CONTAINER_TRACKING',source,id,containerNumber:doc.containerNumber,reason:String(req.body?.reason||'').trim().slice(0,500),before:{status:doc.status,containerNumber:doc.containerNumber,containerSize:doc.containerSize,containerType:doc.containerType,loadStatus:doc.loadStatus}},session});
    });
  } finally {await session.endSession();}
  clearSummaryCache();
  res.json({success:true,message:'Container archived. Financial and audit history are retained.'});
});
export const printPass=asyncHandler(async(req,res)=>{
  const source=req.params.source,type=String(req.params.type||'').toUpperCase();
  if(!['GATE_IN','GATE_OUT'].includes(type))throw new AppError('Unknown pass type.',400);
  const doc=await load(source,req.params.id,req.companyId);
  const authorized=source==='live'?(type==='GATE_IN'?canPrintGateIn(doc):canPrintGateOut(doc)):canPrintHistorical(doc,type);
  if(!authorized)throw new AppError('This pass is unavailable until the applicable approval is recorded.',403);
  if(!passReferenceFor(doc,type))throw new AppError('This older pass needs a reference. Ask an administrator to run the gate-pass reference migration.',409);
  const booking=source==='live'?doc:{...doc,gateIn:{...doc.gateIn,inspection:doc.gateIn?.inspection||{status:'ACCEPTED'}},gateOut:{...doc.gateOut,approvalStatus:doc.approvals?.gateOut?'APPROVED':'NONE'}};
  const data=renderGatePassPdf({booking,type,previewOnly:Boolean(req.companyId)});
  res.type('application/pdf').set('Cache-Control','private,no-store').set('Content-Disposition',`${req.companyId?'inline':req.query.download==='1'?'attachment':'inline'}; filename="${String(doc.containerNumber).replace(/[^A-Z0-9-]/ig,'')}-${type.toLowerCase()}-pass.pdf"`).send(data);
});
export const clientPass=(req,res,next)=>{req.companyId=req.user.company._id;return printPass(req,res,next);};
