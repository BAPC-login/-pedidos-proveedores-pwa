import {comparePurchaseOptions} from '../web/purchase-decision-v111.js';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {readCatalog} from '../worker/src/api/catalog-read-v111.js';
import {readCatalog as baselineCatalog} from './fixtures/catalog-read-v111-baseline.mjs';
import {invoiceVisibility,intersectScopes,signedAmount,signedSql,financeActor} from '../worker/src/api/finance-scope-v111.js';
import {getDashboardAnalyticsV40} from '../worker/src/api/analytics-v40.js';
import {identityOf,replayable} from '../web/app-session-scope-v111.js';
import {queryMetrics} from '../worker/src/api/query-metrics-v111.js';
import {createContext,listContexts,linkContext} from '../worker/src/api/purchase-contexts-v111.js';

const db=new DatabaseSync(':memory:');
const catalogPlans=[];
const adapt=(sql,params=[])=>({bind(...values){return adapt(sql,values)},all:async()=>{if(sql.includes('WITH selected AS MATERIALIZED'))catalogPlans.push(db.prepare('EXPLAIN QUERY PLAN '+sql).all(...params));return {results:db.prepare(sql).all(...params)}},first:async()=>db.prepare(sql).get(...params),run:async()=>({meta:db.prepare(sql).run(...params)}),sql,params});
const env={DB:{prepare:sql=>adapt(sql),batch:async statements=>{db.exec('SAVEPOINT adapter_batch');try{const result=[];for(const statement of statements){result.push(/^\s*(SELECT|WITH|PRAGMA)/i.test(statement.sql)?await statement.all():await statement.run())}db.exec('RELEASE adapter_batch');return result}catch(e){db.exec('ROLLBACK TO adapter_batch; RELEASE adapter_batch');throw e}}}};
db.exec(`
CREATE TABLE organizations(id TEXT PRIMARY KEY);
CREATE TABLE locations(id TEXT PRIMARY KEY,org_id TEXT,name TEXT,active INTEGER);
CREATE TABLE cost_centers(id TEXT PRIMARY KEY,org_id TEXT,location_id TEXT,name TEXT,code TEXT,active INTEGER);
CREATE TABLE categories(id TEXT PRIMARY KEY,org_id TEXT,name TEXT,sort_order INTEGER);
CREATE TABLE products(id TEXT PRIMARY KEY,org_id TEXT,name TEXT,brand TEXT,variant TEXT,content_value REAL,content_unit TEXT,base_unit TEXT,barcode TEXT,active INTEGER,category_id TEXT);
CREATE TABLE supplier_products(id TEXT PRIMARY KEY,org_id TEXT,product_id TEXT,supplier_id TEXT,supplier_sku TEXT,supplier_name TEXT,order_unit TEXT,units_per_order_unit REAL,minimum_quantity REAL,quantity_multiple REAL,last_gross_unit_price REAL,active INTEGER);
CREATE TABLE product_cost_centers(org_id TEXT,product_id TEXT,cost_center_id TEXT,PRIMARY KEY(product_id,cost_center_id));
CREATE INDEX idx_supplier_products_product ON supplier_products(org_id,product_id,active);
CREATE INDEX idx_supplier_products_supplier ON supplier_products(org_id,supplier_id,active);
CREATE INDEX idx_product_cost_centers_center ON product_cost_centers(org_id,cost_center_id,product_id);
CREATE INDEX idx_products_org_active ON products(org_id,active,name);
CREATE TABLE suppliers(id TEXT PRIMARY KEY,org_id TEXT,name TEXT);
CREATE TABLE orders(id TEXT PRIMARY KEY,org_id TEXT,location_id TEXT,supplier_id TEXT,status TEXT,emitted_at TEXT,created_at TEXT,gross_total INTEGER);
CREATE TABLE order_cost_centers(org_id TEXT,order_id TEXT,cost_center_id TEXT);
CREATE TABLE order_items(order_id TEXT,product_id TEXT);
CREATE TABLE invoices(id TEXT PRIMARY KEY,org_id TEXT,supplier_id TEXT,document_type TEXT,invoice_date TEXT,gross_total INTEGER,status TEXT);
CREATE TABLE invoice_lines(invoice_id TEXT,product_id TEXT,gross_line_total INTEGER);
CREATE TABLE invoice_order_links(org_id TEXT,invoice_id TEXT,order_id TEXT);
CREATE TABLE invoice_location_links(org_id TEXT,invoice_id TEXT,location_id TEXT);
CREATE TABLE audit_logs(id TEXT PRIMARY KEY,org_id TEXT,actor_user_id TEXT,actor_email TEXT,action TEXT,entity_type TEXT,entity_id TEXT,metadata_json TEXT,ip_hash TEXT,created_at TEXT);
INSERT INTO organizations VALUES('a'),('b');
INSERT INTO locations VALUES('l1','a','Local 1',1),('l2','a','Local 2',1),('l3','b','Otro',1);
INSERT INTO cost_centers VALUES('c1','a','l1','Bar','B',1),('c2','a','l2','Cocina','C',1),('c3','b','l3','Otro','X',1);
INSERT INTO categories VALUES('cat','a','Bebidas',1);
INSERT INTO suppliers VALUES('s1','a','Proveedor 1'),('s2','a','Proveedor 2'),('s3','b','Otro');
`);
const insert=db.prepare("INSERT INTO products VALUES(?,? ,?,'Marca','','1','un','unidad','',1,'cat')");
const relation=db.prepare("INSERT INTO supplier_products VALUES(?,?,?,?,'','Producto','CAJA',6,0,1,100,1)");
const center=db.prepare('INSERT INTO product_cost_centers VALUES(?,?,?)');
db.exec('BEGIN');
for(let i=0;i<1100;i++){const id='p'+String(i).padStart(4,'0');insert.run(id,'a','Producto '+i);relation.run(id+'-a','a',id,'s1');relation.run(id+'-b','a',id,'s2');center.run('a',id,i<1000?'c1':'c2')}
insert.run('other','b','Otro');relation.run('other-x','b','other','s3');center.run('b','other','c3');db.exec('COMMIT');
const actor={orgId:'a',userId:'qa',role:'owner',locationScope:['*']},scoped={...actor,locationScope:['l1']};
const url=q=>new URL('https://test.invalid/?'+q);
const legacy=await readCatalog(env,actor,url(''));assert.equal(legacy.products.length,1100);assert.equal(legacy.products.reduce((n,p)=>n+p.suppliers.length,0),2200);
assert.equal((await readCatalog(env,scoped,url(''))).products.length,1000);
assert.equal((await readCatalog(env,scoped,url('costCenterId=c2'))).products.length,0);
assert.equal((await readCatalog(env,{...actor,locationScope:[]},url(''))).products.length,0);
const ids=new Set();let cursor='',pageCount=0;
do{const result=await readCatalog(env,actor,url('limit=100&cursor='+cursor),{paged:true});for(const product of result.products){assert.equal(product.suppliers.length,2);assert.ok(!ids.has(product.id));ids.add(product.id)}cursor=result.page.nextCursor;pageCount++}while(cursor);
assert.equal(ids.size,1100);assert.equal(pageCount,11);
assert.equal((await readCatalog(env,actor,url('productId=p1099&limit=1'),{paged:true})).products[0].id,'p1099');
assert.equal((await readCatalog(env,scoped,url('supplierId=s2&costCenterId=c1&q=Producto&limit=10'),{paged:true})).products.every(p=>p.suppliers.length===1&&p.suppliers[0].supplierId==='s2'&&p.costCenters.every(c=>c.locationId==='l1')),true);
assert.equal((await readCatalog(env,scoped,url('supplierId=s3'))).products.length,0);
assert.equal((await readCatalog(env,scoped,url('productId=p1099'))).products.length,0);
assert.equal((await readCatalog(env,actor,url('productId=other'))).products.length,0);
assert.ok(catalogPlans.length>=12);
for(const plan of catalogPlans){
  const details=plan.map(r=>r.detail);
  assert.equal(details.filter(d=>d==='MATERIALIZE selected').length,1,details.join('\n'));
  assert.ok(details.some(d=>/SEARCH sp USING INDEX.*product_id=\?/.test(d)),details.join('\n'));
  assert.ok(details.some(d=>/SEARCH pc USING INDEX.*product_id=\?/.test(d)),details.join('\n'));
}
// Keep the expensive historical SQL out of the large-fixture combinatorial loop.
// The 1100-product candidate and pagination assertions above remain unchanged;
// real D1 amplification comparisons on 1400 products live in the local workerd test.
// Use a reversible representative subset for exhaustive functional equivalence.
db.exec('SAVEPOINT equivalence_fixture');
let equivalenceCount=0;
try{
 const keep=['p0000','p0001','p0002','p0010','p0011','p0050','p0051','p0099','p0999','p1000','p1001','p1098','p1099','other'];
 const marks=keep.map(()=>'?').join(',');
 for(const table of ['supplier_products','product_cost_centers'])db.prepare('DELETE FROM '+table+' WHERE product_id NOT IN ('+marks+')').run(...keep);
 db.prepare('DELETE FROM products WHERE id NOT IN ('+marks+')').run(...keep);
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM products').get().n,keep.length);
 for(const a of [actor,scoped,{...actor,locationScope:['l2']},{...actor,locationScope:[]}]){
  for(const q of ['', 'q=Producto 1','q=no-such-product','supplierId=s2','supplierId=s3','costCenterId=c1','costCenterId=c2','productId=p1099','q=Producto&supplierId=s1&costCenterId=c1','limit=1&cursor=p0050','limit=100&cursor=p1098']){
   for(const paged of [true,false]){
    const u=url(q);assert.deepEqual(await readCatalog(env,a,u,{paged}),await baselineCatalog(env,a,u,{paged}),'catalog equivalence '+JSON.stringify({scope:a.locationScope,q,paged}));equivalenceCount++;
   }
  }
 }
 assert.equal(equivalenceCount,88);
 for(const plan of catalogPlans){
  const details=plan.map(r=>r.detail);
  assert.equal(details.filter(d=>d==='MATERIALIZE selected').length,1,details.join('\n'));
  assert.ok(details.some(d=>/SEARCH sp USING INDEX.*product_id=\?/.test(d)),details.join('\n'));
  assert.ok(details.some(d=>/SEARCH pc USING INDEX.*product_id=\?/.test(d)),details.join('\n'));
 }
}finally{db.exec('ROLLBACK TO equivalence_fixture; RELEASE equivalence_fixture')}
assert.equal(db.prepare('SELECT COUNT(*) AS n FROM products WHERE org_id=?').get('a').n,1100);
console.log('Catalog plan and 88 baseline-equivalence cases PASS: bounded reference fixture, large candidate and indexed relations');
assert.deepEqual(intersectScopes(['l1'],['*']),['l1']);assert.deepEqual(intersectScopes(['*'],['l2']),['l2']);assert.deepEqual(intersectScopes(['l1'],['l2']),[]);
assert.equal(signedAmount('61',500),-500);assert.equal(signedAmount('33',500),500);
await assert.rejects(financeActor(env,scoped,{organizationWide:true}),/alcance/);
db.exec(`
INSERT INTO orders VALUES('o1','a','l1','s1','closed','2026-11-28T04:00:00Z','2026-11-28T04:00:00Z',1000),('o2','a','l1','s1','closed','2026-11-28T05:00:00Z','2026-11-28T05:00:00Z',1000),('o3','a','l2','s1','sent','2026-11-28T06:00:00Z','2026-11-28T06:00:00Z',500);
INSERT INTO order_cost_centers VALUES('a','o1','c1'),('a','o2','c1'),('a','o3','c2');
INSERT INTO order_items VALUES('o1','p0000'),('o2','p0000'),('o3','p1099');
INSERT INTO invoices VALUES('i1','a','s1','33','2026-11-28',1000,'review'),('i2','a','s1','61','2026-11-28',200,'review'),('mixed','a','s1','33','2026-11-28',500,'review'),('void','a','s1','33','2026-11-28',800,'void');
INSERT INTO invoice_lines VALUES('i1','p0000',1000),('i2','p0000',200),('mixed','p1099',500),('void','p0000',800);
INSERT INTO invoice_order_links VALUES('a','i1','o1'),('a','i1','o2'),('a','i2','o1'),('a','mixed','o3');
INSERT INTO invoice_location_links VALUES('a','i1','l1'),('a','i2','l1'),('a','mixed','l1'),('a','mixed','l2');
`);
const visibility=invoiceVisibility(scoped);
assert.deepEqual(db.prepare('SELECT id FROM invoices i WHERE i.org_id=? AND '+visibility.where+' ORDER BY id').all('a',...visibility.params).map(x=>x.id),['i1','i2']);
const analytics=await getDashboardAnalyticsV40(env,scoped,url('from=2026-11-28&to=2026-11-28'));
assert.equal(analytics.metrics.spend,800);
assert.equal(analytics.costCenterSpend[0].spend,800,'same center must not duplicate invoice linked to two orders');
assert.equal(analytics.productOrderRank[0].orderCount,2);
assert.equal(analytics.monthly[0].spend,800);
db.exec("ALTER TABLE orders ADD COLUMN folio TEXT;UPDATE orders SET folio=id;ALTER TABLE invoices ADD COLUMN invoice_number TEXT;UPDATE invoices SET invoice_number=id");
for(const [detail,entity,count,total] of [['orders','',2,2000],['product','p0000',2,2000],['category','cat',2,2000],['invoices','',2,800],['positive','',1,1000],['supplier','s1',2,800],['categorySpend','Bebidas',2,800],['centerSpend','Bar',2,800],['month','2026-11',2,800]]){
 const result=(await getDashboardAnalyticsV40(env,scoped,url('from=2026-11-28&to=2026-11-28&detail='+detail+'&entity='+encodeURIComponent(entity)))).detail;
 assert.equal(result.rows.length,count,'drill count '+detail);assert.equal(result.rows.reduce((sum,row)=>sum+row.amount,0),total,'drill total '+detail);
}
db.exec(readFileSync(new URL('../migrations/0015_purchase_contexts.sql',import.meta.url),'utf8'));
const req=body=>new Request('https://test.invalid',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
const event=await createContext(req({name:'QA Event',locationId:'l1',kind:'event',startsOn:'2026-11-28',endsOn:'2026-11-29',budgetClp:3000}),env,actor);
await linkContext(req({kind:'order',entityId:'o1'}),env,actor,event.id);
await linkContext(req({kind:'order',entityId:'o1'}),env,actor,event.id);
await linkContext(req({kind:'invoice',entityId:'i1'}),env,actor,event.id);
await linkContext(req({kind:'invoice',entityId:'i2'}),env,actor,event.id);
await assert.rejects(linkContext(req({kind:'invoice',entityId:'mixed'}),env,actor,event.id),/exclusiva/);
await assert.rejects(linkContext(req({kind:'order',entityId:'o3'}),env,actor,event.id),/fuera/);
const context=(await listContexts(env,scoped,url(''))).contexts[0];
assert.equal(context.orderedTotal,1000);assert.equal(context.billedTotal,800);assert.equal(context.orderCount,1);assert.equal(context.invoiceCount,2);
assert.equal((await listContexts(env,{...actor,locationScope:['l2']},url(''))).contexts.length,0);
assert.equal(identityOf({organization:{id:'a'},user:{id:'u'}}).orgId,'a');
assert.deepEqual(replayable([{id:'a',orgId:'a',userId:'u'},{id:'b',orgId:'b',userId:'u'},{id:'legacy'},{id:'c',orgId:'a',userId:'other'}],{orgId:'a',userId:'u'}).map(x=>x.id),['a']);
assert.equal(queryMetrics('x',performance.now(),[{meta:{rows_read:12,rows_written:0}},{meta:{rows_read:20,rows_written:2}}]).rowsRead,32);
assert.equal(queryMetrics('x',performance.now(),[{}]).rowsRead,null,'missing instrumentation is not zero reads');
const choices=comparePurchaseOptions([{id:'a',supplierName:'A',unitsPerOrderUnit:6,minimumQuantity:2,quantityMultiple:1,lastGrossUnitPrice:100},{id:'b',supplierName:'B',unitsPerOrderUnit:10,minimumQuantity:0,quantityMultiple:1,lastGrossUnitPrice:110},{id:'c',supplierName:'C',unitsPerOrderUnit:1,quantityMultiple:1,lastGrossUnitPrice:0}],11);
assert.equal(choices[0].estimatedGross,1200);assert.equal(choices[0].physicalUnits,12);assert.equal(choices[2].estimatedGross,null);
db.close();
console.log('v111: 1100 products/2200 relationships, tenant scope, signed analytics, event budgets, offline isolation and metrics PASS');
