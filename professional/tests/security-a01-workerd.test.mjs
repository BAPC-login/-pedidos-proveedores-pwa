import assert from 'node:assert/strict';
import {test} from 'node:test';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../../',import.meta.url));
const metric='ai_legacy_provider_attempts';
const token='synthetic-session-a';
const month=()=>new Date().toISOString().slice(0,7);
const stamp=()=>new Date().toISOString();
const hash=value=>createHash('sha256').update(value).digest('hex');

// Only synthetic schema/data, no production configuration, migrations or catalog seeding.
// Test wrapper instruments body parsing and injects a lost D1 acknowledgement;
// all routing, authentication, tenant resolution, RPC and SQL otherwise run unchanged.
const harness=`
import combined from './worker/src/combined.js';
export {RSystemProcurementEntrypoint} from './worker/src/combined.js';
export default {
  ...combined,
  async fetch(request,env,ctx){
    const mode=new URL(request.url).searchParams.get('fixture');
    let parsed=0;
    if(mode==='observe-form'){
      const read=request.formData.bind(request);
      Object.defineProperty(request,'formData',{value:async()=>{parsed++;return read()}});
    }
    if(mode==='lost-ack'){
      const db=env.DB;
      env={...env,DB:{prepare(sql){
        const statement=db.prepare(sql);
        if(!sql.includes('INSERT INTO usage_counters'))return statement;
        return {bind(...args){const bound=statement.bind(...args);return {async run(){
          await bound.run();return {success:true,meta:{}};
        }}}};
      }}};
    }
    const response=await combined.fetch(request,env,ctx);
    const headers=new Headers(response.headers);
    if(mode==='observe-form')headers.set('X-Fixture-Form-Reads',String(parsed));
    return new Response(response.body,{status:response.status,headers});
  }
};
`;
const caller=`
export default {
  async fetch(request,env){
    const input=await request.json();
    input.file={name:'fixture.pdf',type:'application/pdf',data:new TextEncoder().encode('synthetic document').buffer};
    try{return Response.json(await env.PROCUREMENT.analyzeInvoice(input))}
    catch(error){return Response.json({ok:false,error:String(error.message||error)},{status:400})}
  }
};
`;
const ddl=[
  'CREATE TABLE organizations(id TEXT PRIMARY KEY,name TEXT,slug TEXT,plan TEXT,status TEXT)',
  'CREATE TABLE users(id TEXT PRIMARY KEY,email TEXT,display_name TEXT,profile_json TEXT,password_salt TEXT,password_hash TEXT,password_algorithm TEXT,active INTEGER,created_at TEXT,updated_at TEXT)',
  'CREATE TABLE memberships(id TEXT PRIMARY KEY,user_id TEXT,org_id TEXT,role TEXT,location_scope TEXT,active INTEGER,created_at TEXT,updated_at TEXT,UNIQUE(org_id,user_id))',
  'CREATE TABLE sessions(id TEXT PRIMARY KEY,user_id TEXT,org_id TEXT,token_hash TEXT,created_at TEXT,last_seen_at TEXT,revoked_at TEXT)',
  'CREATE TABLE platform_owners(user_id TEXT)',
  'CREATE TABLE locations(id TEXT PRIMARY KEY,org_id TEXT,name TEXT,code TEXT,timezone TEXT,active INTEGER)',
  'CREATE TABLE orders(id TEXT PRIMARY KEY,org_id TEXT,location_id TEXT)',
  'CREATE TABLE usage_counters(org_id TEXT,month_key TEXT,metric TEXT,quantity INTEGER,updated_at TEXT,PRIMARY KEY(org_id,month_key,metric))',
  'CREATE TABLE data_seed_state(seed_key TEXT PRIMARY KEY,item_count INTEGER,completed_at TEXT)',
  'CREATE TABLE files(id TEXT PRIMARY KEY,org_id TEXT,storage_key TEXT,file_name TEXT,content_type TEXT,size_bytes INTEGER,sha256 TEXT,purpose TEXT,uploaded_by TEXT,created_at TEXT)',
  'CREATE TABLE audit_logs(id TEXT PRIMARY KEY,org_id TEXT,actor_user_id TEXT,actor_email TEXT,action TEXT,entity_type TEXT,entity_id TEXT,metadata_json TEXT,ip_hash TEXT,created_at TEXT)'
];

