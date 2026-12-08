import assert from 'node:assert/strict';
import fs from 'node:fs';
const sw=fs.readFileSync(new URL('../web/sw.js',import.meta.url),'utf8');
assert.match(sw,/importScripts\('\.\/sw-release\.js'\)/,'service worker must consume the generated current release');
assert.match(sw,/deleteStaleNuvastoCaches/,'activation must delete stale Nuvasto cache generations');
assert.doesNotMatch(sw,/LEGACY_CACHE_VERSION|PREVIOUS_CACHE_VERSION|PREVIOUS_VERSION/,'no historical cache lineage may remain active');
assert.doesNotMatch(sw,/'\.\/app-mobile-runtime\.js'/,'mobile runtime must remain on-demand instead of install precache');
assert.match(sw,/app-copy-policy\.js/,'copy policy remains in the current critical shell');
const app=fs.readFileSync(new URL('../web/app.js',import.meta.url),'utf8');
assert.doesNotMatch(sw,/client\.navigate\(client\.url\)/,'activation must not navigate live clients');
assert.doesNotMatch(app,/location\.reload\s*\(/,'controller takeover must not reload a pending login');
console.log('release cache contract: OK · latest-only generation');

{
 const {runInNewContext}=await import('node:vm'),handlers=new Map(),stores=new Map();let failNetwork=false,network=0;
 const cacheStorage={async open(name){if(!stores.has(name))stores.set(name,new Map());const data=stores.get(name);return {async match(req){return data.get(req.url||req)?.clone()},async put(req,res){data.set(req.url||req,res.clone())},async delete(req){return data.delete(req.url||req)}}},async delete(name){return stores.delete(name)},async keys(){return [...stores.keys()]}};
 const self={NUVASTO_CACHE:'nuvasto-test',NUVASTO_RELEASE:'test',location:{origin:'https://synthetic.invalid'},addEventListener(name,handler){handlers.set(name,handler)}};
 runInNewContext(sw,{self,caches:cacheStorage,Request,Response,Headers,URL,crypto,TextEncoder,AbortController,setTimeout,clearTimeout,console,importScripts(){},fetch:async()=>{network++;if(failNetwork)throw new Error('offline');return new Response(JSON.stringify({private:true}),{headers:{'Content-Type':'application/json','Cache-Control':'no-store'}})}});
 const request=(path,token='a')=>{let p;handlers.get('fetch')({request:new Request(self.location.origin+path,{headers:{Authorization:'Bearer '+token}}),respondWith(value){p=value}});return p};
 await request('/api/files/secret');await request('/api/me');await request('/api/finance/payments');
 assert.equal(stores.size,0,'private endpoints never populate shared or session caches');
 await request('/api/products');assert.equal(stores.get('nuvasto-test-data').size,1);
 failNetwork=true;
 assert.equal((await request('/api/products')).headers.get('X-Nuvasto-Offline'),'1');
 assert.equal((await request('/api/products','b')).status,503);
 await assert.rejects(request('/api/files/secret'),/offline/);
 let purge;handlers.get('message')({data:{type:'NUVASTO_PURGE_PRIVATE_CACHE'},waitUntil(p){purge=p}});await purge;
 assert.equal(stores.has('nuvasto-test-data'),false);
 assert.equal((await request('/api/products')).status,503);
 assert.ok(network>=7);
 console.log('P0 cache isolation PASS: private files and finance network-only, offline tenant isolation and purge');
}
