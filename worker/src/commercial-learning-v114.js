import {integerCostShares} from './supplier-cost-allocation.js';

// Pure deterministic domain. No DB, network, model-generated code, or implicit tax assumptions.
// CLP document components are integer pesos; printed unit prices retain their stated precision.
export const ENGINE_VERSION='commercial-learning.v1';
const sum=a=>a.reduce((n,x)=>n+x,0);
const median=a=>{const s=[...a].sort((x,y)=>x-y);return s.length?(s[Math.floor((s.length-1)/2)]+s[Math.floor(s.length/2)])/2:null};
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const amount=x=>Number.isSafeInteger(x)&&x>=0&&x<=1e12;
const positive=x=>finite(x)&&x>0&&x<=1e9;
const label=x=>typeof x==='string'&&x.length>0&&x.length<=200;
const date=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
const kinds=new Set(['freight','discount','surcharge']);
const dimensions=['brandId','locationId','contractId','distributionCenterId'];
const taxSum=t=>sum(Object.values(t));
const taxes=t=>t&&typeof t==='object'&&!Array.isArray(t)&&Object.keys(t).length<=32&&Object.entries(t).every(([k,v])=>label(k)&&amount(v));
const sign=c=>c.kind==='discount'?-1:1;
const scopeKey=s=>JSON.stringify([s.tenantId,s.buyerRut,s.supplierRut]);
const units=l=>l.packages*l.unitsPerPackage;
const allowedOrigins=new Set(['printed_document','reviewed_original','reviewed_correction']);
const scopeValid=s=>s&&[s.tenantId,s.buyerRut,s.supplierRut].every(label)&&dimensions.every(k=>s[k]==null||label(s[k]));
export function validateCommercialDocument(d){
 if(!d||d.version!==1||!scopeValid(d.scope)||!label(d.documentId)||!label(d.sourceHash)||!date(d.issueDate))throw Error('INVALID_DOCUMENT_IDENTITY');
 if(!['33','34','56','61'].includes(d.documentType)||d.currency!=='CLP')throw Error('UNSUPPORTED_DOCUMENT');
 if(!Array.isArray(d.lines)||!d.lines.length||d.lines.length>500||new Set(d.lines.map(l=>l.id)).size!==d.lines.length)throw Error('INVALID_LINES');
 for(const l of d.lines){
  if(!label(l.id)||!positive(l.packages)||!positive(l.unitsPerPackage)||!positive(units(l))||!amount(l.netClp)||!taxes(l.taxes)||!['merchandise','service'].includes(l.kind))throw Error('INVALID_LINE');
  if(l.bonus===true&&(l.netClp!==0||taxSum(l.taxes)!==0))throw Error('INVALID_BONUS');
  if(l.observedGross!=null){const o=l.observedGross;if(!finite(o.value)||o.value<0||o.value>1e12||!Number.isInteger(o.decimals)||o.decimals<0||o.decimals>6||!allowedOrigins.has(o.origin)||o.basis!=='physical_unit')throw Error('INVALID_PRINTED_EVIDENCE')}
 }
 if(!Array.isArray(d.charges)||d.charges.length>16||new Set(d.charges.map(c=>c.id)).size!==d.charges.length)throw Error('INVALID_CHARGES');
 for(const c of d.charges){
  if(!label(c.id)||!kinds.has(c.kind)||!amount(c.netClp)||!taxes(c.taxes))throw Error('INVALID_CHARGE');
  if(c.explicitShares!=null){
   const entries=Object.entries(c.explicitShares);
   if(entries.some(([id,x])=>!d.lines.some(l=>l.id===id&&l.kind==='merchandise'&&(!l.bonus||((c.kind==='freight'||c.kind==='surcharge')&&c.bonusAllocationVerified===true)))||!amount(x.netClp)||!taxes(x.taxes)))throw Error('INVALID_EXPLICIT_SHARES');
   if(sum(entries.map(([,x])=>x.netClp))!==c.netClp||!sameTaxes(aggregateTaxes(entries.map(([,x])=>x.taxes)),c.taxes))throw Error('EXPLICIT_SHARES_MISMATCH');
  }
 }
 if(!amount(d.declared?.netClp)||!taxes(d.declared?.taxes)||!amount(d.declared?.totalClp))throw Error('INVALID_DECLARED_TOTALS');
 return d;
}
function aggregateTaxes(arr){const out=Object.create(null);for(const t of arr)for(const [k,v] of Object.entries(t))out[k]=(out[k]||0)+v;return out}
function sameTaxes(a,b){return [...new Set([...Object.keys(a),...Object.keys(b)])].every(k=>(a[k]||0)===(b[k]||0))}
export function checkDocument(d){
 validateCommercialDocument(d);
 const net=sum(d.lines.map(l=>l.netClp))+sum(d.charges.map(c=>sign(c)*c.netClp));
 const tax=aggregateTaxes([...d.lines.map(l=>l.taxes),...d.charges.map(c=>Object.fromEntries(Object.entries(c.taxes).map(([k,v])=>[k,sign(c)*v])))]);
 const gross=net+taxSum(tax),delta=d.declared.totalClp-gross;
 return {balanced:net===d.declared.netClp&&sameTaxes(tax,d.declared.taxes)&&delta===0&&Number.isSafeInteger(gross),netClp:net,taxes:tax,grossClp:gross,deltaClp:delta};
}
const eligible=(d,c)=>d.lines.filter(l=>l.kind==='merchandise'&&(!l.bonus||((c?.kind==='freight'||c?.kind==='surcharge')&&c.bonusAllocationVerified===true)));
const singleOrder=d=>d.orderCountVerified===true&&d.purchaseOrderCount===1;
const getCharge=(d,id)=>d.charges.find(c=>c.id===id);
function basis(l,key){
 if(key==='equal')return 1;
 if(key==='quantity')return l.packages;
 if(key==='boxes')return l.boxCountVerified===true&&positive(l.boxCount)?l.boxCount:null;
 if(key==='units')return units(l);
 if(key==='net')return l.netClp;
 if(key==='weight')return l.weightVerified===true&&positive(l.weightPerUnit)?l.weightPerUnit*units(l):null;
 if(key==='volume')return l.volumeVerified===true&&positive(l.volumePerUnit)?l.volumePerUnit*units(l):null;
 return null;
}
function group(l,key){if(key==='format')return label(l.format)?l.format:null;if(key==='sku')return label(l.sku)?l.sku:null;if(key==='category')return label(l.category)?l.category:null;if(key==='logistics')return label(l.logisticsGroup)?l.logisticsGroup:null;return null}
const weightKeys=['equal','quantity','boxes','units','net','weight','volume'];
const groupKeys=['format','sku','category','logistics'];
const rate=x=>finite(x)&&x>=0&&x<=1e12;
export function predictNet(d,c,model){
 const lines=eligible(d,c);if(!lines.length)return null;
 if(c.explicitShares)return {values:lines.map(l=>c.explicitShares[l.id]?.netClp||0),predictedTotal:c.netClp,source:'explicit'};
 if(!c.netClp&&!taxSum(c.taxes))return {values:lines.map(()=>0),predictedTotal:0,source:'zero'};
 if(!model||model.version!==1)return null;
 let raw;
 if(model.type==='proportional'||model.type==='fixed_order'){
  if(!weightKeys.includes(model.basis)||(model.type==='fixed_order'&&!singleOrder(d)))return null;
  const weights=lines.map(l=>basis(l,model.basis)),total=model.type==='fixed_order'?model.rate:c.netClp;
  if(!rate(total)||weights.some(x=>!finite(x)||x<0)||!sum(weights))return null;
  raw=weights.map(x=>total*x/sum(weights));
 }else if(model.type==='fixed_rate'){
  if(!['quantity','boxes','units'].includes(model.basis)||!rate(model.rate))return null;
  const weights=lines.map(l=>basis(l,model.basis));if(weights.some(x=>!positive(x)))return null;raw=weights.map(x=>x*model.rate);
 }else if(model.type==='group_rate'){
  if(!groupKeys.includes(model.group)||!['quantity','boxes','units'].includes(model.basis)||!model.rates)return null;
  raw=lines.map(l=>{const k=group(l,model.group);const w=basis(l,model.basis);return k&&positive(w)&&Object.hasOwn(model.rates,k)&&rate(model.rates[k])?w*model.rates[k]:NaN});
 }else if(model.type==='order_plus_unit'){
  if(!singleOrder(d)||!rate(model.base)||!rate(model.rate))return null;
  raw=lines.map(l=>model.base/lines.length+model.rate*units(l));
 }else return null;
 if(raw.some(x=>!rate(x)))return null;
 const predictedTotal=sum(raw),delta=c.netClp-predictedTotal;
 // For a learned absolute tariff, only documented integer-peso rounding is tolerated.
 // Never scale away a material tariff change; exact allocation follows only after this gate.
 const roundingAllowance=model.type==='proportional'?1e-7:(lines.length+1)/2;
 if(Math.abs(delta)>roundingAllowance+1e-7)return {values:null,predictedTotal,delta,source:'tariff_mismatch'};
 if(!sum(raw)&&c.netClp)return null;
 return {values:integerCostShares(c.netClp,raw),predictedTotal,delta,source:'model'};
}
function fullCharge(d,c,model){
 const p=predictNet(d,c,model);if(!p?.values)return null;
 const lines=eligible(d,c);
 // Proportional tax split is permitted only when the owner explicitly verified uniform tax treatment.
 if(taxSum(c.taxes)>0&&!c.explicitShares&&(c.uniformTaxVerified!==true||!c.netClp))return null;
 const splits=c.explicitShares?[]:Object.entries(c.taxes).map(([code,total])=>[code,integerCostShares(total,p.values)]);
 return new Map(lines.map((l,i)=>[l.id,c.explicitShares?{netClp:p.values[i],taxes:c.explicitShares[l.id]?.taxes||{}}:{netClp:p.values[i],taxes:Object.fromEntries(splits.map(([code,v])=>[code,v[i]]))}]));
}
export function reconstructCosts(d,models={}){
 const document=checkDocument(d);
 if(!document.balanced)return {status:'needs_review',reason:'document_components_do_not_reconcile',document,lines:[]};
 if(!['33','34'].includes(d.documentType))return {status:'needs_review',reason:'credit_debit_requires_original_document',document,lines:[]};
 const chargeMaps=new Map();
 for(const c of d.charges){const map=fullCharge(d,c,models[c.id]);if(!map)return {status:'needs_review',reason:'charge_not_explained',chargeId:c.id,document,lines:[]};chargeMaps.set(c.id,map)}
 const lines=d.lines.map(l=>{
  const allocations=d.charges.map(c=>{const a=chargeMaps.get(c.id).get(l.id)||{netClp:0,taxes:{}};return {chargeId:c.id,kind:c.kind,netClp:sign(c)*a.netClp,taxes:Object.fromEntries(Object.entries(a.taxes).map(([k,v])=>[k,sign(c)*v]))}});
  const net=l.netClp+sum(allocations.map(a=>a.netClp)),tax=aggregateTaxes([l.taxes,...allocations.map(a=>a.taxes)]);
  const gross=net+taxSum(tax),unit=gross/units(l);
  const o=l.observedGross,allowance=o?units(l)*0.5*10**(-o.decimals)+d.charges.length*(1+Object.keys(tax).length)+0.5:0;
  return {lineId:l.id,kind:l.kind,bonus:l.bonus===true,physicalUnits:units(l),merchandiseNetClp:l.netClp,netClp:net,taxes:tax,allocations,grossClp:gross,grossUnitClp:unit,
   observedGrossUnitClp:o?.value??null,observedResidualClp:o?gross-o.value*units(l):null,roundingAllowanceClp:o?allowance:null,observationCompatible:!o||Math.abs(gross-o.value*units(l))<=allowance,accountingCostClp:null};
 });
 const unexplainedClp=d.declared.totalClp-sum(lines.map(l=>l.grossClp));
 const invalid=lines.some(l=>l.netClp<0||l.grossClp<0||Object.values(l.taxes).some(v=>v<0)||!l.observationCompatible);
 return {documentId:d.documentId,sourceHash:d.sourceHash,status:!invalid&&unexplainedClp===0?'reconciled':'needs_review',reason:invalid?'line_evidence_conflict':unexplainedClp?'unexplained_total':null,document,lines,unexplainedClp};
}
// Inverse only when other components are independently known. No correction is presumed to be freight.
export function inverseCharge(d,c,l){
 const direct=c.explicitShares?.[l.id];
 if(c.explicitShares)return {value:direct?.netClp||0,tolerance:0,origin:'explicit'};
 const o=l.observedGross;if(!o||(o.origin==='reviewed_correction'&&(o.reviewApproved!==true||o.reason!==c.kind||!label(o.independentEvidenceId)))||!c.netClp||c.uniformTaxVerified!==true)return null;
 let base=l.netClp+taxSum(l.taxes);
 for(const other of d.charges.filter(x=>x.id!==c.id)){
  if(!other.explicitShares&&(other.netClp||taxSum(other.taxes)))return null;
  const a=other.explicitShares?.[l.id];if(a)base+=sign(other)*(a.netClp+taxSum(a.taxes));
 }
 const multiplier=1+taxSum(c.taxes)/c.netClp,estimated=sign(c)*(o.value*units(l)-base)/multiplier;
 const tolerance=(units(l)*0.5*10**(-o.decimals)+0.5*(1+Object.keys(l.taxes).length)+Object.keys(c.taxes).length+d.charges.filter(x=>x.id!==c.id).reduce((n,x)=>n+0.5*(1+Object.keys(x.taxes).length),0))/multiplier;
 return estimated>=-tolerance?{value:Math.max(0,estimated),tolerance,origin:'inverse_printed'}:null;
}
function evidence(d,kind){
 if(!checkDocument(d).balanced||!['33','34'].includes(d.documentType))return null;
 const charges=d.charges.filter(c=>c.kind===kind);
 if(charges.length!==1)return null;
 const c=charges[0],lines=eligible(d,c);
 if(!lines.length||!c.netClp)return null;
 const obs=lines.map(l=>inverseCharge(d,c,l));
 if(obs.some(o=>!o)||Math.abs(sum(obs.map(o=>o.value))-c.netClp)>sum(obs.map(o=>o.tolerance))+1e-6)return null;
 return {d,c,lines,obs};
}
function score(model,docs){
 let totalError=0,maxError=0,count=0,passed=true;
 for(const e of docs){
  // Explicit shares are evidence, not the answer for evaluating a hypothesis.
  const p=predictNet(e.d,{...e.c,explicitShares:undefined},model);
  if(!p?.values){passed=false;totalError+=Math.abs((p?.predictedTotal??0)-e.c.netClp);continue}
  p.values.forEach((value,i)=>{const err=Math.abs(value-e.obs[i].value);totalError+=err;maxError=Math.max(maxError,err);count++;if(err>e.obs[i].tolerance+1e-6)passed=false});
 }
 return {passed:passed&&count>0,lineCount:count,maeClp:count?totalError/count:null,maxErrorClp:count?maxError:null,totalErrorClp:totalError};
}
export function learnCommercialModels(input,kind='freight'){
 if(!kinds.has(kind)||!Array.isArray(input)||input.length>60)throw Error('INVALID_EVIDENCE_BATCH');
 if(!input.length)return{level:'unknown',candidates:[]};
 input.forEach(validateCommercialDocument);
 const scope=scopeKey(input[0].scope),context=JSON.stringify(dimensions.map(k=>input[0].scope[k]??null));
 if(input.some(d=>scopeKey(d.scope)!==scope||JSON.stringify(dimensions.map(k=>d.scope[k]??null))!==context))throw Error('MIXED_COMMERCIAL_SCOPE');
 if(new Set(input.map(d=>d.documentId)).size!==input.length||new Set(input.map(d=>d.sourceHash)).size!==input.length)throw Error('DUPLICATE_EVIDENCE');
 const docs=input.map(d=>evidence(d,kind)).filter(Boolean).sort((a,b)=>a.d.issueDate.localeCompare(b.d.issueDate)||a.d.documentId.localeCompare(b.d.documentId));
 if(!docs.length)return{level:'unknown',candidates:[],usableDocuments:0,excludedDocuments:input.length};
 const split=docs.length>=5?docs.length-2:docs.length,train=docs.slice(0,split),holdout=docs.slice(split);
 const models=[];
 for(const key of weightKeys){
  if(train.every(e=>e.lines.every(l=>finite(basis(l,key))&&basis(l,key)>=0)&&sum(e.lines.map(l=>basis(l,key)))>0)){
   models.push({version:1,type:'proportional',basis:key,complexity:1});
   if(train.every(e=>singleOrder(e.d)))models.push({version:1,type:'fixed_order',basis:key,rate:median(train.map(e=>e.c.netClp)),complexity:2});
  }
 }
 for(const key of ['quantity','boxes','units']){
  if(!train.every(e=>e.lines.every(l=>positive(basis(l,key)))))continue;
  models.push({version:1,type:'fixed_rate',basis:key,rate:median(train.map(e=>e.c.netClp/sum(e.lines.map(l=>basis(l,key))))),complexity:1});
  for(const g of groupKeys){
   const map=new Map();
   for(const e of train)for(let i=0;i<e.lines.length;i++){const l=e.lines[i],k=group(l,g);if(!k)continue;const a=map.get(k)||[];a.push({id:e.d.documentId,rate:e.obs[i].value/basis(l,key)});map.set(k,a)}
   if(map.size&&map.size<=64&&train.every(e=>e.lines.every(l=>map.has(group(l,g))))&&[...map.values()].every(a=>new Set(a.map(x=>x.id)).size>=2)){
    models.push({version:1,type:'group_rate',group:g,basis:key,rates:Object.fromEntries([...map].map(([k,a])=>[k,median(a.map(x=>x.rate))])),complexity:1+map.size});
   }
  }
 }
 if(train.length>=3&&train.every(e=>singleOrder(e.d))){const x=train.map(e=>sum(e.lines.map(units))),y=train.map(e=>e.c.netClp),xm=sum(x)/x.length,ym=sum(y)/y.length,den=sum(x.map(v=>(v-xm)**2));if(den>0){const slope=sum(x.map((v,i)=>(v-xm)*(y[i]-ym)))/den,base=ym-slope*xm;if(rate(slope)&&rate(base))models.push({version:1,type:'order_plus_unit',base,rate:slope,complexity:2})}}
 const candidates=models.map(model=>({model,training:score(model,train),validation:score(model,holdout)})).filter(x=>x.training.passed).sort((a,b)=>Number(b.validation.passed)-Number(a.validation.passed)||a.model.complexity-b.model.complexity||(a.training.maeClp??Infinity)-(b.training.maeClp??Infinity));
 const validated=candidates.filter(x=>x.validation.passed);
 const varied=new Set(docs.map(e=>JSON.stringify(e.lines.map(l=>[l.sku??'',l.format??'',l.packages,l.unitsPerPackage,l.netClp])))).size>=3;
 // No arbitrary confidence percentage. Ambiguous observational equivalence prevents automation.
 const level=holdout.length>=2&&train.length>=3&&varied&&validated.length===1?'validated':candidates.length?'inferred':'unknown';
 return {engineVersion:ENGINE_VERSION,level,ambiguous:validated.length>1||(!holdout.length&&candidates.length>1),usableDocuments:docs.length,excludedDocuments:input.length-docs.length,trainingIds:train.map(e=>e.d.documentId),validationIds:holdout.map(e=>e.d.documentId),candidates,selected:level==='validated'?validated[0].model:null};
}
// A persisted decision is applicable only when its selected declarative model and
// distinct training/holdout identities still match the approved report.
// This is a consistency guard, not an authentication or evidence-verification boundary.
function canonicalModel(value){
 if(Array.isArray(value))return '['+value.map(canonicalModel).join(',')+']';
 if(value&&typeof value==='object')return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonicalModel(value[k])).join(',')+'}';
 return JSON.stringify(value);
}
function hasIndependentModelEvidence(skill){
 const report=skill.report;
 if(!report||report.synthetic!==false||report.level!=='validated'||report.ambiguous!==false||!report.selected||!skill.model)return false;
 const training=report.trainingIds,validation=report.validationIds;
 if(!Array.isArray(training)||!Array.isArray(validation)||training.length<3||validation.length<2||training.length+validation.length>60||![...training,...validation].every(label))return false;
 if(new Set([...training,...validation]).size!==training.length+validation.length)return false;
 return canonicalModel(report.selected)===canonicalModel(skill.model);
}
export function resolveCommercialSkill(skills,scope,day,kind){
 if(!scopeValid(scope)||!date(day)||!kinds.has(kind))throw Error('INVALID_RESOLUTION_SCOPE');
 const matches=skills.filter(s=>scopeValid(s.scope)&&scopeKey(s.scope)===scopeKey(scope)&&s.kind===kind&&s.validFrom<=day&&(!s.validTo||day<s.validTo)&&s.state!=='obsolete'&&dimensions.every(k=>s.scope[k]==null||s.scope[k]===scope[k]));
 const specificity=s=>dimensions.filter(k=>s.scope[k]!=null).length;
 matches.sort((a,b)=>specificity(b)-specificity(a));
 if(!matches.length)return {state:'unknown'};
 const best=matches.filter(s=>specificity(s)===specificity(matches[0]));
 if(best.length!==1)return{state:'needs_review',reason:'overlapping_rules'};
 const s=best[0];
 if(s.state!=='automated'||!label(s.approvedBy)||!hasIndependentModelEvidence(s))return{state:'needs_review',reason:'rule_not_approved',skillId:s.id,version:s.version};
 return {state:'applicable',skill:s};
}

