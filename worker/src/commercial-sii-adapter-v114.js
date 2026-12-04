import {validateCommercialDocument,checkDocument} from './commercial-learning-v114.js';

// Read projection of SupplierTaxDocumentV1. Transport flags are not authentication.
// Only a trusted server-side SII owner may supply the canonical ref/hash and classifications.
// This adapter performs no writes and never parses or alters signed XML.
const rut=x=>String(x||'').replace(/[.\s]/g,'').toUpperCase();
const taxMap=(iva,list)=>{
 if(!Number.isSafeInteger(iva)||iva<0||!Array.isArray(list))throw Error('INVALID_SII_TAX');
 const t=Object.create(null);t.IVA=iva;
 for(const row of list){if(typeof row.code!=='string'||!Number.isSafeInteger(row.amount)||row.amount<0)throw Error('INVALID_SII_TAX');const key='SII:'+row.code;t[key]=(t[key]||0)+row.amount}
 return t;
};
export function projectSupplierTaxDocumentV1({document:d,scope,sourceHash,sourceDocumentRef,classifications,authority,verifiedOrderLinkage}){
 if(authority!=='trusted_sii_owner')throw Error('SII_OWNER_REQUIRED');
 if(!d||d.version!==1||d.invoice_source!=='SII'||d.invoice_ai_ingestion!==false||!d.sii_identity||!d.sync_metadata)throw Error('INVALID_SII_CONTRACT');
 if(rut(d.issuer_rut)!==rut(scope.supplierRut)||rut(d.receiver_rut)!==rut(scope.buyerRut)||rut(d.issuer_rut)!==rut(d.sii_identity.issuer_rut)||rut(d.receiver_rut)!==rut(d.sii_identity.receiver_rut)||d.document_type!==d.sii_identity.document_type||d.folio!==d.sii_identity.folio)throw Error('SII_SCOPE_MISMATCH');
 if(typeof sourceDocumentRef!=='string'||!sourceDocumentRef||typeof sourceHash!=='string'||!sourceHash||!Array.isArray(d.lines)||!Array.isArray(classifications)||classifications.length!==d.lines.length)throw Error('MISSING_SII_MAPPING');
 const byId=new Map(classifications.map(c=>[c.lineId,c]));if(byId.size!==d.lines.length)throw Error('DUPLICATE_CLASSIFICATION');
 const lines=[],charges=[];
 for(const l of d.lines){
  const c=byId.get(l.id);if(!c)throw Error('MISSING_LINE_CLASSIFICATION');
  if(![l.net_amount,l.exempt_amount].every(v=>Number.isSafeInteger(v)&&v>=0))throw Error('INVALID_SII_AMOUNT');
  const netClp=l.net_amount+l.exempt_amount,taxes=taxMap(l.iva_amount,l.specific_taxes);
  if(['freight','surcharge'].includes(c.kind)){
   // This is a reclassification of a fiscal line; do not add the charge twice.
   charges.push({id:l.id,kind:c.kind,netClp,taxes,uniformTaxVerified:c.uniformTaxVerified===true,bonusAllocationVerified:c.bonusAllocationVerified===true,sourceLineId:l.id,explicitShares:c.explicitShares});
   continue;
  }
  if(!['merchandise','service'].includes(c.kind)||c.conversionVerified!==true||!(c.unitsPerPackage>0))throw Error('UNVERIFIED_LINE_CLASSIFICATION');
  lines.push({id:l.id,kind:c.kind,sku:c.sku,format:c.format,category:c.category,logisticsGroup:c.logisticsGroup,packages:l.quantity,unitsPerPackage:c.unitsPerPackage,boxCount:c.boxCount,boxCountVerified:c.boxCountVerified===true,weightPerUnit:c.weightPerUnit,weightVerified:c.weightVerified===true,volumePerUnit:c.volumePerUnit,volumeVerified:c.volumeVerified===true,bonus:c.bonus===true,netClp,taxes,taxableNetClp:l.net_amount,exemptNetClp:l.exempt_amount,observedGross:c.observedGross});
 }
 if(![d.net_amount,d.exempt_amount,d.total_amount].every(v=>Number.isSafeInteger(v)&&v>=0))throw Error('INVALID_SII_TOTAL');
 const result={version:1,currency:'CLP',documentId:JSON.stringify([rut(d.issuer_rut),rut(d.receiver_rut),d.document_type,d.folio]),documentType:d.document_type,issueDate:d.issue_date,sourceHash,sourceDocumentRef,source:'SII',purchaseOrderCount:verifiedOrderLinkage?.orderCount,orderCountVerified:verifiedOrderLinkage?.verified===true,scope:{...scope,supplierRut:rut(scope.supplierRut),buyerRut:rut(scope.buyerRut)},declared:{netClp:d.net_amount+d.exempt_amount,taxes:taxMap(d.iva_amount,d.specific_taxes),totalClp:d.total_amount},lines,charges};
 validateCommercialDocument(result);
 return {document:result,integrity:checkDocument(result)};
}

// Purchase receipt is a quantity/cost observation, not an inventory valuation or payment.
// Do not use a mutable "latest price" or apply a confirmed historical receipt retroactively.
const reasons=new Set(['confirmed','freight','discount','conversion','tax','price','surcharge','delivery_difference','bonus','typo','other']);
export function buildReceiptCostObservation({projection,reconstruction,lineId,confirmedGrossUnitClp,receivedPhysicalUnits,reason,ruleRef}){
 const d=validateCommercialDocument(projection);
 const line=d.lines.find(l=>l.id===lineId&&l.kind==='merchandise');
 const rec=reconstruction?.lines?.find(l=>l.lineId===lineId);
 if(!line||!rec||reconstruction.status!=='reconciled'||reconstruction.documentId!==d.documentId||reconstruction.sourceHash!==d.sourceHash||!Number.isFinite(confirmedGrossUnitClp)||confirmedGrossUnitClp<0||confirmedGrossUnitClp>1e12||!Number.isFinite(receivedPhysicalUnits)||receivedPhysicalUnits<0||receivedPhysicalUnits>line.packages*line.unitsPerPackage||(!reasons.has(reason)&&reason!==null))throw Error('INVALID_RECEIPT_COST_OBSERVATION');
 const changed=Math.abs(confirmedGrossUnitClp-rec.grossUnitClp)>0.00000051;
 if(changed&&(!reason||reason==='confirmed'))throw Error('CORRECTION_REASON_REQUIRED');
 if(!changed&&reason&&reason!=='confirmed')throw Error('INVALID_CONFIRMATION_REASON');
 return {version:1,documentId:d.documentId,sourceHash:d.sourceHash,lineId,physicalUnits:receivedPhysicalUnits,recommendedGrossUnitClp:rec.grossUnitClp,confirmedGrossUnitClp,deltaClp:confirmedGrossUnitClp-rec.grossUnitClp,reason:reason||'confirmed',ruleRef:ruleRef??null,validation:'pending_review',learningEffect:'none_until_review',accountingCostClp:null};
}
