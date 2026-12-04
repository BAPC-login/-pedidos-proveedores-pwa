import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {localPool,ensurePilot,persistDraft} from './repository.mjs';
test('local PostgreSQL: concurrent idempotency, outbox and rollback',async()=>{
 assert.throws(()=>localPool('postgresql://remote.invalid/nuvasto_pilot'),/refuses/);
 const pool=localPool();
 try{
  await ensurePilot(pool);
  const orgId=randomUUID(),actor={orgId,userId:'qa-user',locationScope:['qa-location']};
  const command={key:randomUUID(),locationId:'qa-location',costCenterId:'qa-center',items:[{productId:'qa-product',quantity:2}]};
  const results=await Promise.all(Array.from({length:8},()=>persistDraft(pool,actor,command)));
  assert.equal(new Set(results.map(r=>r.id)).size,1);
  assert.equal((await pool.query('SELECT count(*)::int n FROM procurement_pilot.drafts WHERE org_id=$1',[orgId])).rows[0].n,1);
  assert.equal((await pool.query('SELECT count(*)::int n FROM procurement_pilot.outbox WHERE org_id=$1',[orgId])).rows[0].n,1);
  await assert.rejects(persistDraft(pool,actor,{...command,items:[{productId:'qa-product',quantity:3}]}),/idempotency_conflict/);
  await assert.rejects(persistDraft(pool,actor,{...command,locationId:'not-authorized'}),/Invalid scoped/);
  const broken={...command,key:randomUUID()};
  await assert.rejects(persistDraft(pool,actor,broken,{failBeforeOutbox:true}),/synthetic_failure/);
  assert.equal((await pool.query('SELECT count(*)::int n FROM procurement_pilot.command_receipts WHERE org_id=$1',[orgId])).rows[0].n,1);
  const recovered=await persistDraft(pool,actor,broken);assert.notEqual(recovered.id,results[0].id);
 }finally{await pool.end()}
});
