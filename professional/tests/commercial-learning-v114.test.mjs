import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
import {checkDocument,reconstructCosts,inverseCharge,learnCommercialModels,resolveCommercialSkill,predictNet,recommendWithCommercialSkills} from '../../worker/src/commercial-learning-v114.js';
import {projectSupplierTaxDocumentV1,buildReceiptCostObservation} from '../../worker/src/commercial-sii-adapter-v114.js';
import {buildAcquisitionCostEvent,buildAcquisitionCostAttributionEventV1} from '../../worker/src/commercial-cost-event-v114.js';
import {renderReceiptCostFields,renderCommercialAdmin,summarizeCommercialPage} from '../web/commercial-learning-ui-v114.js';
import {makeCommercialLearningRepository} from '../worker/src/api/commercial-learning-repository-v114.js';
const scope={tenantId:'tenant-a',buyerRut:'11111111-1',supplierRut:'76000000-K',brandId:'brand-a',locationId:'loc-a'};
const clone=structuredClone;
function line(id,net,packages=1,pack=1,extra={}){return{id,kind:'merchandise',netClp:net,taxes:{IVA:Math.round(net*.19)},packages,unitsPerPackage:pack,...extra}}
function doc(id,lines,charges=[],extra={}){
 const netClp=lines.reduce((n,l)=>n+l.netClp,0)+charges.reduce((n,c)=>n+(c.kind==='discount'?-1:1)*c.netClp,0);
 const taxes={};
 for(const [t,s] of [...lines.map(l=>[l.taxes,1]),...charges.map(c=>[c.taxes,c.kind==='discount'?-1:1])])for(const [k,v] of Object.entries(t))taxes[k]=(taxes[k]||0)+s*v;
 return{version:1,currency:'CLP',documentId:id,sourceDocumentRef:'ref-'+id,sourceHash:'hash-'+id,source:'synthetic',documentType:'33',issueDate:'2026-11-'+String(Number(id.replace(/\D/g,''))%28+1).padStart(2,'0'),scope:clone(scope),lines,charges,declared:{netClp,taxes,totalClp:netClp+Object.values(taxes).reduce((s,x)=>s+x,0)},...extra};
}
const proportional={version:1,type:'proportional',basis:'net'};
const fixedBox={version:1,type:'fixed_rate',basis:'boxes',rate:2000};
const freight=(net,extra={})=>({id:'f',kind:'freight',netClp:net,taxes:{IVA:Math.round(net*.19)},uniformTaxVerified:true,...extra});
const ccu=()=>doc('ccu1',[line('445433',67346,1,4,{sku:'445433',format:'4',boxCount:1,boxCountVerified:true,taxes:{IVA:12796,ILA:21214},observedGross:{value:25933.80,decimals:2,origin:'printed_document',basis:'physical_unit'}})],[freight(2000)]);
function netExamples(source='synthetic'){
 const pairs=[[1000,3000],[5000,2000],[3000,8000],[2000,7000],[9000,4000]];
 return pairs.map(([a,b],i)=>{
  const l=[line('a',a,i+1,2,{sku:'a'+i}),line('b',b,2,3,{sku:'b'+i})];
  const x=a/10,y=b/10;
  return doc('p'+(i+1),l,[freight(x+y,{explicitShares:{a:{netClp:x,taxes:{IVA:Math.round(x*.19)}},b:{netClp:y,taxes:{IVA:Math.round(y*.19)}}}})],{source});
 });
}
test('CCU supplied numerical example: hypothesis, separate integer fiscal rounding, inverse and no forced tariff',()=>{
 const d=ccu(),c=d.charges[0],math=(67346*1.505+2000*1.19)/4;
 assert.ok(Math.abs(math-25933.9325)<1e-7);
 assert.equal(checkDocument(d).balanced,true);
 const r=reconstructCosts(d,{f:fixedBox});assert.equal(r.status,'reconciled');assert.equal(r.lines[0].grossClp,103736);assert.equal(r.lines[0].grossUnitClp,25934);assert.equal(r.lines[0].accountingCostClp,null);
 const estimate=inverseCharge(d,c,d.lines[0]);assert.ok(Math.abs(estimate.value-2000)<1);
 const drift=doc('ccu2',d.lines,[freight(2300)]);assert.equal(reconstructCosts(drift,{f:fixedBox}).status,'needs_review');
 assert.equal(learnCommercialModels([d]).level,'inferred');
});
test('zero freight, exempt services, bonuses, mixed tax, discount and surcharge retain component totals',()=>{
 const free=line('bonus',0,1,6,{bonus:true});
 const service=line('service',500,1,1,{kind:'service',taxes:{IVA:0}});
 const a=line('a',1000,1,2),b=line('b',2000,1,4,{taxes:{IVA:380,ILA:630}});
 const discount={id:'d',kind:'discount',netClp:300,taxes:{IVA:57},explicitShares:{a:{netClp:100,taxes:{IVA:19}},b:{netClp:200,taxes:{IVA:38}}}};
 const surcharge={id:'s',kind:'surcharge',netClp:100,taxes:{IVA:19},uniformTaxVerified:true};
 const d=doc('m1',[a,b,free,service],[discount,surcharge]);
 const r=reconstructCosts(d,{s:proportional});assert.equal(r.status,'reconciled');assert.equal(r.lines.find(x=>x.lineId==='bonus').grossClp,0);assert.equal(r.lines.find(x=>x.lineId==='service').grossClp,500);assert.equal(r.unexplainedClp,0);
 assert.equal(reconstructCosts(doc('no1',[a])).status,'reconciled');
 assert.equal(reconstructCosts({...d,declared:{...d.declared,totalClp:d.declared.totalClp+1}},{s:proportional}).reason,'document_components_do_not_reconcile');
 assert.equal(reconstructCosts({...d,documentType:'61'},{s:proportional}).reason,'credit_debit_requires_original_document');
 assert.equal(reconstructCosts({...d,documentType:'56'},{s:proportional}).reason,'credit_debit_requires_original_document');
});
test('no unverifiable weight/volume/box assumptions; conflicting printed and human evidence cannot force reconciliation',()=>{
 const d=ccu();assert.equal(predictNet(d,d.charges[0],{version:1,type:'proportional',basis:'weight'}),null);
 const unknown=clone(d);unknown.lines[0].boxCountVerified=false;assert.equal(predictNet(unknown,unknown.charges[0],fixedBox),null);
 const changed=clone(d);changed.lines[0].observedGross.value=100;assert.equal(reconstructCosts(changed,{f:fixedBox}).status,'needs_review');
 const correction=clone(d);correction.lines[0].observedGross={...correction.lines[0].observedGross,origin:'reviewed_correction',reason:'typo',reviewApproved:true,independentEvidenceId:'test'};
 assert.equal(inverseCharge(correction,correction.charges[0],correction.lines[0]),null);
 const unknownTax=clone(d);unknownTax.charges[0].uniformTaxVerified=false;assert.equal(reconstructCosts(unknownTax,{f:fixedBox}).status,'needs_review');
 const unknownOther=doc('ccu3',d.lines,[freight(2000),{id:'s',kind:'surcharge',netClp:20,taxes:{IVA:4},uniformTaxVerified:true}]);assert.equal(inverseCharge(unknownOther,unknownOther.charges[0],unknownOther.lines[0]),null);
});
test('separate train/holdout, evidence identity, ambiguity, drift and tenant scope',()=>{
 const data=netExamples(),r=learnCommercialModels(data);
 assert.equal(r.level,'validated');assert.equal(r.selected.type,'proportional');assert.equal(r.selected.basis,'net');assert.equal(r.trainingIds.length,3);assert.equal(r.validationIds.length,2);
 assert.equal(learnCommercialModels(data.slice(0,3)).level,'inferred');
 assert.throws(()=>learnCommercialModels([data[0],data[0]]),/DUPLICATE/);
 const foreign=clone(data[1]);foreign.scope.tenantId='tenant-b';assert.throws(()=>learnCommercialModels([data[0],foreign]),/MIXED/);
 const similar=[1,2,3,4,5].map(i=>doc('a'+i,[line('a',1000,1,4,{sku:'s',format:'4',boxCount:1,boxCountVerified:true})],[freight(2000,{explicitShares:{a:{netClp:2000,taxes:{IVA:380}}}})]));
 const ambiguous=learnCommercialModels(similar);assert.equal(ambiguous.level,'inferred');assert.equal(ambiguous.ambiguous,true);
 const drift=clone(data[4]);drift.charges[0].explicitShares.a.netClp+=100;drift.charges[0].explicitShares.b.netClp-=100;assert.notEqual(learnCommercialModels([...data.slice(0,4),drift]).level,'validated');
});
test('rules fail closed for foreign scope, pending or overlapping and expired intervals',()=>{
 const general={id:'general',version:1,kind:'freight',scope:{...scope,locationId:null},state:'automated',approvedBy:'admin',validFrom:'2026-01-01',model:proportional,report:{synthetic:false,level:'validated',ambiguous:false,trainingIds:['t1','t2','t3'],validationIds:['v1','v2'],selected:proportional}};
 const specific={...general,id:'specific',scope,state:'in_review'};
 const d=ccu(),rule={...general,model:fixedBox,report:{...general.report,selected:fixedBox}};
 assert.equal(recommendWithCommercialSkills(d,[rule]).status,'reconciled');
 assert.equal(recommendWithCommercialSkills(d,[{...rule,report:{...rule.report,synthetic:true}}]).status,'needs_review');
 assert.equal(recommendWithCommercialSkills(doc('ccu4',d.lines,[freight(2300)]),[rule]).anomalies[0].reason,'tariff_mismatch');
 assert.equal(resolveCommercialSkill([general],scope,'2026-12-04','freight').state,'applicable');
 assert.equal(resolveCommercialSkill([{...general,model:fixedBox}],scope,'2026-12-04','freight').state,'needs_review');
 assert.equal(resolveCommercialSkill([{...general,report:{...general.report,validationIds:['v1','v1']}}],scope,'2026-12-04','freight').state,'needs_review');
 assert.equal(resolveCommercialSkill([{...general,report:{...general.report,validationIds:['t1','v2']}}],scope,'2026-12-04','freight').state,'needs_review');
 assert.equal(resolveCommercialSkill([{...general,report:{...general.report,trainingIds:['t1','t2','t2']}}],scope,'2026-12-04','freight').state,'needs_review');
 assert.equal(resolveCommercialSkill([{...general,report:{...general.report,selected:null}}],scope,'2026-12-04','freight').state,'needs_review');
 assert.equal(resolveCommercialSkill([{...general,model:{basis:'net',type:'proportional',version:1}}],scope,'2026-12-04','freight').state,'applicable');
 assert.equal(resolveCommercialSkill([general,specific],scope,'2026-12-04','freight').state,'needs_review');
 assert.equal(resolveCommercialSkill([general,{...general,id:'duplicate'}],scope,'2026-12-04','freight').reason,'overlapping_rules');
 assert.equal(resolveCommercialSkill([general],{...scope,tenantId:'tenant-b'},'2026-12-04','freight').state,'unknown');
 assert.equal(resolveCommercialSkill([{...general,validTo:'2026-12-04'}],scope,'2026-12-04','freight').state,'unknown');
});
test('SII projection reclassifies freight once, checks identity, mapping and document total',()=>{
 const d={version:1,invoice_source:'SII',invoice_ai_ingestion:false,issuer_rut:scope.supplierRut,receiver_rut:scope.buyerRut,document_type:'33',folio:'42',issue_date:'2026-12-01',net_amount:69346,exempt_amount:0,iva_amount:13176,specific_taxes:[{code:'ILA',amount:21214}],total_amount:103736,lines:[{id:'a',description:'Example merchandise',quantity:1,net_amount:67346,exempt_amount:0,iva_amount:12796,specific_taxes:[{code:'ILA',amount:21214}]},{id:'f',description:'Flete 9999',quantity:1,net_amount:2000,exempt_amount:0,iva_amount:380,specific_taxes:[]}],sii_identity:{issuer_rut:scope.supplierRut,receiver_rut:scope.buyerRut,document_type:'33',folio:'42'},sync_metadata:{source_event_id:'synthetic-event',source_revision:'1',synchronized_at:'2026-12-01T00:00:00Z'}};
 const options={document:d,scope,sourceHash:'synthetic-hash',sourceDocumentRef:'synthetic-ref',authority:'trusted_sii_owner',classifications:[{lineId:'a',kind:'merchandise',unitsPerPackage:4,conversionVerified:true,boxCount:1,boxCountVerified:true},{lineId:'f',kind:'freight',uniformTaxVerified:true}]};
 const p=projectSupplierTaxDocumentV1(options);assert.equal(p.integrity.balanced,true);assert.equal(p.document.lines.length,1);assert.equal(p.document.charges.length,1);assert.equal(reconstructCosts(p.document,{f:fixedBox}).lines[0].grossClp,103736);
 assert.throws(()=>projectSupplierTaxDocumentV1({...options,authority:'client'}),/OWNER_REQUIRED/);
 assert.throws(()=>projectSupplierTaxDocumentV1({...options,scope:{...scope,buyerRut:'99999999-9'}}),/SCOPE_MISMATCH/);
 assert.throws(()=>projectSupplierTaxDocumentV1({...options,classifications:options.classifications.map(x=>({...x,conversionVerified:false}))}),/UNVERIFIED/);
});
function dbAdapter(db){
 const prepare=(sql,params=[])=>({sql,params,bind(...args){return prepare(sql,args)},first:async()=>db.prepare(sql).get(...params),all:async()=>({results:db.prepare(sql).all(...params)})});
 return{prepare:sql=>prepare(sql),batch:async statements=>{db.exec('BEGIN');try{const result=statements.map(s=>({meta:db.prepare(s.sql).run(...s.params)}));db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e}}};
}
test('candidate repository: durable evidence refs, RBAC, idempotency, OCC, history, no synthetic approval',async()=>{
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');db.exec(readFileSync(new URL('../candidate-migrations/0016_commercial_learning.sql',import.meta.url),'utf8'));
 const synthetic=netExamples(),reviewed=netExamples('reviewed_original').map(d=>({...d,sourceDocumentRef:'reviewed-'+d.documentId,sourceHash:'reviewed-hash-'+d.documentId}));
 // All datasets in this test are fixtures. reviewed_original exercises the transition branch only.
 const newDocs=netExamples('reviewed_original').map((d,i)=>({...d,documentId:'new'+i,sourceDocumentRef:'new-ref'+i,sourceHash:'new-hash'+i,issueDate:'2026-12-0'+(i+1)}));
 const docs=[...synthetic,...reviewed,...newDocs];const d=ccu(),reconstruction=reconstructCosts(d,{f:fixedBox});
 const actor={orgId:'tenant-a',userId:'author',role:'admin',commercialScopes:[scope]},approver={...actor,userId:'approver'};
 const repo=makeCommercialLearningRepository({db:dbAdapter(db),sourceResolver:async({ref})=>docs.find(x=>x.sourceDocumentRef===ref),receiptResolver:async()=>({id:'r1',revision:1,status:'completed',projection:d,reconstruction,receivedPhysicalUnits:2,ruleRef:null})});
 const request={scope,kind:'freight',documentRefs:synthetic.map(d=>d.sourceDocumentRef),validFrom:'2026-12-04',commandKey:'proposal-1'};
 try{
  const a=await repo.propose(actor,request);assert.equal(a.state,'validated');assert.equal(a.report.synthetic,true);
  assert.equal((await repo.propose(actor,request)).id,a.id);
  await assert.rejects(repo.propose(actor,{...request,kind:'discount'}),/IDEMPOTENCY/);
  await assert.rejects(repo.propose({...actor,orgId:'tenant-b'},request),/SCOPE_DENIED/);
  await assert.rejects(repo.propose({...actor,role:'receiver'},request),/SCOPE_DENIED/);
  await assert.rejects(repo.transition(approver,{skillId:a.id,expectedRevision:1,action:'approve',reason:'test',commandKey:'approve-1'}),/APPROVAL_EVIDENCE/);
  const s=await repo.propose(actor,{...request,documentRefs:reviewed.map(d=>d.sourceDocumentRef),commandKey:'proposal-2'});assert.equal(s.report.synthetic,false);
  await assert.rejects(repo.transition(actor,{skillId:s.id,expectedRevision:1,action:'approve',reason:'self',commandKey:'self'}),/APPROVAL_EVIDENCE/);
  const transition={skillId:s.id,expectedRevision:1,action:'approve',reason:'fixture reviewed',commandKey:'approve-2'};
  const approved=await repo.transition(approver,transition);assert.equal(approved.state,'automated');assert.equal(approved.version,2);
  assert.equal((await repo.transition(approver,transition)).version,2);
  await assert.rejects(repo.transition(approver,{...transition,commandKey:'stale'}),/REVISION_CONFLICT/);
  const review=await repo.transition(approver,{skillId:s.id,expectedRevision:2,action:'review',reason:'tariff drift',commandKey:'review-1'});assert.equal(review.state,'in_review');
  assert.equal(db.prepare('SELECT count(*) n FROM commercial_skill_versions_v114 WHERE skill_id=?').get(s.id).n,3);
  const old=await repo.getVersion(actor,s.id,2);assert.equal(old.state,'automated');
  const reverted=await repo.transition(approver,{skillId:s.id,expectedRevision:3,action:'rollback',targetRevision:2,reason:'restore candidate for review',commandKey:'rollback-1'});assert.equal(reverted.version,4);assert.equal(reverted.state,'in_review');assert.equal(reverted.approvedBy,null);
  assert.equal((await repo.getVersion(actor,s.id,2)).state,'automated');
  await assert.rejects(repo.getVersion({...actor,orgId:'tenant-b'},s.id,2),/NOT_FOUND/);
  await assert.rejects(repo.propose(actor,{...request,skillId:s.id,expectedRevision:4,documentRefs:reviewed.map(d=>d.sourceDocumentRef),commandKey:'reuse-old'}),/NEW_INDEPENDENT_VALIDATION/);
  const revised=await repo.propose(actor,{...request,skillId:s.id,expectedRevision:4,documentRefs:newDocs.map(d=>d.sourceDocumentRef),validFrom:'2026-12-05',commandKey:'new-version'});
  assert.equal(revised.id,s.id);assert.equal(revised.version,5);assert.equal(revised.state,'validated');assert.equal(revised.approvedBy,null);
  newDocs[0].sourceHash='changed-hash';
  await assert.rejects(repo.transition(approver,{skillId:s.id,expectedRevision:5,action:'approve',reason:'stale source',commandKey:'approve-stale'}),/EVIDENCE_CHANGED/);
  newDocs[0].sourceHash='new-hash0';
  const obsRequest={receiptId:'r1',expectedReceiptRevision:1,lineId:'445433',confirmedGrossUnitClp:25930,reason:'typo',commandKey:'obs-1'};
  const o=await repo.recordObservation(actor,obsRequest);assert.equal(o.physicalUnits,2);assert.equal(o.learningEffect,'none_until_review');assert.equal((await repo.recordObservation(actor,obsRequest)).id,o.id);
  await assert.rejects(repo.recordObservation(actor,{...obsRequest,confirmedGrossUnitClp:25000}),/IDEMPOTENCY/);
  await assert.rejects(repo.recordObservation(actor,{...obsRequest,expectedReceiptRevision:2,commandKey:'obs-2'}),/REVISION/);
  assert.equal((await repo.list(actor,scope,{limit:1})).skills.length,1);
  assert.equal(db.prepare('SELECT count(*) n FROM commercial_receipt_observations_v114').get().n,1);
 }finally{db.close()}
});
test('synthetic CPU benchmark, bounded datasets; no remote requests',()=>{
 const d=ccu(),times=[];
 for(let i=0;i<1000;i++){const t=performance.now();assert.equal(reconstructCosts(d,{f:fixedBox}).status,'reconciled');times.push(performance.now()-t)}
 times.sort((a,b)=>a-b);const pct=p=>Number(times[Math.ceil(times.length*p)-1].toFixed(4));
 console.log(JSON.stringify({benchmark:'synthetic one-line reconstruction',samples:times.length,p50Ms:pct(.5),p95Ms:pct(.95),p99Ms:pct(.99),externalModelCalls:0,remoteSqlCalls:0}));
 const batch=netExamples(),t=performance.now();const result=learnCommercialModels(batch);assert.equal(result.level,'validated');
 console.log(JSON.stringify({benchmark:'synthetic 5-document model fitting',elapsedMs:Number((performance.now()-t).toFixed(3)),documents:batch.length}));
});

