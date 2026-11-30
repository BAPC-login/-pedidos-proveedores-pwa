import {createHash,randomUUID} from 'node:crypto';
import pg from 'pg';
import {readFile} from 'node:fs/promises';
export const LOCAL_DSN='postgresql://nuvasto:local-only@127.0.0.1:55432/nuvasto_pilot';
export function localPool(dsn=LOCAL_DSN){
 if(dsn!==LOCAL_DSN)throw new Error('Synthetic PostgreSQL pilot refuses every non-local database');
 return new pg.Pool({connectionString:dsn,max:4,connectionTimeoutMillis:3000,statement_timeout:5000});
}
export async function ensurePilot(pool){
 const {rows}=await pool.query('SELECT current_database() name');
 if(rows[0].name!=='nuvasto_pilot')throw new Error('Wrong pilot database');
 await pool.query(await readFile(new URL('./schema.sql',import.meta.url),'utf8'));
}
// Adapter contract demonstration only: canonical domain validation must precede this repository.
// Caller must be a synthetic authenticated actor; never use this pilot as a production command endpoint.
export async function persistDraft(pool,actor,command,{failBeforeOutbox=false}={}){
 if(!actor.orgId||!actor.userId||!actor.locationScope?.includes(command.locationId)||!command.key||!command.costCenterId||!Array.isArray(command.items)||!command.items.length)throw new Error('Invalid scoped command');
 const payload={locationId:command.locationId,costCenterId:command.costCenterId,items:command.items};
 const hash=createHash('sha256').update(JSON.stringify(payload)).digest('hex');
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const claimed=await client.query('INSERT INTO procurement_pilot.command_receipts(org_id,user_id,command_key,request_hash) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING command_key',[actor.orgId,actor.userId,command.key,hash]);
  if(!claimed.rowCount){
   const previous=(await client.query('SELECT request_hash,result FROM procurement_pilot.command_receipts WHERE org_id=$1 AND user_id=$2 AND command_key=$3',[actor.orgId,actor.userId,command.key])).rows[0];
   if(!previous||previous.request_hash!==hash||!previous.result)throw new Error('idempotency_conflict');
   await client.query('COMMIT');return previous.result;
  }
  const id=randomUUID(),result={id,revision:1,status:'draft'};
  await client.query('INSERT INTO procurement_pilot.drafts(org_id,id,location_id,cost_center_id,payload,created_by) VALUES($1,$2,$3,$4,$5,$6)',[actor.orgId,id,payload.locationId,payload.costCenterId,JSON.stringify(payload),actor.userId]);
  if(failBeforeOutbox)throw new Error('synthetic_failure');
  await client.query("INSERT INTO procurement_pilot.outbox(org_id,id,aggregate_id,event_type,payload) VALUES($1,$2,$3,'procurement.draft.created.v1',$4)",[actor.orgId,randomUUID(),id,JSON.stringify(result)]);
  await client.query('UPDATE procurement_pilot.command_receipts SET result=$4 WHERE org_id=$1 AND user_id=$2 AND command_key=$3',[actor.orgId,actor.userId,command.key,JSON.stringify(result)]);
  await client.query('COMMIT');return result;
 }catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
}
