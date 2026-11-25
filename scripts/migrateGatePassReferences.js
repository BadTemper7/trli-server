import 'dotenv/config';
import mongoose from 'mongoose';
import PreAdvice from '../src/models/PreAdvice.js';
import HistoricalContainer from '../src/models/HistoricalContainer.js';
import {connectDB} from '../src/config/db.js';
import {newGatePassReference} from '../src/utils/gatePassReference.js';

/**
 * Adds stable identifiers to previously approved operational passes.
 * Read-only unless --apply is specified. Back up MongoDB and pause approvals,
 * historical registration and physical release before running --apply.
 * No existing invoice, payment, amount or date is changed.
 */
const apply=process.argv.includes('--apply');
mongoose.set('autoIndex',false);
await connectDB();
const missing=key=>({$or:[{[key]:{$exists:false}},{[key]:null},{[key]:''}]});
const cases=[
  {model:PreAdvice,name:'live Gate-In',type:'GATE_IN',condition:{'gateIn.actualGateInAt':{$ne:null},'gateIn.inspection.status':'ACCEPTED'},date:'gateIn.actualGateInAt'},
  {model:PreAdvice,name:'live Gate-Out',type:'GATE_OUT',condition:{'gateOut.approvedAt':{$ne:null},'gateOut.approvalStatus':{$in:['APPROVED','RELEASED']}},date:'gateOut.approvedAt'},
  {model:HistoricalContainer,name:'historical Gate-In',type:'GATE_IN',condition:{'approvals.gateIn':true,'gateIn.actualGateInAt':{$ne:null}},date:'gateIn.actualGateInAt'},
  {model:HistoricalContainer,name:'historical Gate-Out',type:'GATE_OUT',condition:{'approvals.gateOut':true,'gateOut.approvedAt':{$ne:null}},date:'gateOut.approvedAt'},
];
try{
  for(const item of cases){
    const field=item.type==='GATE_IN'?'gateIn':'gateOut';
    const filter={deletedAt:null,...item.condition,...missing(`${field}.passReference`)};
    const count=await item.model.countDocuments(filter);
    console.log(`[PASS_REFERENCES] ${item.name}: ${count} older records need a reference`);
    if(!apply)continue;
    let updated=0;
    for await (const doc of item.model.find(filter).select('_id gateIn gateOut approvals').lean().cursor()){
      const timestamp=doc[field] && doc[field][item.date.split('.')[1]] || new Date();
      const reference=newGatePassReference(item.type,new Date(timestamp));
      const usedAt=item.type==='GATE_IN'?doc.gateIn?.actualGateInAt:doc.gateOut?.releasedAt;
      const update={$set:{[`${field}.passReference`]:reference}};
      if(usedAt)update.$set[`${field}.passUsedAt`]=usedAt;
      const result=await item.model.updateOne({_id:doc._id,...missing(`${field}.passReference`)},update);
      if(result.modifiedCount)updated++;
    }
    console.log(`[PASS_REFERENCES] ${item.name}: assigned ${updated} references`);
  }
  if(apply){
    for(const item of [
      {model:PreAdvice,field:'gateIn',name:'unique_gate_in_pass_reference'},
      {model:PreAdvice,field:'gateOut',name:'unique_gate_out_pass_reference'},
      {model:HistoricalContainer,field:'gateIn',name:'unique_historical_gate_in_pass'},
      {model:HistoricalContainer,field:'gateOut',name:'unique_historical_gate_out_pass'},
    ]){
      await item.model.collection.createIndex({[`${item.field}.passReference`]:1},{name:item.name,unique:true,partialFilterExpression:{[`${item.field}.passReference`]:{$type:'string'}}});
      console.log('[PASS_REFERENCES] verified unique index:',item.name);
    }
    console.log('[PASS_REFERENCES] Completed. Existing payments, invoices and movement timestamps were not changed.');
  }else console.log('[PASS_REFERENCES] DRY RUN. After backing up and pausing gate operations, run: npm run migrate:gate-pass-references -- --apply');
}finally{await mongoose.disconnect();}