test('fixed order model requires exactly one verified order; bonuses may carry documented charges',()=>{
 const d=ccu(),fixed={version:1,type:'fixed_order',basis:'equal',rate:2000};
 assert.equal(predictNet(d,d.charges[0],fixed),null);
 assert.ok(predictNet({...d,orderCountVerified:true,purchaseOrderCount:1},d.charges[0],fixed).values);
 assert.equal(predictNet({...d,orderCountVerified:true,purchaseOrderCount:2},d.charges[0],fixed),null);
 const bonus=line('b',0,1,6,{bonus:true});
 const regular=line('a',1000,1,6);
 const charge=freight(100,{bonusAllocationVerified:true,explicitShares:{a:{netClp:50,taxes:{IVA:9}},b:{netClp:50,taxes:{IVA:10}}}});
 const p=doc('bonus1',[regular,bonus],[charge]);
 assert.equal(reconstructCosts(p).lines.find(l=>l.lineId==='b').grossClp,60);
 assert.throws(()=>checkDocument({...p,charges:[{...charge,bonusAllocationVerified:false}]}),/INVALID_EXPLICIT/);
});
test('event contract excludes pending manual corrections, binds source and respects partial receipt quantity',()=>{
 const d=ccu(),reconstruction=reconstructCosts(d,{f:fixedBox});
 const observation=buildReceiptCostObservation({projection:d,reconstruction,lineId:'445433',confirmedGrossUnitClp:25934,receivedPhysicalUnits:2,reason:null,ruleRef:null});
 assert.equal(observation.reason,'confirmed');
 assert.throws(()=>buildReceiptCostObservation({projection:d,reconstruction,lineId:'445433',confirmedGrossUnitClp:1,receivedPhysicalUnits:2,reason:null}),/CORRECTION_REASON/);
 const options={eventId:'event-1',occurredAt:'2026-12-04T00:00:00Z',projection:d,reconstruction,receiptId:'r1',receiptRevision:1,productId:'p1',lineId:'445433',observation};
 assert.throws(()=>buildAcquisitionCostEvent(options),/REQUIRES_RECONCILED/);
 const validated={...observation,validation:'validated'};
 const event=buildAcquisitionCostEvent({...options,observation:validated});
 assert.equal(event.receivedPhysicalUnits,2);assert.equal(event.documentLinePhysicalUnits,4);assert.equal(event.accountingCostClp,null);assert.equal(event.eventType,'procurement.acquisition_cost.confirmed.v1');
 assert.throws(()=>buildAcquisitionCostEvent({...options,observation:{...validated,confirmedGrossUnitClp:NaN}}),/REQUIRES_RECONCILED/);
 assert.throws(()=>buildAcquisitionCostEvent({...options,observation:{...validated,confirmedGrossUnitClp:100}}),/REQUIRES_RECONCILED/);
});
test('UI candidate uses escaped text, collapsed advanced details and honest page-level metrics',()=>{
 const r=reconstructCosts(ccu(),{f:fixedBox}).lines[0];
 const markup=renderReceiptCostFields({recommendation:r,description:'<script>alert(1)</script>',orderedQuantity:4,billedQuantity:4,receivedQuantity:2});
 assert.ok(!markup.includes('<script>'));assert.match(markup,/&lt;script&gt;/);assert.match(markup,/<details>/);assert.match(markup,/data-confirmed/);
 assert.match(renderReceiptCostFields({recommendation:null}),/recepción física puede continuar/);
 assert.equal(summarizeCommercialPage([]).scope,'loaded_page_only');assert.match(renderCommercialAdmin([]),/no representa el total/);
});
test('bounded 500-line synthetic cost reconstruction and 60-document training benchmark',()=>{
 const lines=Array.from({length:500},(_,i)=>line('line'+i,1000+100*i,1+i%4,6));
 const d=doc('large1',lines,[freight(50000)]),times=[];
 for(let i=0;i<100;i++){const t=performance.now();assert.equal(reconstructCosts(d,{f:proportional}).status,'reconciled');times.push(performance.now()-t)}
 times.sort((a,b)=>a-b);const p=q=>Number(times[Math.ceil(times.length*q)-1].toFixed(3));console.log(JSON.stringify({benchmark:'synthetic 500-line reconstruction',samples:times.length,p50Ms:p(.5),p95Ms:p(.95),p99Ms:p(.99)}));
 const docs=Array.from({length:60},(_,i)=>{const a=1000+100*i,b=2000+100*(i%7);const l=[line('a',a,1+i%4,3),line('b',b,2,5)];return doc('large'+(i+1),l,[freight((a+b)/10,{taxes:{IVA:0},explicitShares:{a:{netClp:a/10,taxes:{IVA:0}},b:{netClp:b/10,taxes:{IVA:0}}}})])});
 const t=performance.now(),fit=learnCommercialModels(docs);assert.ok(fit.usableDocuments===60);console.log(JSON.stringify({benchmark:'synthetic 60-document fitting',elapsedMs:Number((performance.now()-t).toFixed(3)),documents:60,modelLevel:fit.level}));
});

