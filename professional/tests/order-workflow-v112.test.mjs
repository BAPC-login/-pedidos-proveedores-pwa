import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {historySql,noInvoiceArchiveSql,archiveDeadlineSql} from '../worker/src/api/order-archive-v112.js';
import {receptionPrefill} from '../web/reception-compact-v96.js';
import {navigationGroups} from '../web/navigation-model-v112.js';
import {listInvoiceCandidates,linkExistingInvoice} from '../worker/src/api/order-invoice-link-v112.js';
const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE orders(id TEXT PRIMARY KEY,org_id TEXT,location_id TEXT,supplier_id TEXT,status TEXT,revision INTEGER,delivery_date TEXT,emitted_at TEXT,sent_at TEXT,created_at TEXT,gross_total INTEGER);
CREATE TABLE order_cost_centers(org_id TEXT,order_id TEXT,cost_center_id TEXT);
CREATE TABLE invoices(id TEXT PRIMARY KEY,org_id TEXT,supplier_id TEXT,status TEXT,document_type TEXT,invoice_number TEXT,invoice_date TEXT,gross_total INTEGER);
CREATE TABLE invoice_order_links(id TEXT PRIMARY KEY,org_id TEXT,invoice_id TEXT,order_id TEXT,created_at TEXT,UNIQUE(invoice_id,order_id));
CREATE TABLE invoice_location_links(org_id TEXT,invoice_id TEXT,location_id TEXT);
INSERT INTO orders VALUES('old','a','l1','s','sent',1,'2020-01-01','2020-01-01',NULL,'2020-01-01',500);
INSERT INTO orders VALUES('future','a','l1','s','sent',1,'2099-01-01','2020-01-01',NULL,'2020-01-01',500);
INSERT INTO orders VALUES('draft','a','l1','s','draft',1,'2020-01-01',NULL,NULL,'2020-01-01',500);
INSERT INTO orders VALUES('early','a','l1','s','received',1,'2020-01-01','2020-01-01',NULL,'2020-01-01',500);
INSERT INTO orders VALUES('closed','a','l1','s','closed',1,'2099-01-01','2020-01-01',NULL,'2020-01-01',500);
INSERT INTO orders VALUES('outside','a','l2','s','sent',1,'2020-01-01','2020-01-01',NULL,'2020-01-01',500);
INSERT INTO invoices VALUES('i','a','s','review','33','123','2020-01-02',500),('late','a','s','review','33','124','2020-01-12',500),('other','b','s','review','33','125','2020-01-12',500),('wrong','a','other','review','33','126','2020-01-12',500),('multi','a','s','review','33','127','2020-01-12',500);
INSERT INTO invoice_order_links VALUES('lk','a','i','early','2020-01-02');
INSERT INTO invoice_location_links VALUES('a','i','l1'),('a','late','l1'),('b','other','l1'),('a','wrong','l1'),('a','multi','l1'),('a','multi','l2');`);
const get=()=>db.prepare("SELECT id,status,"+noInvoiceArchiveSql()+" aged FROM orders o WHERE "+historySql()+" ORDER BY id").all();
assert.deepEqual(get().map(x=>x.id),['closed','old','outside']);
assert.equal(db.prepare("SELECT "+archiveDeadlineSql()+" d FROM orders o WHERE id='old'").get().d,'2020-01-08');
const env={DB:{prepare(sql){return{bind(...args){const s=db.prepare(sql);return{first:async()=>s.get(...args),all:async()=>({results:s.all(...args)}),run:async()=>({meta:s.run(...args)})}}}}}};
const actor={orgId:'a',userId:'u',role:'owner',locationScope:['l1']};
const candidates=await listInvoiceCandidates(env,actor,'old',new URL('https://test.invalid/?q='));
assert.deepEqual(candidates.invoices.map(i=>i.id),['late']);
const req=(invoiceId,expectedRevision=1)=>new Request('https://test.invalid',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({invoiceId,expectedRevision})});
await assert.rejects(linkExistingInvoice(req('late',2),env,actor,'old'),/cambió/);
await assert.rejects(linkExistingInvoice(req('multi'),env,actor,'old'),/no elegible/);
const first=await linkExistingInvoice(req('late'),env,actor,'old');assert.equal(first.replayed,false);
assert.equal((await linkExistingInvoice(req('late'),env,actor,'old')).replayed,true);
assert.equal(get().find(x=>x.id==='old').status,'sent','late invoice must not restore active or mark received');
await assert.rejects(linkExistingInvoice(req('late'),env,actor,'outside'),/no encontrado/);
await assert.rejects(linkExistingInvoice(req('late'),env,actor,'future'),/no elegible/);
assert.equal(db.prepare('SELECT COUNT(*) n FROM invoices').get().n,5);
assert.equal(receptionPrefill({quantityOrdered:4,quantityReceived:1,unitsPerOrderUnit:6},{invoiced:12},true).quantity,1);
assert.equal(receptionPrefill({quantityOrdered:4,quantityReceived:1,unitsPerOrderUnit:6},null,true).quantity,0);
for(const role of ['owner','admin','receiver','finance','readonly']){const views=navigationGroups({role,purchaseContexts:true}).flatMap(g=>g.items.map(i=>i.view));assert.equal(new Set(views).size,views.length);assert.equal(views.includes('finance'),['owner','admin','finance'].includes(role))}
db.close();
console.log('v112: stable history, late invoice link, scope, editable receipt and canonical menu PASS');

{
 const {scopedOrderReference}=await import('../worker/src/api/operations-v41.js');
 const {DatabaseSync}=await import('node:sqlite'),fixture=new DatabaseSync(':memory:');
 fixture.exec("CREATE TABLE orders(id TEXT PRIMARY KEY,org_id TEXT,location_id TEXT);INSERT INTO orders VALUES('oa','a','a1'),('oa2','a','a2'),('ob','b','b1')");
 const env={DB:{prepare(sql){return{bind(...args){return{async first(){return fixture.prepare(sql).get(...args)}}}}}}};
 try{
  assert.equal((await scopedOrderReference(env,{orgId:'a',locationScope:['a1']},'oa')).id,'oa');
  await assert.rejects(scopedOrderReference(env,{orgId:'a',locationScope:['a1']},'oa2'),{status:404});
  await assert.rejects(scopedOrderReference(env,{orgId:'a',locationScope:['*']},'ob'),{status:404});
  await assert.rejects(scopedOrderReference(env,{orgId:'a',locationScope:[]},'oa'),{status:404});
  assert.equal((await scopedOrderReference(env,{orgId:'a',locationScope:['*']},'oa2')).id,'oa2');
  console.log('Order location reference PASS: same scope, wrong location, other organization, empty scope, owner');
 }finally{fixture.close()}
}
