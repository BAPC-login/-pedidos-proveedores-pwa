import {comparePurchaseOptions} from '../web/purchase-decision-v111.js';
// Local lab only. The client exposes no generic HTTP tool and never accepts a host from an agent.
const ORIGIN='http://127.0.0.1:8787';
export function makeLocalClient({token,fetcher=fetch,expectedOrg='Nuvasto QA'}={}){
 if(typeof token!=='string'||token.length<16)throw new Error('Set NUVASTO_LOCAL_SESSION using the synthetic QA identity');
 let verified=false;
 const raw=async path=>{
  const url=new URL(path,ORIGIN);
  if(url.origin!==ORIGIN||!url.pathname.startsWith('/api/'))throw new Error('local API allowlist violation');
  const response=await fetcher(url,{method:'GET',headers:{Authorization:'Bearer '+token,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(12000)});
  if(!response.ok)throw new Error('NUVASTO API '+response.status+'; access, session or filters need review');
  const result=await response.json();
  if(result.ok===false)throw new Error('NUVASTO rejected the request');
  return result;
 };
 const verify=async()=>{
  const marker=await fetcher(ORIGIN+'/_local/ready',{redirect:'error',signal:AbortSignal.timeout(3000)}).then(r=>r.json());
  if(marker.localOnly!==true||marker.synthetic!==true||marker.origin!==ORIGIN||marker.aiExternal!==false)throw new Error('Refusing a non-synthetic runtime');
  const me=await raw('/api/me');
  if(me.organization?.name!==expectedOrg||me.user?.email!=='e2e@nuvasto.dev')throw new Error('Refusing an unauthorized non-QA identity');
  verified=true;
 };
 const get=async(path,params={})=>{if(!verified)await verify();const url=path+'?'+new URLSearchParams(Object.entries(params).filter(([,v])=>v!==''&&v!==undefined).map(([k,v])=>[k,String(v)]));return raw(url)};
 return {
  verify,
  products:async args=>{const x=await get('/api/catalog/products',args);return{products:x.products.map(p=>({id:p.id,name:p.name,brand:p.brand,category:p.categoryName,active:p.active,relations:p.suppliers.map(s=>({id:s.id,supplierId:s.supplierId,supplierName:s.supplierName,orderUnit:s.orderUnit,unitsPerOrderUnit:s.unitsPerOrderUnit,lastGrossUnitPrice:s.lastGrossUnitPrice})),centers:p.costCenters.map(c=>({id:c.id,name:c.name,locationId:c.locationId}))})),page:x.page}},
  orders:async args=>{const x=await get('/api/orders/advanced',args);return{orders:(x.orders||[]).map(o=>({id:o.id,folio:o.folio,status:o.status,supplierName:o.supplierName,locationId:o.locationId,deliveryDate:o.deliveryDate,contextNote:o.contextNote,grossTotal:o.grossTotal})),page:x.page}},
  invoices:async args=>{const x=await get('/api/finance/invoice-register',args);return{invoices:x.invoices.map(i=>({id:i.id,invoiceNumber:i.invoiceNumber,supplierName:i.supplierName,invoiceDate:i.invoiceDate,dueDate:i.dueDate,grossTotal:i.grossTotal,signedGrossTotal:i.signedGrossTotal,paymentStatus:i.paymentStatus,contextNote:i.contextNote})),page:x.page,hasMore:x.hasMore,total:x.total}},
  statistics:async args=>(await get('/api/dashboard/analytics-v40',args)).analytics,
  finance:async args=>(await get('/api/dashboard/finance-v81',args)).finance,
  productInsights:async ({productId,months})=>(await get('/api/products/'+encodeURIComponent(productId)+'/insights',{months})).insights,
  receptionQueue:async args=>{const x=await get('/api/receptions/work-queue',args);return{orders:(x.orders||[]).slice(0,50).map(o=>({id:o.id,folio:o.folio,supplierName:o.supplierName,deliveryDate:o.deliveryDate,locationId:o.locationId,status:o.status,pendingQuantity:o.pendingQuantity})),truncated:(x.orders||[]).length>50}},
  compareSuppliers:async ({productId,costCenterId,requiredUnits})=>{
    const data=await get('/api/catalog/products',{productId,costCenterId,limit:1}),p=data.products[0];
    if(!p?.active||!p.costCenters.some(c=>c.id===costCenterId))throw new Error('Product outside authorized center');
    return{productId,requiredUnits,options:comparePurchaseOptions(p.suppliers,requiredUnits),warning:'Historical estimates; availability, freight and current quotations are not verified.'};
  },
  eventBudgets:async args=>get('/api/purchase-contexts',args),
  previewDraft:async ({productId,supplierId,quantity,costCenterId})=>{
    const data=await get('/api/catalog/products',{costCenterId,productId,limit:1});
    const p=data.products.find(p=>p.id===productId);
    if(!p)throw new Error('Product not present in the authorized cost center');
    const relation=p.suppliers.find(s=>s.supplierId===supplierId);
    if(!p.active||!relation||!p.costCenters.some(c=>c.id===costCenterId))throw new Error('Invalid product, supplier or center');
    return {previewOnly:true,productId,supplierProductId:relation.id,quantity,unitsPerOrderUnit:relation.unitsPerOrderUnit,orderUnit:relation.orderUnit,estimatedGross:relation.lastGrossUnitPrice>0?Math.round(quantity*relation.unitsPerOrderUnit*relation.lastGrossUnitPrice):null,warning:'Historical estimate, not an offer. No order has been created.'};
  }
 };
}
