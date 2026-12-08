// Test-only reference: production baseline e39e34bb74b0ac8007c270e154f5d85f623e02ad.
import {reportQueryMetrics} from '../../worker/src/api/query-metrics-v111.js';
import {HttpError} from '../../worker/src/core.js';
const rows=result=>result?.results||[];
const MAX_RELATIONS=20000,MAX_LEGACY_PRODUCTS=10000;
const str=(v,n=160)=>String(v||'').trim().slice(0,n);
const num=(v,d=0)=>Number(v??d);
export async function readCatalog(env,actor,url,{paged=false}={}){
  const started=performance.now();
  const q=str(url.searchParams.get('q')),supplier=str(url.searchParams.get('supplierId')),center=str(url.searchParams.get('costCenterId')),productId=str(url.searchParams.get('productId'),200);
  const scope=Array.isArray(actor.locationScope)?actor.locationScope.filter(Boolean):[],all=scope.includes('*');
  if(!all&&!scope.length)return{products:[],page:{hasMore:false,nextCursor:''}};
  const scopeText=all?'*':scope.join(',');
  const limit=paged?Math.max(1,Math.min(100,Math.floor(Number(url.searchParams.get('limit'))||60))):MAX_LEGACY_PRODUCTS;
  const cursor=paged?str(url.searchParams.get('cursor'),200):'';
  const selected=`WITH selected AS (
    SELECT p.id,p.name,p.brand,p.variant,p.content_value,p.content_unit,p.base_unit,p.barcode,p.active,p.category_id,c.name category_name,c.sort_order
    FROM products p LEFT JOIN categories c ON c.id=p.category_id AND c.org_id=p.org_id
    WHERE p.org_id=? AND (?='' OR p.id>?) AND (?='' OR p.id=?)
    AND (?='' OR p.name LIKE '%'||?||'%' COLLATE NOCASE OR p.brand LIKE '%'||?||'%' COLLATE NOCASE OR p.barcode LIKE '%'||?||'%')
    AND (?='' OR EXISTS(SELECT 1 FROM supplier_products sp WHERE sp.org_id=p.org_id AND sp.product_id=p.id AND sp.supplier_id=? AND sp.active=1))
    AND (?='' OR EXISTS(SELECT 1 FROM product_cost_centers pc JOIN cost_centers cc ON cc.id=pc.cost_center_id AND cc.org_id=pc.org_id WHERE pc.org_id=p.org_id AND pc.product_id=p.id AND pc.cost_center_id=? AND cc.active=1 AND (?='*' OR instr(','||?||',',','||cc.location_id||',')>0)))
    AND (?='*' OR EXISTS(SELECT 1 FROM product_cost_centers pc JOIN cost_centers cc ON cc.id=pc.cost_center_id AND cc.org_id=pc.org_id WHERE pc.org_id=p.org_id AND pc.product_id=p.id AND cc.active=1 AND instr(','||?||',',','||cc.location_id||',')>0))
    ORDER BY p.id LIMIT ?
  )`;
  const args=[actor.orgId,cursor,cursor,productId,productId,q,q,q,q,supplier,supplier,center,center,scopeText,scopeText,scopeText,scopeText,limit+1];
  const results=await env.DB.batch([
    env.DB.prepare(selected+' SELECT * FROM selected ORDER BY id').bind(...args),
    env.DB.prepare(selected+` SELECT p.id product_id,sp.id,sp.supplier_id,sp.supplier_sku,sp.supplier_name,sp.order_unit,sp.units_per_order_unit,sp.minimum_quantity,sp.quantity_multiple,sp.last_gross_unit_price,s.name supplier_name_display FROM selected p JOIN supplier_products sp ON sp.product_id=p.id AND sp.org_id=? AND sp.active=1 AND (?='' OR sp.supplier_id=?) JOIN suppliers s ON s.id=sp.supplier_id AND s.org_id=sp.org_id ORDER BY p.id,sp.id LIMIT ?`).bind(...args,actor.orgId,supplier,supplier,MAX_RELATIONS+1),
    env.DB.prepare(selected+` SELECT pc.product_id,cc.id,cc.location_id,cc.name,cc.code,l.name location_name FROM selected p JOIN product_cost_centers pc ON pc.product_id=p.id AND pc.org_id=? JOIN cost_centers cc ON cc.id=pc.cost_center_id AND cc.org_id=pc.org_id AND cc.active=1 JOIN locations l ON l.id=cc.location_id AND l.org_id=cc.org_id WHERE (?='*' OR instr(','||?||',',','||cc.location_id||',')>0) ORDER BY p.id,cc.id LIMIT ?`).bind(...args,actor.orgId,scopeText,scopeText,MAX_RELATIONS+1)
  ]);
  const metrics=reportQueryMetrics(env,paged?'catalog.page':'catalog.legacy',started,results);
  const base=rows(results[0]),relations=rows(results[1]),centers=rows(results[2]),hasMore=base.length>limit;
  if((!paged&&hasMore)||relations.length>MAX_RELATIONS||centers.length>MAX_RELATIONS)throw new HttpError(413,'Catálogo demasiado amplio; usa filtros o la consulta paginada.','catalog_load_limit');
  const pageRows=base.slice(0,limit),map=new Map(pageRows.map(p=>[p.id,{id:p.id,name:p.name,brand:p.brand,variant:p.variant,categoryId:p.category_id,categoryName:p.category_name,contentValue:num(p.content_value),contentUnit:p.content_unit,baseUnit:p.base_unit,barcode:p.barcode,active:Boolean(p.active),suppliers:[],costCenters:[]}]));
  for(const s of relations){const p=map.get(s.product_id);if(p)p.suppliers.push({id:s.id,supplierId:s.supplier_id,supplierName:s.supplier_name_display,supplierSku:s.supplier_sku,supplierProductName:s.supplier_name,orderUnit:s.order_unit,unitsPerOrderUnit:num(s.units_per_order_unit,1)||1,minimumQuantity:num(s.minimum_quantity),quantityMultiple:num(s.quantity_multiple,1)||1,lastGrossUnitPrice:num(s.last_gross_unit_price)})}
  for(const c of centers){const p=map.get(c.product_id);if(p)p.costCenters.push({id:c.id,locationId:c.location_id,locationName:c.location_name,name:c.name,code:c.code})}
  const products=[...map.values()];
  if(!paged){const sort=new Map(pageRows.map(p=>[p.id,num(p.sort_order)]));products.sort((a,b)=>Number(b.active)-Number(a.active)||sort.get(a.id)-sort.get(b.id)||a.name.localeCompare(b.name,'es')||a.id.localeCompare(b.id))}
  return{products,page:{limit,hasMore,nextCursor:hasMore?pageRows.at(-1).id:''},...(env.LOCAL_METRICS==='true'?{metrics}:{})};
}
