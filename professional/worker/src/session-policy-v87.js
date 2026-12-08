import {HttpError,parseBearer,sha256} from './core.js';

// Explicit server-side lifetime for every session, including existing sessions.
// Expiry is checked on use; no mass UPDATE or scan on a cold Worker.
export const SESSION_IDLE_TIMEOUT_HOURS=16;
export const SESSION_ABSOLUTE_TIMEOUT_DAYS=7;
const IDLE_MS=SESSION_IDLE_TIMEOUT_HOURS*60*60*1000;
const ABSOLUTE_MS=SESSION_ABSOLUTE_TIMEOUT_DAYS*24*60*60*1000;
const iso=value=>new Date(value).toISOString();
export const sessionIdleCutoff=()=>iso(Date.now()-IDLE_MS);
export function sessionExpiry({createdAt,lastSeenAt,revokedAt},now=Date.now()){
 if(revokedAt)return 'revoked';
 const created=Date.parse(String(createdAt||'')),seen=Date.parse(String(lastSeenAt||createdAt||''));
 if(!Number.isFinite(created)||!Number.isFinite(seen)||seen<created||seen>now+60000||created>now+60000)return 'invalid';
 if(now-created>=ABSOLUTE_MS)return 'absolute';
 if(now-seen>=IDLE_MS)return 'idle';
 return null;
}
export async function assertSessionLifetime(env,row,now=Date.now()){
 const reason=sessionExpiry({createdAt:row.session_created_at||row.created_at,lastSeenAt:row.last_seen_at,revokedAt:row.revoked_at},now);
 if(!reason)return;
 if(reason!=='revoked')await env.DB.prepare('UPDATE sessions SET revoked_at=? WHERE id=? AND revoked_at IS NULL').bind(iso(now),row.session_id||row.id).run();
 throw new HttpError(401,'Tu sesión expiró. Inicia sesión nuevamente.','session_expired');
}
export async function enforceSessionIdlePolicy(request,env){
 const token=parseBearer(request);if(!token)return null;
 const row=await env.DB.prepare('SELECT id,org_id,created_at,last_seen_at,revoked_at FROM sessions WHERE token_hash=? LIMIT 1').bind(await sha256(token)).first();
 if(!row||row.revoked_at)return null;
 await assertSessionLifetime(env,row);
 return {sessionId:row.id,orgId:row.org_id};
}
export async function filterActiveSessionsResponse(response){
 if(!response?.ok)return response;
 const payload=await response.clone().json().catch(()=>null);
 if(!payload||!Array.isArray(payload.sessions))return response;
 const now=Date.now();
 payload.sessions=payload.sessions.filter(item=>sessionExpiry(item,now)===null).sort((a,b)=>Date.parse(String(b.lastSeenAt||b.createdAt||''))-Date.parse(String(a.lastSeenAt||a.createdAt||''))).slice(0,50);
 const headers=new Headers(response.headers);headers.set('Content-Type','application/json; charset=utf-8');
 return new Response(JSON.stringify(payload),{status:response.status,statusText:response.statusText,headers});
}