test('A-01 integration through actual combined worker, named RPC and local workerd D1',async t=>{
  const bundle=await build({stdin:{contents:harness,resolveDir:root,sourcefile:'security-a01-harness.js'},bundle:true,write:false,format:'esm',platform:'neutral',mainFields:['module','main'],conditions:['workerd','worker','browser'],external:['cloudflare:*','node:*'],loader:{'.sql':'text'},target:'es2022',logLevel:'silent'});
  let calls=0,unexpected=0;
  const provider=async request=>{
    if(new URL(request.url).hostname!=='generativelanguage.googleapis.com'){unexpected++;return Response.json({error:'unexpected egress'},{status:502})}
    calls++;
    assert.equal(request.method,'POST');
    return Response.json({candidates:[{content:{parts:[{text:JSON.stringify({supplierName:'Synthetic Supplier',invoiceNumber:'FIXTURE-1',items:[{descriptionOriginal:'Synthetic item',invoiceQuantity:1,netLineTotal:100,grossLineTotal:119,vatLine:19}],totals:{net:100,vat:19,total:119}})}]}}]});
  };
  const mf=new Miniflare({cf:false,workers:[
    {name:'target',modules:true,script:bundle.outputFiles[0].text,compatibilityDate:'2025-09-06',compatibilityFlags:['nodejs_compat'],bindings:{ENVIRONMENT:'test',GEMINI_API_KEY:'synthetic-not-a-secret'},d1Databases:{DB:'security-a01-local'},r2Buckets:{FILES:'security-a01-local-files'},outboundService:provider},
    {name:'caller',modules:true,script:caller,compatibilityDate:'2025-09-06',serviceBindings:{PROCUREMENT:{name:'target',entrypoint:'RSystemProcurementEntrypoint'}},outboundService:()=>{unexpected++;return new Response('blocked',{status:502})}}
  ]});
  try{
    const db=await mf.getD1Database('DB','target');
    for(const sql of ddl)await db.prepare(sql).run();
    const run=(sql,...args)=>db.prepare(sql).bind(...args).run();
    await run("INSERT INTO organizations VALUES('org-a','Synthetic A','synthetic-a','free','active'),('org-b','Synthetic B','synthetic-b','free','active')");
    await run("INSERT INTO locations VALUES('local-a','org-a','Synthetic A','A','UTC',1),('local-b','org-b','Synthetic B','B','UTC',1),('local-other','org-a','Other','C','UTC',1)");
    await run("INSERT INTO orders VALUES('order-a','org-a','local-a'),('order-b','org-b','local-b'),('order-other','org-a','local-other')");
    await run("INSERT INTO users(id,email,display_name,profile_json,active) VALUES('user-a','fixture@example.invalid','Synthetic','{}',1)");
    await run("INSERT INTO memberships(id,user_id,org_id,role,location_scope,active) VALUES('member-a','user-a','org-a','receiver','[\"local-a\"]',1)");
    await run("INSERT INTO sessions VALUES('session-a','user-a','org-a',?,?,?,NULL)",hash(token),stamp(),stamp());
    // Existing schema-ready fast path: no seed/migration executed, all tables above synthetic.
    for(const [key,value] of [['schema-core-v32-ready-v45',32],['performance-indexes-r52',1],['reception-extra-items-v88',1],['procurement-context-v105',1]])
      await run('INSERT INTO data_seed_state VALUES(?,?,?)',key,value,stamp());
    const target=await mf.getWorker('target'),rpc=await mf.getWorker('caller');
    const used=async()=>Number((await db.prepare('SELECT quantity FROM usage_counters WHERE org_id=? AND month_key=? AND metric=?').bind('org-a',month(),metric).first())?.quantity||0);
    const setUsed=quantity=>run('INSERT INTO usage_counters VALUES(?,?,?,?,?) ON CONFLICT(org_id,month_key,metric) DO UPDATE SET quantity=excluded.quantity','org-a',month(),metric,quantity,stamp());
    const http=async(session=token,fixture='',context={organizationId:'org-a',orderId:'order-a'})=>{
      const body=new FormData();body.set('file',new File(['synthetic'],'fixture.pdf',{type:'application/pdf'}));body.set('context',JSON.stringify(context));
      const url='https://synthetic.invalid/v1/invoices/analyze'+(fixture?'?fixture='+fixture:'');
      // Serialize with Node's multipart implementation before passing to Miniflare's
      // separate fetch client, avoiding cross-implementation FormData coercion.
      const encoded=new Request(url,{method:'POST',body});
      const headers={'Content-Type':encoded.headers.get('Content-Type')};
      if(session)headers.Authorization='Bearer '+session;
      return target.fetch(url,{method:'POST',headers,body:await encoded.arrayBuffer()});
    };
    const rpcCall=(context={orderId:'order-a'},scope={organization_id:'org-a',location_id:'local-a'})=>rpc.fetch('https://synthetic.invalid/rpc',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({scope,actor:{user_id:'synthetic-rpc-actor',display_name:'Synthetic actor'},context})});
    await t.test('anonymous combined request does not parse multipart or call Gemini',async()=>{
      const response=await http(null,'observe-form');
      assert.equal(response.status,401);assert.equal(response.headers.get('X-Fixture-Form-Reads'),'0');assert.equal(calls,0);assert.equal(await used(),0);
      const positive=await http(token,'observe-form');
      assert.equal(positive.status,200);assert.equal(positive.headers.get('X-Fixture-Form-Reads'),'1');assert.equal(calls,1);assert.equal(await used(),1);
    });
    await t.test('real named RPC succeeds through same quota and returns stored source',async()=>{
      const before=calls,response=await rpcCall(),body=await response.json();
      assert.equal(response.status,200,JSON.stringify(body));assert.equal(body.ok,true);assert.equal(body.analysis.invoice.invoiceNumber,'FIXTURE-1');assert.equal(body.analysis.invoice.lines.length,1);assert.equal(body.analysis.sourceFile.backend,'r2');
      assert.equal(calls,before+1);assert.equal(await used(),2);
      const stored=await db.prepare('SELECT org_id FROM files WHERE id=?').bind(body.analysis.sourceFile.id).first();assert.equal(stored.org_id,'org-a');
    });
    await t.test('RPC rejects foreign scope, order, local and conflicting organization',async()=>{
      const before=calls;
      for(const [context,scope] of [[{orderId:'order-a'},{organization_id:'org-a',location_id:'local-b'}],[{orderId:'order-b'},undefined],[{orderId:'order-other'},undefined],[{orderId:'order-a',organizationId:'org-b'},undefined]]){
        const response=await rpcCall(context,scope);assert.equal(response.status,400);
      }
      assert.equal(calls,before);assert.equal(await used(),2);
    });
    await t.test('revoked, idle-expired, inactive user and inactive organization are denied',async()=>{
      const before=calls;
      await run("UPDATE sessions SET revoked_at=? WHERE id='session-a'",stamp());assert.equal((await http()).status,401);
      const old=new Date(Date.now()-31*86400000).toISOString();
      await run("UPDATE sessions SET revoked_at=NULL,last_seen_at=? WHERE id='session-a'",old);assert.equal((await http()).status,401);
      await run("UPDATE sessions SET revoked_at=NULL,last_seen_at=? WHERE id='session-a'",stamp());
      await run("UPDATE users SET active=0 WHERE id='user-a'");assert.equal((await http()).status,401);
      await run("UPDATE users SET active=1 WHERE id='user-a'");
      await run("UPDATE organizations SET status='suspended' WHERE id='org-a'");assert.equal((await http()).status,401);assert.equal((await rpcCall()).status,400);
      await run("UPDATE organizations SET status='active' WHERE id='org-a'");
      assert.equal(calls,before);assert.equal(await used(),2);
    });
    await t.test('D1 committed but acknowledgement missing: fail closed with no provider call',async()=>{
      const before=calls,response=await http(token,'lost-ack');
      assert.equal(response.status,503);assert.equal((await response.json()).code,'ai_budget_unavailable');assert.equal(calls,before);assert.equal(await used(),3);
    });
    await t.test('concurrent requests on real local D1 cannot exceed cap; RPC shares same cap',async()=>{
      await setUsed(29);const before=calls;
      const responses=await Promise.all(Array.from({length:8},()=>http()));
      assert.deepEqual(responses.map(r=>r.status).sort(),[200,429,429,429,429,429,429,429]);
      assert.equal(calls,before+1);assert.equal(await used(),30);
      assert.equal((await rpcCall()).status,400);assert.equal(calls,before+1);assert.equal(await used(),30);
    });
    await t.test('combined health and former probe are provider-free',async()=>{
      const before=calls;
      for(const path of ['/health','/health?probe=1'])assert.equal((await target.fetch('https://synthetic.invalid'+path)).status,200);
      assert.equal(calls,before);assert.equal(unexpected,0);
    });
  }finally{await mf.dispose()}
});
