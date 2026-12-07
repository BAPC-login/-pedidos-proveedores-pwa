import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import aiWorker from '../../worker/src/index.js';
import {monthKey,sha256} from '../worker/src/core.js';

const metric='ai_legacy_provider_attempts';
const url='https://synthetic.invalid';
const token='fixture-session-A';
const tokenB='fixture-session-B';
async function fixture({role='receiver',used=0,failBudget=false,providerStatus=200}={}){
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE sessions(id TEXT, user_id TEXT, org_id TEXT, token_hash TEXT, created_at TEXT,last_seen_at TEXT,revoked_at TEXT);
    CREATE TABLE users(id TEXT,email TEXT,display_name TEXT,profile_json TEXT,active INTEGER);
    CREATE TABLE memberships(id TEXT,user_id TEXT,org_id TEXT,role TEXT,location_scope TEXT,active INTEGER);
    CREATE TABLE organizations(id TEXT,name TEXT,slug TEXT,plan TEXT,status TEXT);
    CREATE TABLE platform_owners(user_id TEXT);
    CREATE TABLE orders(id TEXT,org_id TEXT,location_id TEXT);
    CREATE TABLE usage_counters(org_id TEXT,month_key TEXT,metric TEXT,quantity INTEGER,updated_at TEXT,PRIMARY KEY(org_id,month_key,metric));
    INSERT INTO users VALUES('user-a','fixture@example.invalid','Fixture','{}',1),('user-b','fixture-b@example.invalid','Fixture B','{}',1);
    INSERT INTO organizations VALUES('org-a','Fixture A','fixture-a','free','active'),('org-b','Fixture B','fixture-b','free','active');
    INSERT INTO orders VALUES('order-a','org-a','local-a'),('order-b','org-b','local-b'),('order-other-local','org-a','local-other');
  `);
  const stamp=new Date().toISOString();
  sqlite.prepare('INSERT INTO sessions VALUES(?,?,?,?,?,?,NULL)').run('session-a','user-a','org-a',await sha256(token),stamp,stamp);
  sqlite.prepare('INSERT INTO memberships VALUES(?,?,?,?,?,1)').run('member-a','user-a','org-a',role,'["local-a"]');
  sqlite.prepare('INSERT INTO sessions VALUES(?,?,?,?,?,?,NULL)').run('session-b','user-b','org-b',await sha256(tokenB),stamp,stamp);
  sqlite.prepare('INSERT INTO memberships VALUES(?,?,?,?,?,1)').run('member-b','user-b','org-b','receiver','["local-b"]');
  if(used)sqlite.prepare('INSERT INTO usage_counters VALUES(?,?,?,?,?)').run('org-a',monthKey(),metric,used,stamp);
  const env={ENVIRONMENT:'test',GEMINI_API_KEY:'synthetic-not-a-secret',DB:{prepare(sql){
    if(failBudget&&sql.includes('usage_counters'))throw new Error('synthetic quota storage unavailable');
    const statement=sqlite.prepare(sql);
    return {bind(...args){return {
      async first(){return statement.get(...args)??null},
      async run(){return {meta:{changes:Number(statement.run(...args).changes)}}}
    }}};
  }}};
  let calls=0;
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async input=>{
    assert.equal(new URL(String(input)).hostname,'generativelanguage.googleapis.com');
    calls++;
    return providerStatus===200?Response.json({candidates:[{content:{parts:[{text:'{"items":[],"totals":{}}'}]}}]}):Response.json({error:{message:'synthetic provider failure'}},{status:providerStatus});
  };
  return {env,calls:()=>calls,used:(orgId='org-a')=>Number(sqlite.prepare('SELECT quantity FROM usage_counters WHERE org_id=? AND month_key=? AND metric=?').get(orgId,monthKey(),metric)?.quantity||0),close(){globalThis.fetch=originalFetch;sqlite.close()}};
}
function request({session=token,context={organizationId:'org-a',orderId:'order-a'},origin}={}){
  const form=new FormData();
  form.set('file',new File(['synthetic invoice'],'fixture.pdf',{type:'application/pdf'}));
  form.set('context',JSON.stringify(context));
  const headers=new Headers();
  if(session)headers.set('Authorization','Bearer '+session);
  if(origin)headers.set('Origin',origin);
  return new Request(url+'/v1/invoices/analyze',{method:'POST',headers,body:form});
}
async function run(options,fn){const f=await fixture(options);try{await fn(f)}finally{f.close()}}
test('A-01 anonymous request is rejected before Gemini',()=>run({},async f=>{
  const response=await aiWorker.fetch(request({session:null}),f.env);
  assert.equal(response.status,401);
  assert.equal(f.calls(),0);
  assert.equal(f.used(),0);
}));
test('invalid session and insufficient role never call Gemini',()=>run({role:'readonly'},async f=>{
  assert.equal((await aiWorker.fetch(request({session:'invalid-fixture'}),f.env)).status,401);
  assert.equal((await aiWorker.fetch(request(),f.env)).status,403);
  assert.equal(f.calls(),0);
}));
test('scope mismatch, foreign order and unauthorized local are denied',()=>run({},async f=>{
  for(const context of [{organizationId:'org-b'},{organizationId:'org-a',orgId:'org-b'},{organizationId:'org-a',orderId:'order-b'},{organizationId:'org-a',orderId:'order-other-local'}]){
    assert.equal((await aiWorker.fetch(request({context}),f.env)).status,403);
  }
  assert.equal((await aiWorker.fetch(request({context:{}}),f.env)).status,400);
  assert.equal(f.calls(),0);
  assert.equal(f.used(),0);
}));
test('authenticated permitted tenant consumes one durable attempt',()=>run({},async f=>{
  assert.equal((await aiWorker.fetch(request(),f.env)).status,200);
  assert.equal(f.calls(),1);
  assert.equal(f.used(),1);
}));
test('atomic monthly cap permits only one concurrent request at the boundary',()=>run({used:29},async f=>{
  const responses=await Promise.all([aiWorker.fetch(request(),f.env),aiWorker.fetch(request(),f.env)]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,429]);
  assert.equal(f.calls(),1);
  assert.equal(f.used(),30);
}));
test('exhausted quota of one tenant does not consume or block another tenant',()=>run({used:30},async f=>{
  assert.equal((await aiWorker.fetch(request(),f.env)).status,429);
  assert.equal((await aiWorker.fetch(request({session:tokenB,context:{organizationId:'org-b',orderId:'order-b'}}),f.env)).status,200);
  assert.equal(f.calls(),1);
  assert.equal(f.used('org-a'),30);
  assert.equal(f.used('org-b'),1);
}));
test('failed provider attempts are charged and fallback cannot exceed cap',()=>run({used:29,providerStatus:500},async f=>{
  assert.equal((await aiWorker.fetch(request(),f.env)).status,429);
  assert.equal(f.calls(),1);
  assert.equal(f.used(),30);
}));
test('quota unavailable fails closed before any provider call',()=>run({failBudget:true},async f=>{
  assert.equal((await aiWorker.fetch(request(),f.env)).status,503);
  assert.equal(f.calls(),0);
}));
test('health including old probe parameter never calls provider',()=>run({},async f=>{
  assert.equal((await aiWorker.fetch(new Request(url+'/health'),f.env)).status,200);
  assert.equal((await aiWorker.fetch(new Request(url+'/health?probe=1'),f.env)).status,200);
  assert.equal(f.calls(),0);
}));