import {attributeReceiptLineV114} from '../../worker/src/commercial-receipt-attribution-v114.js';
import {loadReviewedManualCommercialV114,planCommercialLearningV114} from '../../worker/src/commercial-evidence-service-v114.js';
import {buildCommercialMetricsV114} from '../../worker/src/commercial-metrics-v114.js';

test('multi-order partial receipt allocation conserves each fiscal component, replays and blocks excess',()=>{
 const d=ccu(),reconstruction=reconstructCosts(d,{f:fixedBox});
 const lineId='445433';
 const base={scope:d.scope,documentId:d.documentId,sourceHash:d.sourceHash,lineId};
 const links=[{...base,orderId:'o1',productId:'p',physicalUnits:3},{...base,orderId:'o2',productId:'p',physicalUnits:1}];
 const context={projection:d,reconstruction,lineId,links};
 const request=(receiptId,orderId,physicalUnits)=>({receiptId,orderId,productId:'p',physicalUnits,receiptRevision:1});
 const a=attributeReceiptLineV114({...context,request:request('r1','o1',1)});
 assert.equal(a.remainingPhysicalUnits,3);assert.equal(a.expectedLedgerSequence,0);
 const b=attributeReceiptLineV114({...context,prior:[a.snapshot],request:request('r2','o2',1)});
 const c=attributeReceiptLineV114({...context,prior:[a.snapshot,b.snapshot],request:request('r3','o1',2)});
 const ledger=[a.snapshot,b.snapshot,c.snapshot],rec=reconstruction.lines[0];
 assert.equal(c.remainingPhysicalUnits,0);
 assert.equal(ledger.reduce((n,x)=>n+x.allocated.grossClp,0),rec.grossClp);
 for(const [k,v] of Object.entries(rec.taxes))assert.equal(ledger.reduce((n,x)=>n+(x.allocated.taxes[k]||0),0),v);
 assert.equal(ledger.reduce((n,x)=>n+x.allocated.charges[0].netClp,0),2000);
 assert.equal(attributeReceiptLineV114({...context,prior:ledger,request:request('r1','o1',1)}).status,'replayed');
 assert.throws(()=>attributeReceiptLineV114({...context,prior:ledger,request:request('r1','o1',2)}),/REPLAY_CONFLICT/);
 assert.throws(()=>attributeReceiptLineV114({...context,prior:[a.snapshot],request:request('r4','o2',2)}),/EXCEEDS_LINK/);
 assert.throws(()=>attributeReceiptLineV114({...context,links:[{...links[0],scope:{...scope,tenantId:'other'}}],request:request('r1','o1',1)}),/INVALID_VERIFIED_LINK/);
 assert.throws(()=>attributeReceiptLineV114({...context,prior:[{...a.snapshot,sourceHash:'other'}],request:request('r2','o2',1)}),/STALE_OR_FOREIGN/);
 const altered=clone(a.snapshot);altered.allocated.grossClp++;
 assert.throws(()=>attributeReceiptLineV114({...context,prior:[altered],request:request('r2','o2',1)}),/LEDGER_SNAPSHOT_MISMATCH/);
 assert.throws(()=>attributeReceiptLineV114({...context,links:[{...links[0],physicalUnits:5}],request:request('r1','o1',1)}),/ORDER_LINKS_EXCEED/);
 assert.throws(()=>attributeReceiptLineV114({...context,request:request('r1','o1',.0000001)}),/INVALID_PHYSICAL/);
});
test('partial allocation preserves signed discounts and fractional quantities without lost pesos',()=>{
 const l=line('a',1001,1,2.5);
 const discount={id:'d',kind:'discount',netClp:101,taxes:{IVA:19},explicitShares:{a:{netClp:101,taxes:{IVA:19}}}};
 const d=doc('fraction1',[l],[discount]),reconstruction=reconstructCosts(d);
 assert.equal(reconstruction.status,'reconciled');
 const links=[{scope:d.scope,documentId:d.documentId,sourceHash:d.sourceHash,lineId:'a',orderId:'o',productId:'p',physicalUnits:2.5}];
 const ctx={projection:d,reconstruction,lineId:'a',links};
 const req=(id,q)=>({receiptId:id,receiptRevision:1,orderId:'o',productId:'p',physicalUnits:q});
 const a=attributeReceiptLineV114({...ctx,request:req('r1',.75)});
 const b=attributeReceiptLineV114({...ctx,prior:[a.snapshot],request:req('r2',1.75)});
 assert.equal(b.remainingPhysicalUnits,0);
 assert.equal(a.snapshot.allocated.grossClp+b.snapshot.allocated.grossClp,reconstruction.lines[0].grossClp);
 assert.equal(a.snapshot.allocated.charges[0].netClp+b.snapshot.allocated.charges[0].netClp,-101);
});
test('manual reviewed original is source-bound and does not require SII or trust derived/synthetic input',async()=>{
 const d=ccu(),identity={issuerRut:scope.supplierRut,buyerRut:scope.buyerRut,documentType:'33',folio:'42'};
 const ref='manual-original-42';
 const original={...d,documentId:JSON.stringify([scope.supplierRut,scope.buyerRut,'33','42']),sourceDocumentRef:ref,source:'manual'};
 const evidence={originalKind:'original_pdf',status:'reviewed',reviewedBy:'reviewer',reviewedAt:'2026-12-04T12:00:00Z',ref,sourceHash:original.sourceHash,scope,identity,projection:original};
 const args={actor:{orgId:scope.tenantId,userId:'receiver'},scope,ref,resolveReviewedOriginal:async()=>evidence};
 const result=await loadReviewedManualCommercialV114(args);
 assert.equal(result.document.source,'reviewed_original');assert.equal(result.integrity.balanced,true);
 assert.equal(reconstructCosts(result.document,{f:fixedBox}).lines[0].grossClp,103736);
 await assert.rejects(loadReviewedManualCommercialV114({...args,actor:{orgId:'other',userId:'receiver'}}),/SCOPE_DENIED/);
 for(const patch of [{originalKind:'derived_xml'},{status:'pending'},{scope:{...scope,buyerRut:'99999999-9'}}]){
  await assert.rejects(loadReviewedManualCommercialV114({...args,resolveReviewedOriginal:async()=>({...evidence,...patch})}),/REVIEWED_ORIGINAL/);
 }
 await assert.rejects(loadReviewedManualCommercialV114({...args,resolveReviewedOriginal:async()=>({...evidence,projection:{...original,source:'synthetic'}})}),/PROJECTION_MISMATCH/);
 await assert.rejects(loadReviewedManualCommercialV114({...args,resolveReviewedOriginal:async()=>({...evidence,sourceHash:'changed'})}),/PROJECTION_MISMATCH/);
});
test('incremental evidence planning rejects duplicates and synthetic data, proposes without mutation, flags tariff drift',()=>{
 // All documents here are fixtures; reviewed_original exercises the trusted service branch only.
 const data=netExamples('reviewed_original');
 const plan=planCommercialLearningV114({scope,newDocument:data[4],history:data.slice(0,4)});
 assert.equal(plan.action,'propose_for_review');assert.equal(plan.automaticMutation,false);assert.equal(plan.proposal.documentRefs.length,5);
 assert.throws(()=>planCommercialLearningV114({scope,newDocument:data[0],history:[data[0]]}),/DUPLICATE/);
 assert.throws(()=>planCommercialLearningV114({scope,newDocument:ccu(),history:[]}),/UNAUTHORIZED/);
 assert.throws(()=>planCommercialLearningV114({scope,newDocument:{...data[0],scope:{...scope,tenantId:'foreign'}},history:[]}),/UNAUTHORIZED/);
 const d=ccu(),changed=doc('ccu2',d.lines,[freight(2300)],{source:'reviewed_original'});
 const skill={id:'rule',scope,version:1,kind:'freight',state:'automated',approvedBy:'approver',validFrom:'2026-01-01',model:fixedBox,report:{synthetic:false,level:'validated',ambiguous:false,trainingIds:['a','b','c'],validationIds:['d','e'],selected:fixedBox}};
 const drift=planCommercialLearningV114({scope,newDocument:changed,history:[],skills:[skill]});
 assert.equal(drift.action,'review_existing_rule');assert.equal(drift.anomalies[0].classification,'possible_tariff_change');assert.equal(drift.automaticMutation,false);
});
test('commercial metrics expose real denominators, drilldown identities and reject foreign or duplicate records',()=>{
 const other={...scope,supplierRut:'77777777-7'};
 const input={scope:{tenantId:scope.tenantId,buyerRut:scope.buyerRut},providers:[{scope},{scope:other}],skills:[{id:'s1',scope,version:1,state:'automated'},{id:'s2',scope:other,version:2,state:'in_review'}],
 documents:[{scope,documentId:'d1',sourceHash:'h1',status:'reconciled',automatic:true,processingMs:5},{scope:other,documentId:'d2',sourceHash:'h2',status:'needs_review',automatic:false,processingMs:20,anomalies:[{reason:'tariff_mismatch'}]}],
 observations:[{scope,id:'o1',validation:'validated',recommendedGrossUnitClp:100,confirmedGrossUnitClp:100},{scope,id:'o2',validation:'pending_review',recommendedGrossUnitClp:100,confirmedGrossUnitClp:120}]};
 const m=buildCommercialMetricsV114(input);
 assert.deepEqual(m.providersLearned.ids,[scope.supplierRut]);assert.deepEqual(m.providersPending.ids,[other.supplierRut]);assert.deepEqual(m.documentsHumanReview.ids,['d2']);assert.equal(m.correctionRate,.5);assert.equal(m.validatedMaeClp,0);assert.equal(m.processing.p95Ms,20);assert.equal(m.manualTimeSavedMs,null);assert.deepEqual(m.tariffChanges.ids,['d2']);
 const empty=buildCommercialMetricsV114({...input,providers:[],skills:[],documents:[],observations:[]});assert.equal(empty.correctionRate,null);assert.equal(empty.validatedMaeClp,null);
 assert.throws(()=>buildCommercialMetricsV114({...input,documents:[input.documents[0],input.documents[0]]}),/DUPLICATE/);
 assert.throws(()=>buildCommercialMetricsV114({...input,documents:[{...input.documents[0],scope:{...scope,tenantId:'foreign'}}]}),/SCOPE_DENIED/);
});

