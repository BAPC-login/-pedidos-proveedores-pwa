import {reportQueryMetrics} from './query-metrics-v111.js';
import {HttpError} from '../core.js';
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
  // Construct only active filters. Scope remains server-authoritative.
  const where=['p.org_id=?'],args=[actor.orgId];
  if(cursor){where.push('p.id>?');args.push(cursor)}
  if(productId){where.push('p.id=?');args.push(productId)}
  if(q){where.push("(p.name LIKE '%'||?||'%' COLLATE NOCASE OR p.brand LIKE '%'||?||'%' COLLATE NOCASE OR p.barcode LIKE '%'||?||'%')");args.push(q,q,q)}
  if(supplier){where.push('EXISTS(SELECT 1 FROM supplier_products sp INDEXED BY idx_supplier_products_product WHERE sp.org_id=p.org_id AND sp.product_id=p.id AND sp.supplier_id=? AND sp.active=1)');args.push(supplier)}
  const visible=all?'':' AND instr(\',\'||?||\',\',\',\'||cc.location_id||\',\')>0';
  if(center){where.push('EXISTS(SELECT 1 FROM product_cost_centers pc INDEXED BY sqlite_autoindex_product_cost_centers_1 CROSS JOIN cost_centers cc ON cc.id=pc.cost_center_id AND cc.org_id=pc.org_id WHERE pc.org_id=p.org_id AND pc.product_id=p.id AND pc.cost_center_id=? AND cc.active=1'+visible+')');args.push(center);if(!all)args.push(scopeText)}
  if(!all){where.push('EXISTS(SELECT 1 FROM product_cost_centers pc INDEXED BY sqlite_autoindex_product_cost_centers_1 CROSS JOIN cost_centers cc ON cc.id=pc.cost_center_id AND cc.org_id=pc.org_id WHERE pc.org_id=p.org_id AND pc.product_id=p.id AND cc.active=1'+visible+')');args.push(scopeText)}
  // One statement = one snapshot. Materialize once, then use existing product indexes
  // and force selected -> relation -> dimension lookup order. No Cartesian joins.
  // The existing PRIMARY KEY(product_id,cost_center_id) from migration 0005
  // must drive center lookups; the org-leading index otherwise scans the tenant per product.
  // Return individual tagged rows, not a potentially oversized aggregate JSON value.
  const sql=`WITH selected AS MATERIALIZED (
    SELECT p.id,p.name,p.brand,p.variant,p.content_value,p.content_unit,p.base_unit,p.barcode,p.active,p.category_id,c.name category_name,c.sort_order
    FROM products p LEFT JOIN categories c ON c.id=p.category_id AND c.org_id=p.org_id
    WHERE ${where.join(' AND ')} ORDER BY p.id LIMIT ?
  ), supplier_rows AS (
    SELECT p.id product_id,sp.id,sp.supplier_id,sp.supplier_sku,sp.supplier_name,sp.order_unit,sp.units_per_order_unit,sp.minimum_quantity,sp.quantity_multiple,sp.last_gross_unit_price,s.name supplier_name_display
    FROM selected p CROSS JOIN supplier_products sp INDEXED BY idx_supplier_products_product ON sp.product_id=p.id AND sp.org_id=? AND sp.active=1${supplier?' AND sp.supplier_id=?':''}
    CROSS JOIN suppliers s ON s.id=sp.supplier_id AND s.org_id=sp.org_id
    ORDER BY p.id,sp.id LIMIT ?
  ), center_rows AS (
    SELECT pc.product_id,cc.id,cc.location_id,cc.name,cc.code,l.name location_name
    FROM selected p CROSS JOIN product_cost_centers pc INDEXED BY sqlite_autoindex_product_cost_centers_1 ON pc.product_id=p.id AND pc.org_id=?
    CROSS JOIN cost_centers cc ON cc.id=pc.cost_center_id AND cc.org_id=pc.org_id AND cc.active=1
    CROSS JOIN locations l ON l.id=cc.location_id AND l.org_id=cc.org_id
    WHERE 1=1${visible} ORDER BY p.id,cc.id LIMIT ?
  )
  SELECT 0 kind,id product_id,'' relation_id,json_object('id',id,'name',name,'brand',brand,'variant',variant,'content_value',content_value,'content_unit',content_unit,'base_unit',base_unit,'barcode',barcode,'active',active,'category_id',category_id,'category_name',category_name,'sort_order',sort_order) payload FROM selected
  UNION ALL SELECT 1,product_id,id,json_object('product_id',product_id,'id',id,'supplier_id',supplier_id,'supplier_sku',supplier_sku,'supplier_name',supplier_name,'order_unit',order_unit,'units_per_order_unit',units_per_order_unit,'minimum_quantity',minimum_quantity,'quantity_multiple',quantity_multiple,'last_gross_unit_price',last_gross_unit_price,'supplier_name_display',supplier_name_display) FROM supplier_rows
  UNION ALL SELECT 2,product_id,id,json_object('product_id',product_id,'id',id,'location_id',location_id,'name',name,'code',code,'location_name',location_name) FROM center_rows
  ORDER BY kind,product_id,relation_id`;
  const result=await env.DB.prepare(sql).bind(...args,limit+1,actor.orgId,...(supplier?[supplier]:[]),MAX_RELATIONS+1,actor.orgId,...(all?[]:[scopeText]),MAX_RELATIONS+1).all();
  const metrics=reportQueryMetrics(env,paged?'catalog.page':'catalog.legacy',started,[result]);
  const base=[],relations=[],centers=[];
  for(const row of rows(result)){const payload=JSON.parse(row.payload);if(row.kind===0)base.push(payload);else if(row.kind===1)relations.push(payload);else if(row.kind===2)centers.push(payload);else throw new Error('Invalid catalog row kind')}
  const hasMore=base.length>limit;
  if((!paged&&hasMore)||relations.length>MAX_RELATIONS||centers.length>MAX_RELATIONS)throw new HttpError(413,'Catálogo demasiado amplio; usa filtros o la consulta paginada.','catalog_load_limit');
  const pageRows=base.slice(0,limit),map=new Map(pageRows.map(p=>[p.id,{id:p.id,name:p.name,brand:p.brand,variant:p.variant,categoryId:p.category_id,categoryName:p.category_name,contentValue:num(p.content_value),contentUnit:p.content_unit,baseUnit:p.base_unit,barcode:p.barcode,active:Boolean(p.active),suppliers:[],costCenters:[]}]));
  for(const s of relations){const p=map.get(s.product_id);if(p)p.suppliers.push({id:s.id,supplierId:s.supplier_id,supplierName:s.supplier_name_display,supplierSku:s.supplier_sku,supplierProductName:s.supplier_name,orderUnit:s.order_unit,unitsPerOrderUnit:num(s.units_per_order_unit,1)||1,minimumQuantity:num(s.minimum_quantity),quantityMultiple:num(s.quantity_multiple,1)||1,lastGrossUnitPrice:num(s.last_gross_unit_price)})}
  for(const c of centers){const p=map.get(c.product_id);if(p)p.costCenters.push({id:c.id,locationId:c.location_id,locationName:c.location_name,name:c.name,code:c.code})}
  const products=[...map.values()];
  if(!paged){const sort=new Map(pageRows.map(p=>[p.id,num(p.sort_order)]));products.sort((a,b)=>Number(b.active)-Number(a.active)||sort.get(a.id)-sort.get(b.id)||a.name.localeCompare(b.name,'es')||a.id.localeCompare(b.id))}
  return{products,page:{limit,hasMore,nextCursor:hasMore?pageRows.at(-1).id:''},...(env.LOCAL_METRICS==='true'?{metrics}:{})};
}
