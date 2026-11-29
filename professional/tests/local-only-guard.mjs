import assert from 'node:assert/strict';
export const LOCAL_ORIGIN='http://127.0.0.1:8787';
export async function assertLocalOnly(base,fetcher=fetch){
  const url=new URL(base);
  assert.equal(url.href,LOCAL_ORIGIN+'/','local QA refuses every non-loopback target');
  const response=await fetcher(LOCAL_ORIGIN+'/_local/ready',{redirect:'error'});
  assert.ok(response.ok,'start the dedicated local Worker first');
  const marker=await response.json();
  assert.deepEqual(marker,{localOnly:true,origin:LOCAL_ORIGIN,synthetic:true,aiExternal:false});
}