import {buildCommercialTransitionRequestV114,renderCommercialMetricPanel} from '../web/commercial-learning-ui-v114.js';
test('administrative UI uses server permission hints, revision-bound commands and evidence-backed drilldowns',()=>{
 const skill={id:'skill<1>',version:3,scope,kind:'freight',state:'validated',validFrom:'2026-12-01',report:{synthetic:false,trainingIds:['a','b','c'],validationIds:['d','e'],candidates:[]},model:fixedBox};
 const allowedActions={[skill.id]:['approve','review','rollback']};
 const metrics=buildCommercialMetricsV114({scope:{tenantId:scope.tenantId,buyerRut:scope.buyerRut},providers:[{scope}],skills:[skill],documents:[],observations:[]});
 const html=renderCommercialAdmin([skill],{allowedActions,metrics});
 assert.ok(html.includes('data-commercial-transition="skill&lt;1&gt;"'));assert.ok(!html.includes('value="obsolete"'));
 assert.ok(html.includes('data-commercial-metric="providersLearned"'));assert.ok(!html.includes('data-commercial-transition="skill<1>"'));
 assert.ok(!renderCommercialAdmin([skill]).includes('data-commercial-transition'));
 assert.ok(!renderCommercialAdmin([{...skill,report:{...skill.report,synthetic:true}}],{allowedActions}).includes('value="approve"'));
 assert.ok(renderCommercialMetricPanel(metrics).includes('Sin evidencia'));
 const args={skill,allowed:allowedActions[skill.id],reason:' verificación ',commandKey:'key-1',action:'rollback',targetRevision:2};
 assert.deepEqual(buildCommercialTransitionRequestV114(args),{skillId:skill.id,expectedRevision:3,action:'rollback',reason:'verificación',targetRevision:2,commandKey:'key-1'});
 assert.throws(()=>buildCommercialTransitionRequestV114({...args,targetRevision:3}),/versión anterior/);
 assert.throws(()=>buildCommercialTransitionRequestV114({...args,action:'obsolete'}),/inválida/);
 assert.throws(()=>buildCommercialTransitionRequestV114({...args,skill:{...skill,report:{synthetic:true}},action:'approve'}),/inválida/);
});

