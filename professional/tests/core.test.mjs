import assert from 'node:assert/strict';
import {
  ORDER_TRANSITIONS,
  PLAN_LIMITS,
  canTransition,
  normalizeRut,
  planFor,
  routeMatch,
  sha256,
  slugify
} from '../worker/src/core.js';
import {hashPassword, verifyPassword} from '../worker/src/password.js';
import {normalizeInvoiceAnalysis} from '../worker/src/invoice-normalizer.js';

assert.equal(slugify('Comercializadora Castellón SpA'),'comercializadora-castellon-spa');
assert.deepEqual(routeMatch('/api/orders/123/transition','/api/orders/:id/transition'),{id:'123'});
assert.equal(routeMatch('/api/orders/123','/api/orders/:id/transition'),null);
assert.equal(canTransition('draft','requested'),true);
assert.equal(canTransition('draft','received'),false);
assert.deepEqual(ORDER_TRANSITIONS.closed,[]);
assert.equal(planFor('unknown'),PLAN_LIMITS.free);
assert.equal(normalizeRut('77.375.227-3'),'77.375.227-3');
assert.throws(()=>normalizeRut('77.375.227-4'));

const password = await hashPassword('Una-clave-segura-2026');
assert.equal(password.algorithm,'pbkdf2-sha256-100000');
assert.equal(await verifyPassword('Una-clave-segura-2026',password.salt,password.hash),true);
assert.equal(await verifyPassword('clave-incorrecta',password.salt,password.hash),false);
assert.equal((await sha256('pedidos-pro')).length,64);

const reconciliation=normalizeInvoiceAnalysis({invoice:{lines:[{sourceLine:'CC ZERO PET 6 X 1500 CC',invoiceQuantity:1,grossLineTotal:12000,confidence:.42}],warnings:[]}}, {products:[{productId:'coke-original',description:'Coca Cola Original 1.5 LT',unit:'CAJA (6)',orderedQty:1,unitsPerOrderUnit:6},{productId:'coke-zero',description:'Coca Cola Sin Azúcar 1.5 LT',unit:'CAJA (6)',orderedQty:1,unitsPerOrderUnit:6}],aliases:[{productId:'coke-zero',alias:'CC Zero 1500cc',confidence:.98,usageCount:12}]});
const reconciledLine=reconciliation.invoice.lines[0];
assert.equal(reconciledLine.productId,'coke-zero','supplier alias must resolve abbreviated invoice descriptions to the ordered product');
assert.equal(reconciledLine.packSize,6,'explicit invoice pack must be preserved');
assert.equal(reconciledLine.units,6,'invoice package quantity must normalize to base units');
assert.equal(reconciledLine.orderedFormatQty,1,'base units must reconcile to the order purchase format');
assert.equal(reconciledLine.grossUnitPrice,2000,'line total can remain a fallback when invoice-level arithmetic is unavailable');
assert.equal(reconciledLine.priceVerified,false,'a gross line value without printed invoice totals must not be presented as verified');
assert.equal(reconciledLine.priceSource,'document-line-fallback','unverified line pricing must expose its fallback provenance');
assert.equal(reconciledLine.matchMethod,'supplier-alias','learned supplier alias should be recorded as the match method');

console.log('professional core tests: OK');
{
 const {DatabaseSync}=await import('node:sqlite');
 const {resetPassword,updateUserProfile,createUser}=await import('../worker/src/auth.js');
 const database=new DatabaseSync(':memory:');
 database.exec(`
 CREATE TABLE users(id TEXT PRIMARY KEY,email TEXT UNIQUE,display_name TEXT,profile_json TEXT,password_salt TEXT,password_hash TEXT,password_algorithm TEXT,active INTEGER,updated_at TEXT,created_at TEXT);
 CREATE TABLE memberships(id TEXT PRIMARY KEY,org_id TEXT,user_id TEXT,role TEXT,location_scope TEXT,active INTEGER,created_at TEXT,updated_at TEXT);
 CREATE TABLE platform_owners(user_id TEXT PRIMARY KEY);
 CREATE TABLE sessions(id TEXT PRIMARY KEY,user_id TEXT,org_id TEXT,revoked_at TEXT);
 CREATE TABLE locations(id TEXT,org_id TEXT,active INTEGER);
 CREATE TABLE audit_logs(id TEXT,org_id TEXT,actor_user_id TEXT,actor_email TEXT,action TEXT,entity_type TEXT,entity_id TEXT,metadata_json TEXT,ip_hash TEXT,created_at TEXT);
 INSERT INTO users VALUES('shared','shared@example.invalid','Shared','{}','old','old','old',1,'',''),('local','local@example.invalid','Local','{}','old','old','old',1,'',''),('disabled','disabled@example.invalid','Disabled','{}','old','old','old',0,'',''),('owner','owner@example.invalid','Owner','{}','old','old','old',1,'','');
 INSERT INTO memberships VALUES('1','a','shared','receiver','["l"]',1,'',''),('2','b','shared','owner','["*"]',1,'',''),('3','a','local','receiver','["l"]',1,'',''),('4','a','owner','owner','["*"]',1,'','');
 INSERT INTO locations VALUES('l','a',1);
 INSERT INTO sessions VALUES('s1','shared','a',NULL),('s2','shared','b',NULL),('s3','local','a',NULL);
 `);
 const prepare=(sql,args=[])=>({bind(...values){return prepare(sql,values)},async first(){return database.prepare(sql).get(...args)},async run(){return {meta:database.prepare(sql).run(...args)}}});
 const env={DB:{prepare,async batch(statements){database.exec('BEGIN');try{const out=[];for(const stmt of statements)out.push(await stmt.run());database.exec('COMMIT');return out}catch(error){database.exec('ROLLBACK');throw error}}}};
 const actor={userId:'admin',orgId:'a',role:'admin',organization:{plan:'free'},locationScope:['l']};
 const request=body=>new Request('https://synthetic.invalid',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const credentials={password:'synthetic-password-123'};
 try{
  await assert.rejects(resetPassword(request(credentials),env,actor,'shared'),{code:'identity_authority_required'});
  await assert.rejects(updateUserProfile(request({displayName:'Other'}),env,actor,'shared'),{code:'identity_authority_required'});
  await assert.rejects(updateUserProfile(request({displayName:'Other'}),env,actor,'owner'),{code:'identity_authority_required'});
  assert.equal(database.prepare("SELECT password_hash FROM users WHERE id='shared'").get().password_hash,'old');
  assert.equal(database.prepare("SELECT COUNT(*) n FROM sessions WHERE revoked_at IS NOT NULL").get().n,0);
  await assert.rejects(createUser(request({email:'disabled@example.invalid',displayName:'Disabled',role:'receiver',locationScope:['l']}),env,actor),{code:'identity_disabled'});
  await resetPassword(request(credentials),env,actor,'local');
  assert.ok(database.prepare("SELECT revoked_at FROM sessions WHERE id='s3'").get().revoked_at);
  await resetPassword(request(credentials),env,{...actor,userId:'shared',role:'receiver'},'shared');
  assert.equal(database.prepare("SELECT COUNT(*) n FROM sessions WHERE user_id='shared' AND revoked_at IS NOT NULL").get().n,2);
  console.log('P0 identity boundary PASS: shared and owner changes denied, disabled identity preserved, local administration and global self-rotation preserved');
 }finally{database.close()}
}
