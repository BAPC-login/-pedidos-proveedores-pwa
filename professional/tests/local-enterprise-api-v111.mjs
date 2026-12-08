import assert from 'node:assert/strict';
import {assertLocalOnly,LOCAL_ORIGIN} from './local-only-guard.mjs';
import {makeLocalClient} from '../agent/client.mjs';
await assertLocalOnly(LOCAL_ORIGIN);
let token='';
async function call(path,method='GET',json){
 const r=await fetch(LOCAL_ORIGIN+path,{method,redirect:'error',headers:{...(token?{Authorization:'Bearer '+token}:{}),...(json?{'Content-Type':'application/json'}:{})},body:json?JSON.stringify(json):undefined});
 const x=await r.json();assert.ok(r.ok&&x.ok!==false,path+' · '+r.status+' · '+(x.error||''));return x;
}
assert.equal(process.env.NUVASTO_E2E_EMAIL,'e2e@nuvasto.dev');
token=(await call('/api/auth/login','POST',{email:process.env.NUVASTO_E2E_EMAIL,password:process.env.NUVASTO_E2E_PASSWORD})).token;
const me=await call('/api/me');assert.equal(me.organization.name,'Nuvasto QA');assert.equal(me.features.purchaseContexts,true);
const locations=(await call('/api/locations')).locations,loc=locations.find(l=>l.name==='Laboratorio');assert.ok(loc);
const day=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Santiago'}).format(new Date());
const c=(await call('/api/purchase-contexts','POST',{name:'QA evento '+Date.now(),kind:'event',locationId:loc.id,startsOn:day,endsOn:day,budgetClp:100000})).context;
assert.ok(c.id);assert.equal(c.budgetClp,100000);
const events=await call('/api/purchase-contexts?locationId='+encodeURIComponent(loc.id));assert.ok(events.contexts.some(x=>x.id===c.id));
const api=makeLocalClient({token});await api.verify();const page=await api.products({q:'Producto',limit:1});assert.ok(page.products.length<=1);
// Local workerd only: measure actual D1 metadata, not elapsed time as a proxy for reads.
const observed=[];
for(const query of ['limit=1','limit=60','limit=100','q=Producto&limit=60']){
 const response=await call('/api/catalog/products?'+query);
 assert.ok(response.metrics,'catalog must expose local-only SQL metrics');
 assert.equal(response.metrics.statements,1);
 assert.ok(Number.isFinite(response.metrics.rowsRead),'missing read metadata is not zero');
 assert.equal(response.metrics.rowsWritten,0);
 assert.ok(response.metrics.rowsRead<=10000,'local fixture read budget exceeded: '+JSON.stringify(response.metrics));
 observed.push({query,products:response.products.length,...response.metrics});
}
console.log('Local workerd D1 catalog metrics '+JSON.stringify(observed));
assert.equal((await api.statistics({months:1})).financeVisible,true);
console.log('Local API and agent client PASS: synthetic event created, scoped catalog and analytics');

// No public AI extraction or paid health probe, including authenticated HTTP.
// Local QA never sends an invoice or calls the provider.
for(const headers of [{},{Origin:LOCAL_ORIGIN},{Authorization:'Bearer '+token}]){
 const response=await fetch(LOCAL_ORIGIN+'/v1/invoices/analyze',{method:'POST',headers,body:'not parsed',redirect:'error'});
 assert.equal(response.status,404);assert.equal(response.headers.get('Cache-Control'),'no-store');
}
const passive=await fetch(LOCAL_ORIGIN+'/health?probe=1',{redirect:'error'});assert.equal(passive.status,200);assert.equal((await passive.json()).probe,undefined);
console.log('P0 public AI boundary PASS: anonymous and authenticated legacy extraction denied; health passive');

{
 const target=LOCAL_ORIGIN+'/api/files/direct-v45?purpose=qa-synthetic&name=qa.bin';
 const send=(size,bytes)=>fetch(target,{method:'POST',headers:{Authorization:'Bearer '+token,'X-File-Size':String(size),'Content-Type':'application/octet-stream'},body:new Uint8Array(bytes),redirect:'error'});
 const accepted=await send(4,[1,2,3,4]);assert.equal(accepted.status,200);const result=await accepted.json();assert.equal(result.file.size,4);
 for(const [declared,bytes] of [[3,[1,2,3,4]],[5,[1,2,3,4]],[3.5,[1,2,3,4]]]){
  const refused=await send(declared,bytes);assert.ok(!refused.ok,'mismatched stream must not publish file metadata');
  const payload=await refused.json();assert.equal(payload.file,undefined);
 }
 console.log('P0 storage envelope PASS: exact stream accepted, oversized/short/fractional lengths refused');
}

 // Exercise actual HTTP handlers, not only the scoped SQL helper.
 for(const [suffix,method,json] of [['collaboration','GET'],['comments','POST',{body:'synthetic'}],['supplier-confirmation','POST',{status:'sent'}],['substitutions','POST',{}]]){
  const result=await fetch(LOCAL_ORIGIN+'/api/orders/__qa_missing_order__/'+suffix,{method,redirect:'error',headers:{Authorization:'Bearer '+token,...(json?{'Content-Type':'application/json'}:{})},body:json?JSON.stringify(json):undefined});
  assert.equal(result.status,404,suffix+' must deny unknown order');
 }
 console.log('P0 HTTP order boundary PASS: collaboration, comments, confirmation and substitution deny unknown entity');
