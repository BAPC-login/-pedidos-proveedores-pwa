// Candidate pure receipt attribution. No writes, routes, or fiscal authority.
// The receipt owner MUST provide verified order links and the committed ledger in sequence,
// then atomically check the ledger version and persist the resulting snapshot + outbox.
const label=x=>typeof x==='string'&&x.trim().length>0&&x.length<=200;
const money=x=>Number.isSafeInteger(x)&&Math.abs(x)<=1e12;
const dims=['tenantId','buyerRut','supplierRut','brandId','locationId','contractId','distributionCenterId'];
const validScope=s=>s&&dims.slice(0,3).every(k=>label(s[k]))&&dims.slice(3).every(k=>s[k]==null||label(s[k]));
const sameScope=(a,b)=>validScope(a)&&validScope(b)&&dims.every(k=>(a[k]??null)===(b[k]??null));
const canonical=x=>Array.isArray(x)?'['+x.map(canonical).join(',')+']':x&&typeof x==='object'?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}':JSON.stringify(x);
const qty=x=>{
 if(typeof x!=='number'||!Number.isFinite(x)||x<=0||x>1e9||Number(x.toFixed(6))!==x)throw Error('INVALID_PHYSICAL_QUANTITY');
 return BigInt(x.toFixed(6).replace('.',''));
};
const number=x=>Number(x)/1e6;
const sum=x=>x.reduce((a,b)=>a+b,0);
const taxMap=t=>t&&typeof t==='object'&&!Array.isArray(t)&&Object.keys(t).length<=32&&Object.entries(t).every(([k,v])=>label(k)&&money(v));
const taxesEqual=(a,b)=>[...new Set([...Object.keys(a),...Object.keys(b)])].every(k=>(a[k]??0)===(b[k]??0));
// Cumulative half-up using integer arithmetic. Signed discounts are preserved.
const cumulative=(amount,q,total)=>{
 const a=BigInt(amount),sign=a<0n?-1n:1n;
 return Number(sign*((2n*(a<0n?-a:a)*q+total)/(2n*total)));
};
function components(line,rec){
 if(!money(line.netClp)||line.netClp<0||!taxMap(line.taxes)||Object.values(line.taxes).some(v=>v<0)||!money(rec.netClp)||!taxMap(rec.taxes)||!money(rec.grossClp)||!Array.isArray(rec.allocations)||rec.allocations.length>16)throw Error('INVALID_COST_COMPONENTS');
 const ids=new Set(),charges=rec.allocations.map(a=>{
  if(!label(a.chargeId)||ids.has(a.chargeId)||!['freight','discount','surcharge'].includes(a.kind)||!money(a.netClp)||!taxMap(a.taxes)||[a.netClp,...Object.values(a.taxes)].some(v=>a.kind==='discount'?v>0:v<0))throw Error('INVALID_COST_COMPONENTS');
  ids.add(a.chargeId);return {chargeId:a.chargeId,kind:a.kind,netClp:a.netClp,taxes:a.taxes};
 });
 const all=[{netClp:line.netClp,taxes:line.taxes},...charges];
 const net=sum(all.map(a=>a.netClp)),tax=Object.create(null);
 for(const a of all)for(const [k,v] of Object.entries(a.taxes))tax[k]=(tax[k]||0)+v;
 if(net!==rec.netClp||!taxesEqual(tax,rec.taxes)||net+sum(Object.values(tax))!==rec.grossClp||net<0||Object.values(tax).some(v=>v<0))throw Error('INCONSISTENT_COST_COMPONENTS');
 return all;
}
function slice(all,before,after,total){
 const split=v=>cumulative(v,after,total)-cumulative(v,before,total);
 const amounts=all.map(a=>({...a,netClp:split(a.netClp),taxes:Object.fromEntries(Object.entries(a.taxes).map(([k,v])=>[k,split(v)]))}));
 const netClp=sum(amounts.map(a=>a.netClp)),taxes=Object.create(null);
 for(const a of amounts)for(const [k,v] of Object.entries(a.taxes))taxes[k]=(taxes[k]||0)+v;
 const grossClp=netClp+sum(Object.values(taxes));
 if(netClp<0||grossClp<0||Object.values(taxes).some(v=>v<0))throw Error('PARTIAL_ROUNDING_REQUIRES_REVIEW');
 return {merchandise:amounts[0],charges:amounts.slice(1),netClp,taxes,grossClp};
}
export function attributeReceiptLineV114({projection,reconstruction,lineId,links,prior=[],request}){
 if(!projection||!validScope(projection.scope)||!label(projection.documentId)||!label(projection.sourceHash)||!label(lineId)||reconstruction?.status!=='reconciled'||reconstruction.documentId!==projection.documentId||reconstruction.sourceHash!==projection.sourceHash)throw Error('RECONCILED_SOURCE_REQUIRED');
 const line=projection.lines?.find(l=>l.id===lineId&&l.kind==='merchandise'),rec=reconstruction.lines?.find(l=>l.lineId===lineId&&l.kind==='merchandise');
 if(!line||!rec)throw Error('UNKNOWN_FISCAL_LINE');
 const total=qty(rec.physicalUnits);
 if(total!==qty(line.packages*line.unitsPerPackage))throw Error('CONVERSION_MISMATCH');
 const all=components(line,rec);
 if(!Array.isArray(links)||!links.length||links.length>100||!Array.isArray(prior)||prior.length>1000)throw Error('INVALID_ATTRIBUTION_BATCH');
 const linkMap=new Map(),used=new Map(),seen=new Set();
 const key=r=>JSON.stringify([r.orderId,r.productId]);
 let limit=0n,consumed=0n;
 for(const link of links){
  if(!link||!label(link.orderId)||!label(link.productId)||!sameScope(link.scope,projection.scope)||link.documentId!==projection.documentId||link.sourceHash!==projection.sourceHash||link.lineId!==lineId||linkMap.has(key(link)))throw Error('INVALID_VERIFIED_LINK');
  const q=qty(link.physicalUnits);limit+=q;linkMap.set(key(link),q);
 }
 if(limit>total)throw Error('ORDER_LINKS_EXCEED_DOCUMENT');
 function accept(r,sequence){
  if(!r||!label(r.receiptId)||!label(r.orderId)||!label(r.productId)||!Number.isSafeInteger(r.receiptRevision)||r.receiptRevision<1||seen.has(r.receiptId)||!linkMap.has(key(r)))throw Error('RECEIPT_ATTRIBUTION_CONFLICT');
  const q=qty(r.physicalUnits),k=key(r),next=(used.get(k)||0n)+q;
  if(next>linkMap.get(k)||consumed+q>total)throw Error('RECEIPT_QUANTITY_EXCEEDS_LINK');
  const allocated=slice(all,consumed,consumed+q,total);
  used.set(k,next);consumed+=q;seen.add(r.receiptId);
  return {version:1,sequence,scope:projection.scope,documentId:projection.documentId,sourceHash:projection.sourceHash,lineId,receiptId:r.receiptId,receiptRevision:r.receiptRevision,orderId:r.orderId,productId:r.productId,physicalUnits:r.physicalUnits,allocated,accountingCostClp:null};
 }
 for(let i=0;i<prior.length;i++){
  const p=prior[i];
  if(!p||p.sequence!==i+1||!sameScope(p.scope,projection.scope)||p.documentId!==projection.documentId||p.sourceHash!==projection.sourceHash||p.lineId!==lineId)throw Error('STALE_OR_FOREIGN_LEDGER');
  const expected=accept(p,i+1);
  if(canonical(p)!==canonical(expected))throw Error('LEDGER_SNAPSHOT_MISMATCH');
 }
 const existing=prior.find(p=>p.receiptId===request?.receiptId);
 if(existing){
  if(['receiptRevision','orderId','productId','physicalUnits'].some(k=>existing[k]!==request[k]))throw Error('RECEIPT_REPLAY_CONFLICT');
  return {status:'replayed',snapshot:existing,remainingPhysicalUnits:number(total-consumed),expectedLedgerSequence:prior.length};
 }
 if(prior.length>=1000)throw Error('ATTRIBUTION_WINDOW_EXHAUSTED');
 const snapshot=accept(request,prior.length+1);
 return {status:'attributed',snapshot,remainingPhysicalUnits:number(total-consumed),expectedLedgerSequence:prior.length};
}
