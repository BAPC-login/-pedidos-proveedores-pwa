// Candidate deterministic matching and discrepancy domain. No database writes, PDF or AI.
// All orders, supplier mappings and verified folio references are resolved by the server.
const id=x=>typeof x==='string'&&x.trim().length>0&&x.length<=200;
const norm=x=>String(x??'').trim().normalize('NFC').toUpperCase();
const rut=x=>norm(x).replace(/[.\s]/g,'');
const qty=x=>{if(typeof x!=='number'||!Number.isFinite(x)||x<0||x>1e9||Number(x.toFixed(6))!==x)throw Error('INVALID_PHYSICAL_QUANTITY');return Math.round(x*1e6)};
const date=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
const bounded=(a,n)=>Array.isArray(a)&&a.length<=n;
const scope=(a,b)=>a.tenantId===b.tenantId&&rut(a.buyerRut)===rut(b.buyerRut)&&rut(a.supplierRut)===rut(b.supplierRut);
export function planOrderInvoiceMatchV114({invoice,orders,verifiedOrderIds=[],allowedLocationIds}){
 if(!invoice||!['tenantId','buyerRut','supplierRut','documentId','sourceHash'].every(k=>id(invoice[k]))||!bounded(invoice.lines,500)||!bounded(orders,100)||!bounded(verifiedOrderIds,100)||!bounded(allowedLocationIds,1000)||!allowedLocationIds.every(id)||new Set(verifiedOrderIds).size!==verifiedOrderIds.length)throw Error('INVALID_MATCH_CONTEXT');
 const seen=new Set(),lineIds=new Set();
 for(const l of invoice.lines){if(!id(l.id)||lineIds.has(l.id)||!['merchandise','service','charge'].includes(l.kind))throw Error('INVALID_INVOICE_LINE');lineIds.add(l.id);if(l.kind==='merchandise'&&qty(l.physicalUnits)<=0)throw Error('INVALID_INVOICE_QUANTITY')}
 const candidates=orders.filter(o=>{
  if(!o||!id(o.id)||seen.has(o.id)||!id(o.folio)||!id(o.locationId)||!id(o.costCenterId)||!bounded(o.lines,500))throw Error('INVALID_ORDER_CANDIDATE');
  seen.add(o.id);
  return scope(invoice,o)&&allowedLocationIds.includes(o.locationId)&&!['draft','cancelled'].includes(o.status);
 });
 if(verifiedOrderIds.some(k=>!candidates.some(o=>o.id===k)))throw Error('UNAUTHORIZED_OR_UNKNOWN_ORDER_REFERENCE');
 const selected=verifiedOrderIds.length?candidates.filter(o=>verifiedOrderIds.includes(o.id)):candidates;
 const locations=new Set(selected.map(o=>o.locationId));
 const rows=[];
 for(const l of invoice.lines){
  if(l.kind!=='merchandise'){rows.push({invoiceLineId:l.id,status:'non_merchandise',candidates:[]});continue}
  // Only exact supplier SKU or a previously verified canonical product mapping.
  const possible=[];
  for(const o of selected)for(const p of o.lines){
   if(!id(p.id)||!id(p.productId)||!qty(p.orderedPhysicalUnits)||qty(p.attributedPhysicalUnits)>qty(p.orderedPhysicalUnits))throw Error('INVALID_ORDER_LINE');
   const skuMatch=id(l.supplierSku)&&id(p.supplierSku)&&norm(l.supplierSku)===norm(p.supplierSku);
   const productMatch=l.productMappingVerified===true&&id(l.productId)&&l.productId===p.productId;
   if((!skuMatch&&!productMatch)||(skuMatch&&l.productMappingVerified===true&&l.productId!==p.productId))continue;
   const remaining=(qty(p.orderedPhysicalUnits)-qty(p.attributedPhysicalUnits))/1e6;
   if(remaining>0)possible.push({orderId:o.id,folio:o.folio,orderLineId:p.id,productId:p.productId,locationId:o.locationId,costCenterId:o.costCenterId,remainingPhysicalUnits:remaining});
  }
  const exact=possible.length===1&&possible[0].remainingPhysicalUnits>=l.physicalUnits;
  // Without verified order reference, even an exact match is a suggestion, not an assignment.
  rows.push({invoiceLineId:l.id,status:!possible.length?'unmatched':locations.size>1?'location_review':exact&&verifiedOrderIds.length?'exact_candidate':possible.length>1?'allocation_review':exact?'reference_review':'quantity_review',candidates:possible});
 }
 // Per-line matches are proposals only: aggregate capacities and cost allocation
 // are checked by the canonical command before any persisted association.
 return {version:1,documentId:invoice.documentId,sourceHash:invoice.sourceHash,verifiedOrderIds:[...verifiedOrderIds],requiresLocationReview:locations.size>1,rows,automaticMutation:false};
}
// First delivery or follow-up: distinguish ordered balance, billed balance, and obligation.
// Quantities are physical units, with exact micro-unit arithmetic.
export function planReceiptShortfallV114({orderedPhysicalUnits,previousReceivedPhysicalUnits,receivedPhysicalUnits,billedPhysicalUnits=null,resolution=null,dueDate=null}){
 const ordered=qty(orderedPhysicalUnits),previous=qty(previousReceivedPhysicalUnits),received=qty(receivedPhysicalUnits);
 if(previous+received>ordered)throw Error('RECEIPT_EXCEEDS_ORDER');
 const missing=ordered-previous-received;
 if(!missing){if(resolution!==null)throw Error('NO_SHORTFALL');return {status:'complete',receivedPhysicalUnits,pendingPhysicalUnits:0,commitment:null}}
 if(!['later_delivery','credit_note'].includes(resolution))throw Error('SHORTFALL_RESOLUTION_REQUIRED');
 if(dueDate!==null&&!date(dueDate))throw Error('INVALID_COMMITMENT_DATE');
 const billed=billedPhysicalUnits===null?null:qty(billedPhysicalUnits);
 const billedMissing=billed===null?null:Math.max(0,Math.min(missing,billed-previous-received));
 if(resolution==='credit_note'&&billedMissing===0)throw Error('NOT_BILLED_NO_CREDIT_NOTE');
 if(resolution==='credit_note'&&billedMissing!==null&&billedMissing!==missing)throw Error('SPLIT_BILLED_AND_UNBILLED_SHORTFALL');
 return {status:'pending',receivedPhysicalUnits,pendingPhysicalUnits:missing/1e6,commitment:{kind:resolution,dueDate,state:resolution==='credit_note'?(billedMissing===null?'awaiting_invoice_evidence':'awaiting_credit_note'):'awaiting_delivery',physicalUnits:missing/1e6,billedMissingPhysicalUnits:billedMissing===null?null:billedMissing/1e6},automaticMutation:false};
}