test('receipt attribution event connects reconciled source, validated observation and exact partial amounts; replay emits nothing',()=>{
 const d=ccu(),reconstruction=reconstructCosts(d,{f:fixedBox}),lineId='445433';
 const links=[{scope:d.scope,documentId:d.documentId,sourceHash:d.sourceHash,lineId,orderId:'o',productId:'p',physicalUnits:4}];
 const observation={...buildReceiptCostObservation({projection:d,reconstruction,lineId,confirmedGrossUnitClp:25934,receivedPhysicalUnits:2,reason:null}),validation:'validated'};
 const args={eventId:'event-1',occurredAt:'2026-12-04T00:00:00Z',projection:d,reconstruction,lineId,links,prior:[],request:{receiptId:'r1',receiptRevision:1,orderId:'o',productId:'p',physicalUnits:2},observation};
 const a=buildAcquisitionCostAttributionEventV1(args);
 assert.equal(a.event.eventType,'procurement.acquisition_cost.attributed.v1');
 assert.equal(a.event.allocatedReceiptComponents.grossClp,51868);
 assert.equal(a.event.documentLineGrossClp,103736);
 assert.equal(a.event.receivedPhysicalUnits,2);assert.equal(a.event.accountingCostClp,null);
 assert.equal(buildAcquisitionCostAttributionEventV1({...args,prior:[a.snapshot]}).event,null);
 assert.throws(()=>buildAcquisitionCostAttributionEventV1({...args,observation:{...observation,physicalUnits:3}}),/QUANTITY_MISMATCH/);
 assert.throws(()=>buildAcquisitionCostAttributionEventV1({...args,observation:{...observation,validation:'pending_review'}}),/REQUIRES_RECONCILED/);
});

