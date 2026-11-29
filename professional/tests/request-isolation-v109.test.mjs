import assert from 'node:assert/strict';
import fs from 'node:fs';
import {ensureProcurementSuiteV44} from '../worker/src/api/schema-v44.js';

// Simulate two overlapping requests on the same binding. The second must
// finish independently even if the first request's I/O never settles yet.
let calls=0,releaseFirst;
const db={prepare(sql){assert.match(sql,/SELECT item_count/);return{bind(){return{first(){calls++;if(calls===1)return new Promise(resolve=>{releaseFirst=resolve});return Promise.resolve({item_count:44})}}}}}};
const first=ensureProcurementSuiteV44({DB:db});
const second=ensureProcurementSuiteV44({DB:db});
let timer;
try{
 const value=await Promise.race([second,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('second request awaited first request I/O')),500)})]);
 assert.equal(value.ready,true);assert.equal(calls,2);
}finally{clearTimeout(timer);releaseFirst?.({item_count:44})}
await first;
assert.equal((await ensureProcurementSuiteV44({DB:db})).ready,true);
assert.equal(calls,2,'cache completed data only');
let otherCalls=0;
const otherDb={prepare(){return{bind(){return{first:async()=>{otherCalls++;return{item_count:44}}}}}}};
await ensureProcurementSuiteV44({DB:otherDb});
assert.equal(otherCalls,1,'separate binding must not inherit completed state');
const files=['schema.js','schema-legacy-v45.js','api/schema-v41.js','api/schema-v41-legacy-v45.js','api/schema-v44.js','api/schema-v44-legacy-v45.js','worker-core.js','api/folio-integrity-v34.js','api/master-ordering-v42.js','api/passkeys.js'];
for(const file of files){
 const source=fs.readFileSync(new URL('../worker/src/'+file,import.meta.url),'utf8');
 assert.doesNotMatch(source,/\b(?:initializationPromise|releaseDataPromise|integrityPromise|schemaPromise)\b/,'request-bound promises must not be global: '+file);
 assert.match(source,/completedByBinding\.set\(env\.DB,completed\)/);
}
console.log('Cloudflare cross-request isolation regression: PASS');
