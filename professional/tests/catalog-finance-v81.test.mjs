import assert from 'node:assert/strict';
import fs from 'node:fs';

const read=path=>fs.readFileSync(new URL(`../${path}`,import.meta.url),'utf8');
const catalog=read('web/app-catalog.js');
const dashboard=read('web/app-operations-dashboard.js');
const professional=read('web/app-professional.js');
const sw=read('web/sw.js');
const icon=read('web/icon.svg');
const productInsights=read('worker/src/api/product-insights-v81.js');
const financeDashboard=read('worker/src/api/dashboard-finance-v81.js');
const procurementWorker=read('worker/src/worker-procurement.js');
const catalogRoutes=read('worker/src/routes/catalog.js');
const procurementRoutes=read('worker/src/routes/procurement.js');
const combined=read('../worker/src/combined.js');

assert.match(catalog,/const LIST_PAGE=48,MOBILE_PAGE=28,MATRIX_PRODUCTS=32,MATRIX_SUPPLIERS=36/,'catalog must bound mounted products and supplier matrix size');
assert.match(catalog,/IntersectionObserver/,'catalog images must hydrate on demand');
assert.match(catalog,/size=view==='matrix'\?MATRIX_PRODUCTS/,'matrix must append bounded batches without hiding later products');
assert.match(catalog,/IntersectionObserver\(entries=>/,'matrix must progressively load when approaching the bottom');
assert.match(catalog,/\/insights\?months=12/,'catalog must expose product history');
assert.match(catalog,/\/manual-price`/,'catalog must expose guarded manual last-price editing');
assert.match(productInsights,/manual_price_locked_by_invoice/,'manual price must lock after invoice evidence exists');
assert.match(productInsights,/price_history/,'manual and invoice price history must remain traceable');
assert.match(productInsights,/invoiceCount\?lockedPrice:requestedPrice\|\|currentPrice/,'supplier edits must preserve invoice-backed prices');
assert.match(catalogRoutes,/product-insights/,'product history must route through canonical catalog domain');
assert.match(catalogRoutes,/product-price/,'manual price must route through canonical catalog domain');

assert.match(dashboard,/\/api\/dashboard\/finance-v81/,'dashboard must request canonical finance projection data');
assert.match(dashboard,/Fondos transferidos/,'dashboard must visualize transferred funds');
assert.match(dashboard,/Cargos proyectados/,'dashboard must visualize projected charges');
assert.match(dashboard,/function orderActionMenu/,'dashboard refactor must preserve order actions');
assert.match(dashboard,/export async function refreshNotifications/,'dashboard refactor must preserve notifications');
assert.match(dashboard,/function enhanceReception/,'dashboard refactor must preserve reception enhancements');
assert.match(dashboard,/initializeOperationalUpgradeV40/,'dashboard refactor must preserve operational initialization');
assert.match(financeDashboard,/payment_documents/,'finance dashboard must derive transferred funds from payment documents');
assert.match(financeDashboard,/payment_allocations/,'finance dashboard must account for allocated payments');
assert.match(financeDashboard,/next60Days/,'finance dashboard must expose upcoming obligations');
assert.match(procurementRoutes,/dashboard-finance/,'finance dashboard must route through procurement domain');
assert.match(procurementWorker,/manualPriceIntegrityV81:true/,'procurement health must expose price integrity contract');
assert.match(procurementWorker,/catalogMemorySafetyV81:true/,'procurement health must expose catalog memory safety contract');
assert.match(combined,/async function platformHealthResponse/,'top-level worker must own the public platform health normalization');
assert.match(combined,/r2Configured=Boolean\(env\.FILES\)/,'public health must read the deployed R2 binding directly');
assert.match(combined,/financeDashboardV81:true/,'public health must expose the v81 production feature contract');

assert.match(professional,/applyCurrentDensity/,'canonical professional bootstrap must own compact headers through the current architecture');
assert.match(professional,/\.v32-head,.v40-dashboard-head/,'compact header styling must cover catalog and dashboard');
assert.match(sw,/importScripts\('\.\/sw-release\.js'\)/,'service worker cache must be generated from the single current release manifest');
assert.match(sw,/deleteStaleNuvastoCaches/,'current cutover must remove every superseded Nuvasto cache instead of retaining a previous-version chain');
assert.match(icon,/rx="116"/,'Nuvasto icon must use an iOS-like rounded square');
assert.match(icon,/#718198/,'Nuvasto icon must retain a restrained sober accent');

console.log('catalog finance: ok');

// Reproduce the second-largest D1 hot path using synthetic rows only.
const {DatabaseSync}=await import('node:sqlite');
const {listCostCenters}=await import('../worker/src/api/catalog.js');
const db=new DatabaseSync(':memory:');
try{
 db.exec(`
 CREATE TABLE locations(id TEXT PRIMARY KEY,org_id TEXT,name TEXT);
 CREATE TABLE cost_centers(id TEXT PRIMARY KEY,org_id TEXT,location_id TEXT,name TEXT,code TEXT,active INTEGER);
 CREATE TABLE product_cost_centers(org_id TEXT,product_id TEXT,cost_center_id TEXT,PRIMARY KEY(product_id,cost_center_id));
 CREATE TABLE order_cost_centers(org_id TEXT,order_id TEXT PRIMARY KEY,cost_center_id TEXT);
 CREATE INDEX idx_product_cost_centers_center ON product_cost_centers(org_id,cost_center_id,product_id);
 CREATE INDEX idx_order_cost_centers_center ON order_cost_centers(org_id,cost_center_id,order_id);
 INSERT INTO locations VALUES('l1','a','Bar'),('l2','a','Cocina'),('l3','b','Otro');
 INSERT INTO cost_centers VALUES('c1','a','l1','Barra','BARRA',1),('c2','a','l1','Salón','SALON',0),('c3','a','l2','Cocina','COCINA',1),('c4','b','l3','Otro','BARRA',1);
 `);
 const p=db.prepare('INSERT INTO product_cost_centers VALUES(?,?,?)'),o=db.prepare('INSERT INTO order_cost_centers VALUES(?,?,?)');
 for(let i=0;i<600;i++)p.run('a','p'+i,'c1');
 for(let i=0;i<200;i++)o.run('a','o'+i,'c1');
 p.run('a','p0','c3');o.run('a','oc3','c3');p.run('b','pb','c4');o.run('b','ob','c4');
 const plans=[];
 const env={DB:{prepare(sql){return{bind(...args){return{async all(){plans.push(db.prepare('EXPLAIN QUERY PLAN '+sql).all(...args));return{results:db.prepare(sql).all(...args)}}}}}}}};
 const actor={orgId:'a',locationScope:['*']},url=q=>new URL('https://local.invalid/?'+q);
 const oldSql=`SELECT cc.id,cc.location_id,cc.name,cc.code,cc.active,l.name location_name,COUNT(DISTINCT pcc.product_id) product_count,COUNT(DISTINCT occ.order_id) order_count
 FROM cost_centers cc JOIN locations l ON l.id=cc.location_id LEFT JOIN product_cost_centers pcc ON pcc.cost_center_id=cc.id LEFT JOIN order_cost_centers occ ON occ.cost_center_id=cc.id
 WHERE cc.org_id=? AND (?='' OR cc.location_id=?) GROUP BY cc.id
 ORDER BY l.name COLLATE NOCASE, CASE cc.code WHEN 'BARRA' THEN 0 WHEN 'SALON' THEN 1 WHEN 'COCINA' THEN 2 ELSE 3 END,cc.name COLLATE NOCASE`;
 for(const scope of [['*'],['l1'],['l2'],[],['l3']])for(const locationId of ['','l1','l2','l3']){
  const expected=db.prepare(oldSql).all('a',locationId,locationId).filter(x=>scope.includes('*')||scope.includes(x.location_id)).map(x=>({id:x.id,locationId:x.location_id,locationName:x.location_name,name:x.name,code:x.code,active:Boolean(x.active),productCount:x.product_count,orderCount:x.order_count}));
  assert.deepEqual(await listCostCenters(env,{...actor,locationScope:scope},url('locationId='+locationId)),expected);
 }
 // Corrupt foreign-tenant links must never inflate counts.
 p.run('b','foreign-product','c1');o.run('b','foreign-order','c1');
 const centers=await listCostCenters(env,actor,url(''));
 assert.equal(centers.find(c=>c.id==='c1').productCount,600);
 assert.equal(centers.find(c=>c.id==='c1').orderCount,200);
 assert.equal(centers.find(c=>c.id==='c2').productCount,0);
 assert.equal(centers.find(c=>c.id==='c2').orderCount,0);
 for(const plan of plans){
  const detail=plan.map(x=>x.detail).join('\n');
  assert.match(detail,/SEARCH pcc USING COVERING INDEX idx_product_cost_centers_center \(org_id=\? AND cost_center_id=\?\)/);
  assert.match(detail,/SEARCH occ USING COVERING INDEX idx_order_cost_centers_center \(org_id=\? AND cost_center_id=\?\)/);
 }
 console.log('Cost center aggregation: 20 equivalent scope/filter cases, zero-count and cross-tenant negative cases, indexed independent counts PASS');
}finally{db.close()}

{
 const {secureFileHeaders}=await import('../worker/src/storage.js');
 for(const mime of ['text/html','image/svg+xml','application/javascript','application/xml']){
  const h=secureFileHeaders({content_type:mime,file_name:'qa.txt'});assert.equal(h.get('Content-Type'),'application/octet-stream');assert.match(h.get('Content-Disposition'),/^attachment/);assert.match(h.get('Cache-Control'),/no-store/);
 }
 assert.match(secureFileHeaders({content_type:'application/pdf',file_name:'qa.pdf'}).get('Content-Disposition'),/^inline/);
 console.log('P0 private file response PASS: unsafe types attachment, safe PDF preview, no-store');
}