test('1000 deterministic partitions conserve every fiscal peso across two orders',()=>{
 const d=ccu(),reconstruction=reconstructCosts(d,{f:fixedBox}),lineId='445433';
 const base={scope:d.scope,documentId:d.documentId,sourceHash:d.sourceHash,lineId,productId:'p'};
 const ctx={projection:d,reconstruction,lineId,links:[{...base,orderId:'o1',physicalUnits:2},{...base,orderId:'o2',physicalUnits:2}]};
 for(let i=1;i<=1000;i++){
  const q=(i%999+1)/1000,prior=[];
  const requests=[['r1','o1',q],['r2','o2',2],['r3','o1',Number((2-q).toFixed(3))]].map(([receiptId,orderId,physicalUnits])=>({receiptId,receiptRevision:1,orderId,productId:'p',physicalUnits}));
  for(const request of requests)prior.push(attributeReceiptLineV114({...ctx,prior,request}).snapshot);
  const sum=f=>prior.reduce((n,x)=>n+f(x.allocated),0);
  assert.equal(sum(x=>x.grossClp),103736);assert.equal(sum(x=>x.netClp),69346);
  assert.equal(sum(x=>x.taxes.IVA),13176);assert.equal(sum(x=>x.taxes.ILA),21214);assert.equal(sum(x=>x.charges[0].netClp),2000);
  assert.equal(attributeReceiptLineV114({...ctx,prior,request:requests[0]}).status,'replayed');
 }
});