// Pure transition for an already persisted commitment; canonical service must
// validate the original invoice, actual receipt or credit note and CAS the revision.
// A credit never creates inventory movement; a later delivery never creates a fiscal credit.
export function planShortfallSettlementV114({commitment,evidence,expectedRevision}){
 if(!commitment||!id(commitment.id)||!id(commitment.tenantId)||!id(commitment.orderId)||!id(commitment.orderLineId)||!Number.isSafeInteger(commitment.revision)||commitment.revision<1||commitment.revision!==expectedRevision||!['awaiting_delivery','awaiting_credit_note'].includes(commitment.state))throw Error('COMMITMENT_REVISION_OR_STATE_CONFLICT');
 if(!evidence||!id(evidence.id)||evidence.verified!==true||evidence.tenantId!==commitment.tenantId||evidence.orderId!==commitment.orderId||evidence.orderLineId!==commitment.orderLineId||!bounded(commitment.settlementIds,1000)||new Set(commitment.settlementIds).size!==commitment.settlementIds.length)throw Error('UNVERIFIED_SETTLEMENT_EVIDENCE');
 if(commitment.settlementIds.includes(evidence.id))throw Error('SETTLEMENT_ALREADY_APPLIED');
 if(commitment.settlementIds.length>=1000)throw Error('SETTLEMENT_WINDOW_EXHAUSTED');
 const outstanding=qty(commitment.outstandingPhysicalUnits),settled=qty(evidence.physicalUnits);
 if(!settled||settled>outstanding)throw Error('SETTLEMENT_EXCEEDS_PENDING');
 if(commitment.state==='awaiting_delivery'){
  if(evidence.kind!=='receipt'||!id(evidence.receiptId))throw Error('PHYSICAL_RECEIPT_REQUIRED');
 }else{
  if(evidence.kind!=='credit_note'||evidence.documentType!=='61'||!id(evidence.creditDocumentId)||!id(commitment.originalInvoiceId)||evidence.originalInvoiceId!==commitment.originalInvoiceId||evidence.fiscalAllocationVerified!==true)throw Error('REFERENCED_CREDIT_NOTE_REQUIRED');
 }
 return {version:1,commitmentId:commitment.id,expectedRevision,newRevision:expectedRevision+1,evidenceId:evidence.id,settledPhysicalUnits:settled/1e6,outstandingPhysicalUnits:(outstanding-settled)/1e6,state:outstanding===settled?'resolved':commitment.state,inventoryMutation:false,financeMutation:false,automaticMutation:false};
}
