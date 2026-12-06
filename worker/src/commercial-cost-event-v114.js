// Event construction only. No publisher is mounted. A durable outbox written
// atomically by the receipt owner is required before this can be emitted.
import {validateCommercialDocument} from './commercial-learning-v114.js';
import {attributeReceiptLineV114} from './commercial-receipt-attribution-v114.js';
export function buildAcquisitionCostEvent({eventId,occurredAt,projection,reconstruction,receiptId,receiptRevision,productId,lineId,observation,ruleRefs={}}){
 const d=validateCommercialDocument(projection);
 const rec=reconstruction?.lines?.find(x=>x.lineId===lineId&&x.kind==='merchandise');
 const label=x=>typeof x==='string'&&x.length>0&&x.length<=200;
 if(![eventId,receiptId,productId,lineId].every(label)||!Number.isInteger(receiptRevision)||receiptRevision<1||!Number.isFinite(Date.parse(occurredAt))||reconstruction?.status!=='reconciled'||reconstruction.documentId!==d.documentId||reconstruction.sourceHash!==d.sourceHash||!rec)throw Error('COST_EVENT_NOT_RECONCILED');
 if(observation?.documentId!==d.documentId||observation.sourceHash!==d.sourceHash||observation.lineId!==lineId||!Number.isFinite(observation.physicalUnits)||observation.physicalUnits<=0||observation.physicalUnits>rec.physicalUnits||observation.validation!=='validated'||!Number.isFinite(observation.confirmedGrossUnitClp)||Math.abs(observation.confirmedGrossUnitClp-rec.grossUnitClp)>0.00000051)throw Error('COST_EVENT_REQUIRES_RECONCILED_CONFIRMATION');
 // Tax amounts describe the fiscal line, NOT taxes payable on this individual receipt.
 // Downstream processes use received quantity, never repeat the full invoice charge.
 return {eventType:'procurement.acquisition_cost.confirmed.v1',version:1,eventId,occurredAt,scope:d.scope,receiptId,receiptRevision,documentIdentity:d.documentId,sourceHash:d.sourceHash,fiscalLineId:lineId,productId,receivedPhysicalUnits:observation.physicalUnits,recommendedGrossUnitClp:rec.grossUnitClp,confirmedGrossUnitClp:observation.confirmedGrossUnitClp,documentLinePhysicalUnits:rec.physicalUnits,documentLineNetClp:rec.netClp,documentLineTaxesClp:rec.taxes,documentLineChargeAllocations:rec.allocations,documentLineGrossClp:rec.grossClp,ruleRefs,accountingCostClp:null,taxRecoverability:'not_determined_by_procurement'};
}

// Candidate alternative to the full-line event for exact partial receipt attribution.
// The canonical outbox must choose one event contract, not publish both for the same receipt.
// Persist snapshot + expected sequence + event atomically; a replay never emits a second event.
export function buildAcquisitionCostAttributionEventV1({eventId,occurredAt,projection,reconstruction,lineId,links,prior,request,observation}){
 const decision=attributeReceiptLineV114({projection,reconstruction,lineId,links,prior,request});
 const snapshot=decision.snapshot;
 if(observation?.physicalUnits!==snapshot.physicalUnits)throw Error('ATTRIBUTION_OBSERVATION_QUANTITY_MISMATCH');
 const confirmed=buildAcquisitionCostEvent({eventId,occurredAt,projection,reconstruction,receiptId:snapshot.receiptId,receiptRevision:snapshot.receiptRevision,productId:snapshot.productId,lineId,observation,ruleRefs:reconstruction.ruleRefs??{}});
 return {...decision,event:decision.status==='replayed'?null:{
  ...confirmed,eventType:'procurement.acquisition_cost.attributed.v1',
  orderId:snapshot.orderId,attributionSequence:snapshot.sequence,allocatedReceiptComponents:snapshot.allocated,
  accountingCostClp:null
 }};
}