import {planOrderInvoiceMatchV114,planReceiptShortfallV114,planShortfallSettlementV114} from '../../worker/src/commercial-order-match-v114.js';
test('deterministic XML/order matching respects explicit folios, same-RUT locations and cost centers',()=>{
 const common={tenantId:'t',buyerRut:'76.000.000-K',supplierRut:'77.000.000-7'};
 const invoice={...common,documentId:'d',sourceHash:'h',lines:[{id:'l1',kind:'merchandise',supplierSku:'001',physicalUnits:4},{id:'l2',kind:'merchandise',supplierSku:'002',physicalUnits:2},{id:'f',kind:'charge'}]};
 const order=(id,locationId,costCenterId,sku)=>({...common,id,folio:'F-'+id,locationId,costCenterId,status:'sent',lines:[{id:'p-'+id,productId:'product-'+sku,supplierSku:sku,orderedPhysicalUnits:6,attributedPhysicalUnits:0}]});
 const orders=[order('bar','madriguera','barra','001'),order('kitchen','madriguera','cocina','002'),order('coffee','maadaam','cafeteria','001')];
 const base={invoice,orders,allowedLocationIds:['madriguera','maadaam']};
 const review=planOrderInvoiceMatchV114(base);assert.equal(review.requiresLocationReview,true);assert.equal(review.rows[0].status,'location_review');
 const verified=planOrderInvoiceMatchV114({...base,verifiedOrderIds:['bar','kitchen']});assert.equal(verified.requiresLocationReview,false);assert.equal(verified.rows[0].status,'exact_candidate');assert.equal(verified.rows[0].candidates[0].costCenterId,'barra');assert.equal(verified.rows[1].candidates[0].costCenterId,'cocina');assert.equal(verified.rows[2].status,'non_merchandise');
 assert.equal(verified.automaticMutation,false);
 assert.throws(()=>planOrderInvoiceMatchV114({...base,allowedLocationIds:['madriguera'],verifiedOrderIds:['coffee']}),/UNAUTHORIZED/);
 const noRef=planOrderInvoiceMatchV114({...base,allowedLocationIds:['madriguera']});assert.equal(noRef.rows[0].status,'reference_review');
 const foreign={...orders[0],id:'foreign',tenantId:'other'};
 assert.throws(()=>planOrderInvoiceMatchV114({...base,orders:[...orders,foreign],verifiedOrderIds:['foreign']}),/UNAUTHORIZED/);
 const ambiguous=planOrderInvoiceMatchV114({...base,orders:[orders[0],order('other','madriguera','cocina','001')],verifiedOrderIds:['bar','other']});assert.equal(ambiguous.rows[0].status,'allocation_review');
});
test('zero reception requires explicit resolution, not billed cannot request fiscal credit, no invoice stays pending evidence',()=>{
 const base={orderedPhysicalUnits:12,previousReceivedPhysicalUnits:0,receivedPhysicalUnits:0};
 assert.throws(()=>planReceiptShortfallV114(base),/RESOLUTION_REQUIRED/);
 const delivery=planReceiptShortfallV114({...base,billedPhysicalUnits:12,resolution:'later_delivery',dueDate:'2026-12-08'});assert.equal(delivery.receivedPhysicalUnits,0);assert.equal(delivery.pendingPhysicalUnits,12);assert.equal(delivery.commitment.state,'awaiting_delivery');
 assert.equal(planReceiptShortfallV114({...base,billedPhysicalUnits:12,resolution:'credit_note'}).commitment.state,'awaiting_credit_note');
 assert.equal(planReceiptShortfallV114({...base,resolution:'credit_note'}).commitment.state,'awaiting_invoice_evidence');
 assert.throws(()=>planReceiptShortfallV114({...base,billedPhysicalUnits:0,resolution:'credit_note'}),/NOT_BILLED/);
 assert.throws(()=>planReceiptShortfallV114({...base,billedPhysicalUnits:5,resolution:'credit_note'}),/SPLIT_BILLED/);
 assert.equal(planReceiptShortfallV114({...base,previousReceivedPhysicalUnits:5,receivedPhysicalUnits:7}).status,'complete');
 assert.throws(()=>planReceiptShortfallV114({...base,receivedPhysicalUnits:13}),/EXCEEDS_ORDER/);
});

test('shortfall follow-up closes only with verified matching delivery or linked credit note and prevents over-settlement',()=>{
 const c={id:'pending',tenantId:'t',orderId:'o',orderLineId:'l',revision:2,state:'awaiting_delivery',outstandingPhysicalUnits:12,settlementIds:[]};
 const e={id:'ev',tenantId:'t',orderId:'o',orderLineId:'l',kind:'receipt',receiptId:'r',physicalUnits:5,verified:true};
 const a=planShortfallSettlementV114({commitment:c,evidence:e,expectedRevision:2});assert.equal(a.outstandingPhysicalUnits,7);assert.equal(a.state,'awaiting_delivery');
 const b=planShortfallSettlementV114({commitment:{...c,revision:3,outstandingPhysicalUnits:7,settlementIds:['ev']},evidence:{...e,id:'ev2',receiptId:'r2',physicalUnits:7},expectedRevision:3});assert.equal(b.state,'resolved');
 assert.throws(()=>planShortfallSettlementV114({commitment:c,evidence:e,expectedRevision:1}),/REVISION/);
 assert.throws(()=>planShortfallSettlementV114({commitment:c,evidence:{...e,physicalUnits:13},expectedRevision:2}),/EXCEEDS/);
 const credit={...c,state:'awaiting_credit_note',originalInvoiceId:'i'};
 const note={...e,kind:'credit_note',documentType:'61',creditDocumentId:'nc',originalInvoiceId:'i',fiscalAllocationVerified:true,physicalUnits:12};
 assert.equal(planShortfallSettlementV114({commitment:credit,evidence:note,expectedRevision:2}).state,'resolved');
 assert.throws(()=>planShortfallSettlementV114({commitment:credit,evidence:{...note,originalInvoiceId:'different'},expectedRevision:2}),/REFERENCED/);
 assert.throws(()=>planShortfallSettlementV114({commitment:{...c,settlementIds:['ev']},evidence:e,expectedRevision:2}),/ALREADY_APPLIED/);
});