// Application is pure and fail-closed. Explicit document evidence outranks every skill.
export function recommendWithCommercialSkills(d,skills){
 validateCommercialDocument(d);
 const models=Object.create(null),ruleRefs=Object.create(null),anomalies=[];
 for(const c of d.charges){
  if(c.explicitShares||(!c.netClp&&!taxSum(c.taxes)))continue;
  if(d.charges.filter(x=>x.kind===c.kind&&!x.explicitShares&&(x.netClp||taxSum(x.taxes))).length>1){anomalies.push({chargeId:c.id,reason:'multiple_unresolved_charges_same_kind'});continue}
  const resolved=resolveCommercialSkill(skills,d.scope,d.issueDate,c.kind);
  if(resolved.state!=='applicable'){anomalies.push({chargeId:c.id,reason:resolved.reason||'unknown_rule'});continue}
  const rule=resolved.skill,computed=predictNet(d,c,rule.model);
  if(!computed?.values){anomalies.push({chargeId:c.id,reason:computed?.source||'unsupported_features',skillId:rule.id,version:rule.version,predictedNetClp:computed?.predictedTotal??null,declaredNetClp:c.netClp});continue}
  models[c.id]=rule.model;ruleRefs[c.id]={id:rule.id,version:rule.version};
 }
 if(anomalies.length)return{status:'needs_review',documentId:d.documentId,sourceHash:d.sourceHash,anomalies,ruleRefs,lines:[]};
 const result=reconstructCosts(d,models);
 if(result.status!=='reconciled')anomalies.push({reason:result.reason});
 return {...result,ruleRefs,anomalies};
}
