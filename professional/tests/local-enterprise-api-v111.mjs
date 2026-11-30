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
assert.equal((await api.statistics({months:1})).financeVisible,true);
console.log('Local API and agent client PASS: synthetic event created, scoped catalog and analytics');
