import {learnCommercialModels,ENGINE_VERSION} from '../../../../worker/src/commercial-learning-v114.js';
import {buildReceiptCostObservation} from '../../../../worker/src/commercial-sii-adapter-v114.js';

// Candidate domain repository; not connected to a live route or runtime migration.
// actor, sourceResolver and receiptResolver MUST come from authenticated server domain services.
const dims=['brandId','locationId','contractId','distributionCenterId'];
const normalizeScope=s=>({tenantId:s.tenantId,buyerRut:s.buyerRut,supplierRut:s.supplierRut,...Object.fromEntries(dims.map(k=>[k,s[k]??null]))});
const canonical=x=>Array.isArray(x)?'['+x.map(canonical).join(',')+']':x&&typeof x==='object'?'{'+Object.entries(x).filter(([,v])=>v!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>JSON.stringify(k)+':'+canonical(v)).join(',')+'}':JSON.stringify(x);
const digest=async x=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical(x)))),b=>b.toString(16).padStart(2,'0')).join('');
const isDay=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
const bounded=(x,n=200)=>typeof x==='string'&&x.trim().length>0&&x.length<=n;
const management=new Set(['owner','admin']),receiving=new Set(['owner','admin','receiver','purchaser']);
const sameScope=(a,b)=>canonical(normalizeScope(a))===canonical(normalizeScope(b));
function assertScope(actor,scope,manage){
 if(!actor||!bounded(actor.userId)||!scope||actor.orgId!==scope.tenantId||![scope.tenantId,scope.buyerRut,scope.supplierRut].every(x=>bounded(x))||!(manage?management:receiving).has(actor.role)||!Array.isArray(actor.commercialScopes)||!actor.commercialScopes.some(g=>sameScope(g,scope)))throw Error('COMMERCIAL_SCOPE_DENIED');
}
function keyOf(actor,key){if(!bounded(key,100))throw Error('INVALID_IDEMPOTENCY_KEY');return actor.userId+':'+key}
const stamp=()=>new Date().toISOString();
function decode(row){if(!row)return null;return {id:row.skill_id,version:row.revision,scope:JSON.parse(row.scope_json),kind:row.kind,state:row.state,validFrom:row.valid_from,validTo:row.valid_to,model:row.model_json?JSON.parse(row.model_json):null,report:JSON.parse(row.report_json),createdBy:row.created_by,approvedBy:row.approved_by,createdAt:row.created_at,reason:row.reason}}
export function makeCommercialLearningRepository({db,sourceResolver,receiptResolver}){
 const get=(sql,...params)=>db.prepare(sql).bind(...params).first();
 const cmd=(sql,...params)=>db.prepare(sql).bind(...params);
 const versionReplay=async(actor,key,hash)=>{const row=await get('SELECT * FROM commercial_skill_versions_v114 WHERE tenant_id=? AND command_key=?',actor.orgId,key);if(!row)return null;if(row.request_hash!==hash)throw Error('IDEMPOTENCY_CONFLICT');assertScope(actor,JSON.parse(row.scope_json),true);return decode(row)};
 async function current(actor,id){
  const row=await get('SELECT v.* FROM commercial_skill_heads_v114 h JOIN commercial_skill_versions_v114 v ON v.tenant_id=h.tenant_id AND v.skill_id=h.skill_id AND v.revision=h.current_revision WHERE h.tenant_id=? AND h.skill_id=?',actor.orgId,id);
  if(!row)throw Error('SKILL_NOT_FOUND');assertScope(actor,JSON.parse(row.scope_json),true);return row;
 }
 async function propose(actor,{scope,kind,documentRefs,validFrom,validTo=null,commandKey,skillId=null,expectedRevision=null}){
  assertScope(actor,scope,true);
  if((skillId!==null&&(!bounded(skillId)||!Number.isInteger(expectedRevision)||expectedRevision<1))||(skillId===null&&expectedRevision!==null)||!Array.isArray(documentRefs)||!documentRefs.length||documentRefs.length>60||new Set(documentRefs).size!==documentRefs.length||documentRefs.some(x=>!bounded(x))||!isDay(validFrom)||(validTo!=null&&(!isDay(validTo)||validTo<=validFrom)))throw Error('INVALID_PROPOSAL');
  const normalized=normalizeScope(scope),key=keyOf(actor,commandKey),hash=await digest({action:'propose',scope:normalized,kind,documentRefs:[...documentRefs].sort(),validFrom,validTo,skillId,expectedRevision}),prior=await versionReplay(actor,key,hash);
  if(prior)return prior;
  const previous=skillId?await current(actor,skillId):null;
  if(previous&&(previous.revision!==expectedRevision||!['in_review','obsolete'].includes(previous.state)||previous.scope_json!==canonical(normalized)||previous.kind!==kind||validFrom<previous.valid_from))throw Error('REVISION_OR_SCOPE_CONFLICT');
  const documents=[];
  for(const ref of documentRefs){const doc=await sourceResolver({actor,scope:normalized,ref});if(!doc||!sameScope(doc.scope,normalized)||doc.sourceDocumentRef!==ref||!bounded(doc.sourceHash)||!['SII','reviewed_original','synthetic'].includes(doc.source))throw Error('UNAUTHORIZED_EVIDENCE');documents.push(doc)}
  const report=learnCommercialModels(documents,kind);
  if(!['inferred','validated'].includes(report.level))throw Error('INSUFFICIENT_EVIDENCE');
  // Synthetic evidence is permanently disqualified from operational automation.
  report.synthetic=documents.some(d=>d.source==='synthetic');
  if(previous&&report.level==='validated'){
   const ids=report.validationIds,old=(await cmd('SELECT document_identity FROM commercial_skill_evidence_v114 WHERE tenant_id=? AND skill_id=? AND document_identity IN ('+ids.map(()=>'?').join(',')+') LIMIT 1',actor.orgId,skillId,...ids).all()).results||[];
   if(old.length)throw Error('NEW_INDEPENDENT_VALIDATION_REQUIRED');
  }
  const id=skillId||crypto.randomUUID(),version=previous?previous.revision+1:1,at=stamp(),model=report.selected?canonical(report.selected):null,scopeJson=canonical(normalized);
  const statements=[];
  if(!previous)statements.push(cmd('INSERT INTO commercial_skill_heads_v114(tenant_id,skill_id,current_revision) VALUES(?,?,1)',actor.orgId,id));
  statements.push(cmd('INSERT INTO commercial_skill_versions_v114(tenant_id,skill_id,revision,scope_json,kind,state,valid_from,valid_to,model_json,report_json,engine_version,created_by,approved_by,created_at,reason,command_key,request_hash,prior_revision) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,NULL,?,?,?,?,?)',actor.orgId,id,version,scopeJson,kind,report.level,validFrom,validTo,model,canonical(report),ENGINE_VERSION,actor.userId,at,previous?'new independent evidence':'proposal',key,hash,previous?.revision??null));
  if(previous)statements.push(cmd('UPDATE commercial_skill_heads_v114 SET current_revision=? WHERE tenant_id=? AND skill_id=? AND current_revision=?',version,actor.orgId,id,previous.revision));
  for(const d of documents)statements.push(cmd('INSERT INTO commercial_skill_evidence_v114(tenant_id,skill_id,revision,document_ref,document_identity,source_hash,usage) VALUES(?,?,?,?,?,?,?)',actor.orgId,id,version,d.sourceDocumentRef,d.documentId,d.sourceHash,report.trainingIds.includes(d.documentId)?'training':report.validationIds.includes(d.documentId)?'validation':'excluded'));
  try{await db.batch(statements)}catch(e){const replay=await versionReplay(actor,key,hash);if(replay)return replay;throw e}
  return decode(await current(actor,id));
 }
 async function transition(actor,{skillId,expectedRevision,action,reason,commandKey,targetRevision=null}){
  if(!bounded(reason,1000)||!Number.isInteger(expectedRevision)||expectedRevision<1||!['approve','review','obsolete','rollback'].includes(action))throw Error('INVALID_TRANSITION');
  const key=keyOf(actor,commandKey),hash=await digest({action,skillId,expectedRevision,reason,targetRevision}),replay=await versionReplay(actor,key,hash);if(replay)return replay;
  const row=await current(actor,skillId);
  if(row.revision!==expectedRevision)throw Error('REVISION_CONFLICT');
  let source=row;const report=JSON.parse(row.report_json);
  let state,approvedBy=row.approved_by;
  if(action==='approve'){
   if(row.state!=='validated'||!row.model_json||report.synthetic!==false||report.ambiguous||report.level!=='validated'||report.validationIds.length<2||row.created_by===actor.userId)throw Error('APPROVAL_EVIDENCE_REQUIRED');
   const refs=(await cmd('SELECT document_ref,document_identity,source_hash FROM commercial_skill_evidence_v114 WHERE tenant_id=? AND skill_id=? AND revision=? ORDER BY document_identity LIMIT 61',actor.orgId,skillId,row.revision).all()).results||[];
   if(!refs.length||refs.length>60)throw Error('APPROVAL_EVIDENCE_REQUIRED');
   const scope=JSON.parse(row.scope_json);
   for(const ref of refs){const evidence=await sourceResolver({actor,scope,ref:ref.document_ref});if(!evidence||!sameScope(evidence.scope,scope)||!['SII','reviewed_original'].includes(evidence.source)||evidence.documentId!==ref.document_identity||evidence.sourceHash!==ref.source_hash)throw Error('EVIDENCE_CHANGED_REVIEW_REQUIRED')}
   state='automated';approvedBy=actor.userId;
  }else if(action==='review'){
   if(!['validated','automated'].includes(row.state))throw Error('INVALID_STATE');
   state='in_review';
  }else if(action==='rollback'){
   if(!Number.isInteger(targetRevision)||targetRevision<1||targetRevision>=row.revision)throw Error('INVALID_ROLLBACK_TARGET');
   source=await get('SELECT * FROM commercial_skill_versions_v114 WHERE tenant_id=? AND skill_id=? AND revision=?',actor.orgId,skillId,targetRevision);
   if(!source||source.scope_json!==row.scope_json||source.kind!==row.kind)throw Error('INVALID_ROLLBACK_TARGET');
   state='in_review';approvedBy=null;
  }else{if(row.state==='obsolete')throw Error('INVALID_STATE');state='obsolete'}
  const next=row.revision+1,at=stamp();
  // NOT NULL revision plus guarded scalar lookup make stale/concurrent transitions abort the whole batch.
  // Do not approve overlapping automated intervals of the exact same scope/kind.
  const guard=state==='automated'?` AND NOT EXISTS(SELECT 1 FROM commercial_skill_heads_v114 h2 JOIN commercial_skill_versions_v114 v2 ON v2.tenant_id=h2.tenant_id AND v2.skill_id=h2.skill_id AND v2.revision=h2.current_revision WHERE v2.tenant_id=h.tenant_id AND v2.skill_id<>h.skill_id AND v2.scope_json=? AND v2.kind=? AND v2.state='automated' AND (v2.valid_to IS NULL OR v2.valid_to>?) AND (? IS NULL OR v2.valid_from<?))`:'';
  const args=[actor.orgId,skillId,expectedRevision,...(state==='automated'?[row.scope_json,row.kind,row.valid_from,row.valid_to,row.valid_to]:[])];
  const statement=cmd(`INSERT INTO commercial_skill_versions_v114(tenant_id,skill_id,revision,scope_json,kind,state,valid_from,valid_to,model_json,report_json,engine_version,created_by,approved_by,created_at,reason,command_key,request_hash,prior_revision) VALUES(?,?,(SELECT h.current_revision+1 FROM commercial_skill_heads_v114 h WHERE h.tenant_id=? AND h.skill_id=? AND h.current_revision=?${guard}),?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,actor.orgId,skillId,...args,row.scope_json,row.kind,state,source.valid_from,source.valid_to,source.model_json,source.report_json,source.engine_version,actor.userId,approvedBy,at,action==='rollback'?'rollback from v'+source.revision+': '+reason:reason,key,hash,expectedRevision);
  try{await db.batch([statement,cmd('UPDATE commercial_skill_heads_v114 SET current_revision=? WHERE tenant_id=? AND skill_id=? AND current_revision=?',next,actor.orgId,skillId,expectedRevision),cmd('INSERT INTO commercial_skill_evidence_v114(tenant_id,skill_id,revision,document_ref,document_identity,source_hash,usage) SELECT tenant_id,skill_id,?,document_ref,document_identity,source_hash,usage FROM commercial_skill_evidence_v114 WHERE tenant_id=? AND skill_id=? AND revision=?',next,actor.orgId,skillId,source.revision)])}
  catch(e){const again=await versionReplay(actor,key,hash);if(again)return again;throw Error('REVISION_OR_SCOPE_CONFLICT',{cause:e})}
  return decode(await current(actor,skillId));
 }
 async function list(actor,scope,{limit=30,after=''}={}){
  assertScope(actor,scope,true);if(!Number.isInteger(limit)||limit<1||limit>100||typeof after!=='string'||after.length>200)throw Error('INVALID_PAGE');
  const rows=(await cmd('SELECT v.* FROM commercial_skill_heads_v114 h JOIN commercial_skill_versions_v114 v ON v.tenant_id=h.tenant_id AND v.skill_id=h.skill_id AND v.revision=h.current_revision WHERE h.tenant_id=? AND v.scope_json=? AND h.skill_id>? ORDER BY h.skill_id LIMIT ?',actor.orgId,canonical(normalizeScope(scope)),after,limit+1).all()).results||[];
  return {skills:rows.slice(0,limit).map(decode),nextCursor:rows.length>limit?rows[limit-1].skill_id:null};
 }
 async function recordObservation(actor,{receiptId,expectedReceiptRevision,lineId,confirmedGrossUnitClp,reason,commandKey}){
  if(!bounded(receiptId)||!Number.isInteger(expectedReceiptRevision)||expectedReceiptRevision<1||!bounded(lineId))throw Error('INVALID_RECEIPT');
  const key=keyOf(actor,commandKey),hash=await digest({receiptId,expectedReceiptRevision,lineId,confirmedGrossUnitClp,reason});
  const replay=async()=>{const row=await get('SELECT * FROM commercial_receipt_observations_v114 WHERE tenant_id=? AND command_key=?',actor.orgId,key);if(!row)return null;if(row.request_hash!==hash)throw Error('IDEMPOTENCY_CONFLICT');assertScope(actor,JSON.parse(row.scope_json),false);return {id:row.id,...JSON.parse(row.observation_json)}};
  const previous=await replay();if(previous)return previous;
  const receipt=await receiptResolver({actor,receiptId,lineId});
  if(!receipt||receipt.id!==receiptId||receipt.revision!==expectedReceiptRevision||receipt.status!=='completed')throw Error('RECEIPT_REVISION_CONFLICT');
  assertScope(actor,receipt.projection.scope,false);
  const observation=buildReceiptCostObservation({projection:receipt.projection,reconstruction:receipt.reconstruction,lineId,confirmedGrossUnitClp,receivedPhysicalUnits:receipt.receivedPhysicalUnits,reason,ruleRef:receipt.ruleRef});
  const id=crypto.randomUUID();
  try{await db.batch([cmd('INSERT INTO commercial_receipt_observations_v114(tenant_id,id,receipt_id,receipt_revision,scope_json,document_identity,source_hash,line_id,observation_json,created_by,created_at,command_key,request_hash) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',actor.orgId,id,receiptId,expectedReceiptRevision,canonical(normalizeScope(receipt.projection.scope)),observation.documentId,observation.sourceHash,lineId,canonical(observation),actor.userId,stamp(),key,hash)])}
  catch(e){const prior=await replay();if(prior)return prior;throw e}
  return {id,...observation};
 }
 async function getVersion(actor,skillId,revision){if(!Number.isInteger(revision)||revision<1)throw Error('INVALID_REVISION');const row=await get('SELECT * FROM commercial_skill_versions_v114 WHERE tenant_id=? AND skill_id=? AND revision=?',actor.orgId,skillId,revision);if(!row)throw Error('SKILL_NOT_FOUND');assertScope(actor,JSON.parse(row.scope_json),true);return decode(row)}
 return {propose,transition,list,getVersion,recordObservation};
}