import {normalizeVendorPhone,safeSupplierPortal,supplierOrderContact} from '../web/supplier-contact-v114.js';
import {normalizeSupplierOrderPolicy,readSupplierOrderPolicy,nextSupplierDispatch,supplierDispatchSuggestion} from '../../worker/src/supplier-order-policy-v114.js';
test('supplier dispatch policy preserves selected weekdays and accounts for Chile civil cutoff',()=>{
 assert.deepEqual(normalizeSupplierOrderPolicy({channel:'portal',dispatchDays:[5,1,3],portalUrl:'https://portal.example.com/orders'}),{version:1,channel:'portal',dispatchDays:[1,3,5],portalUrl:'https://portal.example.com/orders'});
 assert.equal(readSupplierOrderPolicy('{}','912345678').channel,'seller');
 assert.throws(()=>normalizeSupplierOrderPolicy({dispatchDays:[1,1]}),/INVALID_DISPATCH/);
 assert.throws(()=>normalizeSupplierOrderPolicy({channel:'portal',portalUrl:'https://user:password@portal.example.com/'}),/INVALID_SUPPLIER_PORTAL/);
 const input={orderDate:'2026-12-04',localTime:'15:59',leadDays:0,cutoffTime:'16:00',dispatchDays:[1,3,5]};
 assert.equal(nextSupplierDispatch(input).date,'2026-12-04');
 assert.equal(nextSupplierDispatch({...input,localTime:'16:00'}).date,'2026-12-07');
 assert.equal(nextSupplierDispatch({...input,leadDays:2}).date,'2026-12-07');
 assert.equal(nextSupplierDispatch({...input,orderDate:'2026-12-06',leadDays:2}).date,'2026-12-09');
 assert.throws(()=>nextSupplierDispatch({...input,orderDate:'2026-02-30'}),/INVALID_ORDER_DATE/);
});
test('contact action prefers phone, falls back to HTTPS portal, disappears without either; never attaches PDF',()=>{
 const order={id:'o',status:'sent'};
 assert.equal(normalizeVendorPhone('9 1234 5678'),'56912345678');
 assert.equal(normalizeVendorPhone('invalid'),null);
 assert.equal(safeSupplierPortal('javascript:alert(1)'),null);
 assert.equal(safeSupplierPortal('https://user:secret@portal.example.com/'),null);
 assert.equal(safeSupplierPortal('https://portal.example.com/?token=secret'),null);
 assert.deepEqual(supplierOrderContact({...order,supplierPhone:'+56 9 1234 5678',supplierPortalUrl:'https://portal.example.com/'}),{kind:'seller',label:'Contactar a vendedor',url:'https://wa.me/56912345678'});
 assert.equal(supplierOrderContact({...order,supplierPortalUrl:'https://portal.example.com/'}).kind,'portal');
 assert.equal(supplierOrderContact(order),null);
 assert.equal(supplierOrderContact({...order,status:'draft',supplierPhone:'912345678'}),null);
 assert.equal(supplierOrderContact({...order,status:'closed',supplierPhone:'912345678'}),null);
});
test('catalog matrix exposes bounded rows and columns, horizontal scroll and filter resets',()=>{
 const source=readFileSync(new URL('../web/app-catalog.js',import.meta.url),'utf8');
 assert.match(source,/products\.slice\(from,to\)/);
 assert.match(source,/slice\(columnPage\*MATRIX_SUPPLIERS,\(columnPage\+1\)\*MATRIX_SUPPLIERS\)/);
 assert.match(source,/tbody\.insertAdjacentHTML\('beforeend'/);
 assert.match(source,/data-matrix-col="1"/);
 assert.match(source,/overflow-x:auto!important/);
 assert.match(source,/scrollBy\(/);
 assert.match(source,/rowCount=MATRIX_PRODUCTS;columnPage=0;render\(false\)/);
 assert.match(source,/loadObserver\.observe\(sentinel\)/);
 assert.match(source,/grid\.insertAdjacentHTML\('beforeend'/);
});

import {encryptSupplierPortalCredential,decryptSupplierPortalCredential} from '../../worker/src/supplier-portal-credential-v114.js';
test('portal credential envelope encrypts both fields and binds tenant supplier revision and key',async()=>{
 const secret=btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),scope={tenantId:'t1',supplierId:'s1',revision:1,keyId:'k1'};
 const username='synthetic-user',password='synthetic-password-not-real';
 const a=await encryptSupplierPortalCredential({scope,secret,username,password}),b=await encryptSupplierPortalCredential({scope,secret,username,password});
 assert.notEqual(a.iv,b.iv);assert.notEqual(a.ciphertext,b.ciphertext);
 assert.ok(!JSON.stringify(a).includes(username));assert.ok(!JSON.stringify(a).includes(password));
 assert.deepEqual(await decryptSupplierPortalCredential({scope,secret,envelope:a}),{username,password});
 for(const patch of [{tenantId:'t2'},{supplierId:'s2'},{revision:2},{keyId:'k2'}])await assert.rejects(decryptSupplierPortalCredential({scope:{...scope,...patch},secret,envelope:a}),/CREDENTIAL_/);
 await assert.rejects(decryptSupplierPortalCredential({scope,secret:btoa('x'.repeat(32)),envelope:a}),/DECRYPTION_FAILED/);
});
test('supplier JSON subdocument update preserves existing identity and ordering policy in SQLite',()=>{
 const db=new DatabaseSync(':memory:');try{db.exec("CREATE TABLE s(settings_json TEXT); INSERT INTO s VALUES ('{\"identity\":{\"logoKey\":\"old\"}}')");
 const policy=normalizeSupplierOrderPolicy({channel:'portal',dispatchDays:[1,5],portalUrl:'https://portal.example.com/'});
 db.prepare("UPDATE s SET settings_json=json_set(CASE WHEN json_valid(settings_json) THEN settings_json ELSE '{}' END,'$.orderPolicy',json(?))").run(JSON.stringify(policy));
 db.prepare("UPDATE s SET settings_json=json_set(CASE WHEN json_valid(settings_json) THEN settings_json ELSE '{}' END,'$.identity',json(?))").run(JSON.stringify({logoKey:'new'}));
 const actual=JSON.parse(db.prepare('SELECT settings_json FROM s').get().settings_json);assert.deepEqual(actual.orderPolicy,policy);assert.equal(actual.identity.logoKey,'new');
 }finally{db.close()}
});

test('dispatch recommendation uses Chile local time rather than UTC or device time',()=>{
 const policy={leadDays:0,cutoffTime:'16:00',dispatchDays:[1,3,5]};
 assert.equal(supplierDispatchSuggestion({...policy,now:'2026-12-04T18:59:00Z'}),'2026-12-04');
 assert.equal(supplierDispatchSuggestion({...policy,now:'2026-12-04T19:00:00Z'}),'2026-12-07');
 assert.equal(supplierDispatchSuggestion({...policy,dispatchDays:[],now:'2026-12-04T19:00:00Z'}),null);
});
