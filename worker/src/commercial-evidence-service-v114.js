import {validateCommercialDocument,checkDocument,learnCommercialModels,recommendWithCommercialSkills} from './commercial-learning-v114.js';
// Candidate service primitives. The canonical invoice/evidence owner must provide the resolver.
// Never pass a client-supplied proof, document, actor, or scope directly to this module.
const dimensions=['tenantId','buyerRut','supplierRut','brandId','locationId','contractId','distributionCenterId'];
const label=x=>typeof x==='string'&&x.trim().length>0&&x.length<=200;
const rut=x=>String(x??'').replace(/[.\s]/g,'').toUpperCase();
const normalize=s=>Object.fromEntries(dimensions.map(k=>[k,['buyerRut','supplierRut'].includes(k)?rut(s?.[k]):s?.[k]??null]));
const sameScope=(a,b)=>dimensions.every(k=>normalize(a)[k]===normalize(b)[k]);
const validScope=s=>s&&dimensions.slice(0,3).every(k=>label(s[k]))&&dimensions.slice(3).every(k=>s[k]==null||label(s[k]));
const timestamp=x=>typeof x==='string'&&Number.isFinite(Date.parse(x));
export async function loadReviewedManualCommercialV114({actor,scope,ref,resolveReviewedOriginal}){
 if(!actor||!label(actor.userId)||!validScope(scope)||actor.orgId!==scope.tenantId||!label(ref)||typeof resolveReviewedOriginal!=='function')throw Error('MANUAL_EVIDENCE_SCOPE_DENIED');
 const evidence=await resolveReviewedOriginal({actor,scope:normalize(scope),ref});
 if(!evidence||!['original_xml','original_pdf'].includes(evidence.originalKind)||evidence.status!=='reviewed'||!label(evidence.reviewedBy)||!timestamp(evidence.reviewedAt)||evidence.ref!==ref||!label(evidence.sourceHash)||!sameScope(evidence.scope,scope))throw Error('REVIEWED_ORIGINAL_REQUIRED');
 const identity=evidence.identity;
 if(!identity||!/^\d{1,8}-[0-9K]$/.test(rut(identity.issuerRut))||!/^\d{1,8}-[0-9K]$/.test(rut(identity.buyerRut))||!['33','34','56','61'].includes(identity.documentType)||typeof identity.folio!=='string'||!/^\d{1,20}$/.test(identity.folio)||rut(identity.issuerRut)!==rut(scope.supplierRut)||rut(identity.buyerRut)!==rut(scope.buyerRut))throw Error('MANUAL_FISCAL_IDENTITY_MISMATCH');
 const d=evidence.projection;
 const id=JSON.stringify([rut(identity.issuerRut),rut(identity.buyerRut),identity.documentType,identity.folio]);
 if(!d||!sameScope(d.scope,scope)||d.documentId!==id||d.documentType!==identity.documentType||d.sourceHash!==evidence.sourceHash||d.sourceDocumentRef!==ref||d.source==='synthetic')throw Error('MANUAL_PROJECTION_MISMATCH');
 const document={...d,scope:normalize(scope),source:'reviewed_original'};
 validateCommercialDocument(document);
 const integrity=checkDocument(document);
 if(!integrity.balanced)throw Error('MANUAL_DOCUMENT_NOT_RECONCILED');
 return {document,integrity,evidenceRef:ref,reviewedBy:evidence.reviewedBy,reviewedAt:evidence.reviewedAt};
}
// Called after an authorized evidence commit. Pure planning only: no remote polling,
// no model activation and no direct mutation. The repository command remains the write owner.
export function planCommercialLearningV114({scope,newDocument,history,skills=[],kind='freight'}){
 if(!validScope(scope)||!Array.isArray(history)||history.length>59||!Array.isArray(skills)||skills.length>100||!['freight','discount','surcharge'].includes(kind))throw Error('INVALID_LEARNING_WINDOW');
 const docs=[...history,newDocument];
 for(const d of docs){
  validateCommercialDocument(d);
  if(!sameScope(d.scope,scope)||!label(d.sourceDocumentRef)||!['SII','reviewed_original'].includes(d.source)||!checkDocument(d).balanced)throw Error('UNAUTHORIZED_OR_UNRECONCILED_EVIDENCE');
 }
 if(new Set(docs.map(d=>d.documentId)).size!==docs.length||new Set(docs.map(d=>d.sourceHash)).size!==docs.length||new Set(docs.map(d=>d.sourceDocumentRef)).size!==docs.length)throw Error('DUPLICATE_LEARNING_EVIDENCE');
 const normalized=docs.map(d=>({...d,scope:normalize(d.scope)})),current=normalized.at(-1);
 const recommendation=recommendWithCommercialSkills(current,skills.map(s=>({...s,scope:normalize(s.scope)})));
 const report=learnCommercialModels(normalized,kind);
 const anomalies=(recommendation.anomalies||[]).map(a=>({...a,classification:a.reason==='tariff_mismatch'?'possible_tariff_change':'unresolved',requiresHumanReview:true}));
 return {version:1,scope:normalize(scope),kind,evidenceRef:current.sourceDocumentRef,sourceHash:current.sourceHash,recommendation,report,anomalies,
  action:anomalies.some(a=>a.classification==='possible_tariff_change')?'review_existing_rule':report.level==='validated'?'propose_for_review':report.level==='inferred'?'retain_hypothesis':'retain_evidence',
  proposal:report.level==='validated'?{scope:normalize(scope),kind,documentRefs:normalized.map(d=>d.sourceDocumentRef)}:null,automaticMutation:false};
}
