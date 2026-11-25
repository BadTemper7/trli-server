import {randomBytes} from 'node:crypto';
import {AppError} from './http.js';

export function newGatePassReference(type,at=new Date()){
  if(!['GATE_IN','GATE_OUT'].includes(type))throw new Error('Invalid pass type');
  const day=at.toISOString().slice(0,10).replaceAll('-','');
  return `TRL-${type==='GATE_IN'?'GI':'GO'}-${day}-${randomBytes(10).toString('hex').toUpperCase()}`;
}
export function isPassReference(value,type){
  const prefix=type==='GATE_IN'?'GI':type==='GATE_OUT'?'GO':null;
  return Boolean(prefix && new RegExp(`^TRL-${prefix}-\\d{8}-[0-9A-F]{20}$`).test(String(value||'')));
}
export function passReferenceFor(record,type){return String((type==='GATE_IN'?record?.gateIn:record?.gateOut)?.passReference||'');}
export function passUsageStatus(record,type){
  const leg=type==='GATE_IN'?record?.gateIn:record?.gateOut;
  if(!leg?.passReference)return 'MISSING_REFERENCE';
  if(record?.deletedAt)return 'REVOKED';
  if(type==='GATE_IN'){
    // Gate-in pass is an audit receipt after physical entry, not another entry permit.
    return leg.passUsedAt || leg.actualGateInAt ? 'USED' : 'NOT_AUTHORIZED';
  }
  if(leg.passUsedAt || leg.releasedAt || leg.approvalStatus==='RELEASED')return 'USED';
  if(leg.approvedAt && leg.approvalStatus==='APPROVED')return 'VALID';
  return 'NOT_AUTHORIZED';
}
export function requireValidGateOutPass(record,reference){
  const supplied=String(reference||'').trim().toUpperCase();
  if(!supplied||!isPassReference(supplied,'GATE_OUT'))throw new AppError('Enter the Gate-out Pass reference printed on the authorized pass.',400);
  if(passReferenceFor(record,'GATE_OUT')!==supplied)throw new AppError('Gate-out Pass reference does not match this container.',409);
  if(passUsageStatus(record,'GATE_OUT')!=='VALID')throw new AppError('This Gate-out Pass has already been used, revoked, or is not approved.',409);
  return supplied;
}
