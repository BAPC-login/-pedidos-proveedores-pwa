// Synthetic local workerd only. No Cloudflare account or remote database.
import assert from 'node:assert/strict';
import {Miniflare} from 'miniflare';
import {readCatalog} from '../worker/src/api/catalog-read-v111.js';
import {readCatalog as baseline} from './fixtures/catalog-read-v111-baseline.mjs';
const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("local")}}',host:'127.0.0.1',port:0,d1Databases:{DB:'catalog-amplification-synthetic'},d1Persist:false});
try{
 const db=await mf.getD1Database('DB');
 const ddl=[
 'CREATE TABLE products(id TEXT PRIMARY KEY,org_id TEXT,name TEXT,brand TEXT,variant TEXT,content_value REAL,content_unit TEXT,base_unit TEXT,barcode TEXT,active INTEGER,category_id TEXT)',
 'CREATE TABLE categories(id TEXT PRIMARY KEY,org_id TEXT,name TEXT,sort_order INTEGER)',
 'CREATE TABLE suppliers(id TEXT PRIMARY KEY,org_id TEXT,name TEXT)',
 'CREATE TABLE supplier_products(id TEXT PRIMARY KEY,org_id TEXT,product_id TEXT,supplier_id TEXT,supplier_sku TEXT,supplier_name TEXT,order_unit TEXT,units_per_order_unit REAL,minimum_quantity REAL,quantity_multiple REAL,last_gross_unit_price REAL,active INTEGER,UNIQUE(supplier_id,product_id))',
 'CREATE TABLE product_cost_centers(org_id TEXT,product_id TEXT,cost_center_id TEXT,PRIMARY KEY(product_id,cost_center_id))',
 'CREATE TABLE cost_centers(id TEXT PRIMARY KEY,org_id TEXT,location_id TEXT,name TEXT,code TEXT,active INTEGER)',
 'CREATE TABLE locations(id TEXT PRIMARY KEY,org_id TEXT,name TEXT)',
 'CREATE INDEX idx_products_org_active ON products(org_id,active,name)',
 'CREATE INDEX idx_supplier_products_supplier ON supplier_products(org_id,supplier_id,active)',
 'CREATE INDEX idx_supplier_products_product ON supplier_products(org_id,product_id,active)',
 'CREATE INDEX idx_supplier_products_hotpath ON supplier_products(org_id,supplier_id,active,product_id)',
 'CREATE INDEX idx_product_cost_centers_center ON product_cost_centers(org_id,cost_center_id,product_id)',
 'CREATE INDEX idx_cost_centers_location ON cost_centers(org_id,location_id,active,name)'
 ];
 await db.batch(ddl.map(sql=>db.prepare(sql)));
 for(const org of ['a','b']){
  await db.batch([
   db.prepare('INSERT INTO locations VALUES(?,?,?)').bind(org+'l1',org,'Local 1'),
   db.prepare('INSERT INTO locations VALUES(?,?,?)').bind(org+'l2',org,'Local 2'),
   db.prepare('INSERT INTO cost_centers VALUES(?,?,?,?,?,1)').bind(org+'c1',org,org+'l1','Bar','BAR'),
   db.prepare('INSERT INTO cost_centers VALUES(?,?,?,?,?,1)').bind(org+'c2',org,org+'l2','Cocina','COC'),
   db.prepare('INSERT INTO categories VALUES(?,?,?,1)').bind(org+'cat',org,'Bebidas'),
   ...[1,2].map(i=>db.prepare('INSERT INTO suppliers VALUES(?,?,?)').bind(org+'s'+i,org,'Proveedor '+i))
  ]);
  const n=org==='a'?1100:300;
  for(let start=0;start<n;start+=25){
   const batch=[];
   for(let i=start;i<Math.min(start+25,n);i++){
    const id=org+'p'+String(i).padStart(5,'0');
    batch.push(db.prepare("INSERT INTO products VALUES(?,?,?,'Marca','',1,'UN','UN','',1,?)").bind(id,org,'Producto '+i,org+'cat'));
    for(const j of [1,2])batch.push(db.prepare("INSERT INTO supplier_products VALUES(?,?,?,?,'','Producto','CAJA',6,1,1,100,1)").bind(id+'s'+j,org,id,org+'s'+j));
    batch.push(db.prepare('INSERT INTO product_cost_centers VALUES(?,?,?)').bind(org,id,org+(i%2?'c1':'c2')));
   }
   await db.batch(batch);
  }
 }
 const actor={orgId:'a',locationScope:['*']},scoped={...actor,locationScope:['al1']};
 const env={DB:db,LOCAL_METRICS:'true'};
 const cases=[
  {name:'legacy full',actor,q:'',paged:false,budget:40000},
  {name:'page 100',actor,q:'limit=100',paged:true,budget:10000},
  {name:'scoped page',actor:scoped,q:'limit=60',paged:true,budget:10000},
  {name:'supplier and center',actor:scoped,q:'supplierId=as2&costCenterId=ac1&limit=60',paged:true,budget:15000},
  {name:'single product',actor,q:'productId=ap01099&limit=1',paged:true,budget:2000}
 ];
 for(const c of cases){
  const url=new URL('https://local.invalid/?'+c.q);
  const old=await baseline(env,c.actor,url,{paged:c.paged});
  const next=await readCatalog(env,c.actor,url,{paged:c.paged});
  const {metrics:o,...ov}=old,{metrics:n,...nv}=next;
  assert.deepEqual(nv,ov,c.name+' output mismatch');
  assert.equal(n.statements,1);
  assert.ok(Number.isFinite(o.rowsRead)&&Number.isFinite(n.rowsRead),c.name+' missing metadata');
  assert.equal(n.rowsWritten,0);
  assert.ok(n.rowsRead<=c.budget,c.name+' budget '+JSON.stringify(n));
  assert.ok(n.rowsRead<=o.rowsRead,c.name+' read regression '+JSON.stringify({o,n}));
  console.log('D1_AMPLIFICATION_COMPARISON '+JSON.stringify({case:c.name,products:nv.products.length,before:o,after:n,reduction:o.rowsRead?1-n.rowsRead/o.rowsRead:null}));
 }
}finally{await mf.dispose()}
console.log('Synthetic local D1 baseline equivalence and read budgets PASS');
