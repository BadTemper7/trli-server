import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';
import {newGatePassReference,isPassReference,passUsageStatus,requireValidGateOutPass} from '../src/utils/gatePassReference.js';
import {generateResetToken,hashResetToken,isResetToken,clientResetUrl,passwordIsStrong,PASSWORD_RESET_TTL_MS} from '../src/utils/clientPasswordReset.js';
import {renderGatePassPdf} from '../src/services/printableDocuments.js';
const base=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const read=path=>readFileSync(resolve(base,path),'utf8');

test('Gate-In and Gate-Out references are unique and have stage-specific formats',()=>{
 const inRef=newGatePassReference('GATE_IN',new Date('2026-11-25T03:00:00Z'));
 const outRef=newGatePassReference('GATE_OUT',new Date('2026-11-25T03:00:00Z'));
 assert.match(inRef,/^TRL-GI-20261125-[A-F0-9]{20}$/);
 assert.match(outRef,/^TRL-GO-20261125-[A-F0-9]{20}$/);
 assert.equal(isPassReference(inRef,'GATE_IN'),true);
 assert.equal(isPassReference(inRef,'GATE_OUT'),false);
 assert.notEqual(newGatePassReference('GATE_OUT'),newGatePassReference('GATE_OUT'));
});

test('Gate-Out reference cannot authorize a second physical release',()=>{
 const ref=newGatePassReference('GATE_OUT');
 const record={gateOut:{passReference:ref,approvedAt:new Date(),approvalStatus:'APPROVED',releasedAt:null}};
 assert.equal(passUsageStatus(record,'GATE_OUT'),'VALID');
 assert.equal(requireValidGateOutPass(record,ref),ref);
 assert.throws(()=>requireValidGateOutPass(record,newGatePassReference('GATE_OUT')),/does not match/);
 record.gateOut.releasedAt=new Date();record.gateOut.passUsedAt=record.gateOut.releasedAt;
 assert.equal(passUsageStatus(record,'GATE_OUT'),'USED');
 assert.throws(()=>requireValidGateOutPass(record,ref),/already been used/);
});

test('Gate-In reference is already consumed after physical entry',()=>{
 const record={gateIn:{passReference:newGatePassReference('GATE_IN'),actualGateInAt:new Date()}};
 assert.equal(passUsageStatus(record,'GATE_IN'),'USED');
});

test('Issued pass PDF includes unique reference and used state',()=>{
 const ref=newGatePassReference('GATE_OUT');
 const booking={bookingReference:'TRANS-BKG-TEST',gateIn:{actualGateInAt:new Date()},gateOut:{approvalStatus:'APPROVED',approvedAt:new Date(),passReference:ref}};
 const pdf=renderGatePassPdf({booking,type:'GATE_OUT',previewOnly:true}).toString('latin1');
 assert.ok(pdf.includes(ref));
 assert.ok(pdf.includes('CLIENT VIEW ONLY'));
 const used=renderGatePassPdf({booking:{...booking,gateOut:{...booking.gateOut,releasedAt:new Date(),passUsedAt:new Date()}},type:'GATE_OUT'}).toString('latin1');
 assert.ok(used.includes('USED - NOT VALID FOR RE-ENTRY'));
});

test('Password reset token is random, hashed, short-lived and link is trusted',()=>{
 const token=generateResetToken();assert.equal(isResetToken(token),true);
 assert.notEqual(generateResetToken(),token);
 assert.notEqual(hashResetToken(token),token);
 assert.equal(hashResetToken(token).length,64);
 assert.equal(PASSWORD_RESET_TTL_MS,30*60*1000);
 const url=clientResetUrl(token,'https://client.example.com/');
 assert.equal(new URL(url).pathname,'/reset-password');
 assert.equal(new URL(url).searchParams.get('token'),token);
 assert.throws(()=>clientResetUrl('not-a-token','https://client.example.com'));
});

test('Reset password policy demands an adequately strong new password',()=>{
 assert.equal(passwordIsStrong('Short!1A'),false);
 assert.equal(passwordIsStrong('longbutnocapital!1'),false);
 assert.equal(passwordIsStrong('LongEnoughPassword#123'),true);
});

test('Client documents hide print and download actions while admin keeps controls',()=>{
 const pass=read('client/src/components/booking/PassPreview.jsx');
 assert.doesNotMatch(pass,/>\s*Print\s*</);
 assert.doesNotMatch(pass,/>\s*Download\s*</);
 assert.match(pass,/toolbar=0/);
 const component=read('client/src/components/documents/DocumentPreview.jsx');
 assert.match(component,/!readOnly/);
 const release=read('server/src/controllers/operationsController.js');
 assert.match(release,/requireValidGateOutPass\(item,req\.body\?\.passReference\)/);
 assert.match(release,/item\.gateOut\.passUsedAt=now/);
});

test('Mobile client includes fallback for booking, protected API and WebSocket',()=>{
 assert.match(read('server/src/middleware/auth.js'),/preferredClientToken/);
 assert.match(read('server/src/socket/socketAuth.js'),/socket\.handshake\.auth\?\.token/);
 assert.match(read('client/src/lib/api.js'),/getClientSessionToken/);
 assert.match(read('client/src/context/AuthContext.jsx'),/api\.get\('\/auth\/me'\)/);
 assert.match(read('client/src/App.jsx'),/path="\/reset-password"/);
});
