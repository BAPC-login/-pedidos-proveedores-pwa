// Read model only: the host must load authorized records from canonical owners.
// No claim of tenant-wide completeness and no derived labor saving without timing evidence.
const label=x=>typeof x==='string'&&x.length>0&&x.length<=200;
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const dims=['brandId','locationId','contractId','distributionCenterId'];
const states=['inferred','validated','automated','in_review','obsolete'];
const ratio=(n,d)=>d?n/d:null;
function percentile(xs,p){if(!xs.length)return null;const sorted=[...xs].sort((a,b)=>a-b);return sorted[Math.ceil(p*sorted.length)-1]}
export function buildCommercialMetricsV114({scope,providers,skills,documents,observations}){
 if(!scope||!label(scope.tenantId)||!label(scope.buyerRut)||dims.some(k=>scope[k]!=null&&!label(scope[k])))throw Error('INVALID_METRIC_SCOPE');
 const arrays=[providers,skills,documents,observations];
 if(arrays.some(a=>!Array.isArray(a)||a.length>10000))throw Error('INVALID_METRIC_WINDOW');
 const match=s=>s&&s.tenantId===scope.tenantId&&s.buyerRut===scope.buyerRut&&label(s.supplierRut)&&dims.every(k=>scope[k]==null||s[k]===scope[k]);
 const unique=(rows,key)=>{const seen=new Set();for(const r of rows){if(!r||!match(r.scope))throw Error('METRIC_SCOPE_DENIED');const k=key(r);if(seen.has(k))throw Error('DUPLICATE_METRIC_RECORD');seen.add(k)}};
 unique(providers,r=>r.scope.supplierRut);
 unique(skills,r=>{if(!label(r.id)||!states.includes(r.state)||!Number.isSafeInteger(r.version)||r.version<1)throw Error('INVALID_SKILL_METRIC');return r.id});
 unique(documents,r=>{if(!label(r.documentId)||!label(r.sourceHash)||!['reconciled','needs_review'].includes(r.status)||typeof r.automatic!=='boolean'||(r.automatic&&r.status!=='reconciled')||(r.processingMs!=null&&(!finite(r.processingMs)||r.processingMs<0)))throw Error('INVALID_DOCUMENT_METRIC');return r.documentId});
 unique(observations,r=>{if(!label(r.id)||!['pending_review','validated','rejected'].includes(r.validation)||!finite(r.recommendedGrossUnitClp)||!finite(r.confirmedGrossUnitClp)||r.recommendedGrossUnitClp<0||r.confirmedGrossUnitClp<0)throw Error('INVALID_OBSERVATION_METRIC');return r.id});
 const providerSet=new Set(providers.map(r=>r.scope.supplierRut));
 for(const r of [...skills,...documents,...observations])if(!providerSet.has(r.scope.supplierRut))throw Error('METRIC_PROVIDER_NOT_IN_WINDOW');
 const active=skills.filter(r=>r.state==='automated'),learned=new Set(skills.filter(r=>['validated','automated'].includes(r.state)).map(r=>r.scope.supplierRut)),review=skills.filter(r=>r.state==='in_review');
 const auto=documents.filter(r=>r.automatic),human=documents.filter(r=>r.status==='needs_review');
 const corrections=observations.filter(r=>Math.abs(r.confirmedGrossUnitClp-r.recommendedGrossUnitClp)>0.00000051);
 const validated=observations.filter(r=>r.validation==='validated'),errors=validated.map(r=>Math.abs(r.confirmedGrossUnitClp-r.recommendedGrossUnitClp));
 const drift=documents.filter(r=>Array.isArray(r.anomalies)&&r.anomalies.some(a=>a?.reason==='tariff_mismatch'));
 const times=documents.map(r=>r.processingMs).filter(finite);
 const metric=(rows,key)=>({count:rows.length,ids:rows.map(key)});
 return {version:1,coverage:'authorized_input_window_only',scope,
  providersLearned:metric(providers.filter(r=>learned.has(r.scope.supplierRut)),r=>r.scope.supplierRut),
  providersPending:metric(providers.filter(r=>!learned.has(r.scope.supplierRut)),r=>r.scope.supplierRut),
  skillsActive:metric(active,r=>r.id),skillsInReview:metric(review,r=>r.id),
  documentsAutomatic:metric(auto,r=>r.documentId),documentsHumanReview:metric(human,r=>r.documentId),
  corrections:metric(corrections,r=>r.id),correctionRate:ratio(corrections.length,observations.length),
  validatedObservationCount:validated.length,validatedMaeClp:errors.length?errors.reduce((s,x)=>s+x,0)/errors.length:null,
  tariffChanges:metric(drift,r=>r.documentId),processing:{samples:times.length,p50Ms:percentile(times,.5),p95Ms:percentile(times,.95),p99Ms:percentile(times,.99)},
  manualTimeSavedMs:null,denominators:{providers:providers.length,skills:skills.length,documents:documents.length,observations:observations.length}};
}
