import {HttpError,readJson,nowIso,uuid} from '../core.js';
import {financeActor,signedSql} from './finance-scope-v111.js';
import {assertPermissionV44,getEffectivePermissionV44} from './procurement-os-v44.js';
const rows=result=>result?.results||[];
const text=(v,max)=>String(v||'').trim().slice(0,max);
function day(v){const d=String(v||'').trim();if(!/^\d{4}-\d{2}-\d{2}$/.test(d)||!Number.isFinite(Date.parse(d+'T12:00:00Z'))||new Date(d+'T12:00:00Z').toISOString().slice(0,10)!==d)throw new HttpError(400,'Fecha inválida','invalid_date');return d}
const all=actor=>actor.locationScope?.includes('*');
const allowed=(actor,id)=>all(actor)||actor.locationScope?.includes(id);
const unavailable=()=>new HttpError(503,'Módulo de eventos pendiente de migración autorizada','purchase_context_schema_pending');
export async function contextActor(env,actor){
 const p=actor.role==='owner'?{canCreateOrders:true,canViewFinance:true,source:'role'}:await getEffectivePermissionV44(env,actor);
 if(p.source==='custom'&&!(p.costCenterScope||[]).includes('*'))throw new HttpError(403,'Los eventos requieren alcance completo del centro de costo','context_center_scope_pending');
 const scope=Array.isArray(actor.locationScope)?actor.locationScope:[];
 const custom=p.source==='custom'?p.locationScope||[]:['*'];
 const locations=scope.includes('*')?custom:custom.includes('*')?scope:scope.filter(id=>custom.includes(id));
 return {...actor,locationScope:locations,canCreateContext:['owner','admin'].includes(actor.role)&&p.canCreateOrders,canLinkContext:p.canCreateOrders||p.canViewFinance,canViewContextFinance:p.canViewFinance&&(p.source!=='custom'||(p.costCenterScope||[]).includes('*'))};
}
async function verifySchema(env){
 try{const row=await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='purchase_contexts'").first();if(!row)throw unavailable()}
 catch(error){if(error?.code==='purchase_context_schema_pending')throw error;throw unavailable()}
}
async function one(env,actor,id){
 const c=await env.DB.prepare('SELECT * FROM purchase_contexts WHERE org_id=? AND id=?').bind(actor.orgId,id).first();
 if(!c||!allowed(actor,c.location_id))throw new HttpError(404,'Contexto no encontrado','not_found');
 return c;
}
export async function listContexts(env,actor,url){
 await verifySchema(env);actor=await contextActor(env,actor);
 const locationId=text(url.searchParams.get('locationId'),160),scope=all(actor)?null:actor.locationScope;
 if(locationId&&!allowed(actor,locationId))throw new HttpError(403,'Local fuera de alcance','location_scope_denied');
 if(scope&&!scope.length)return{contexts:[],canCreate:actor.canCreateContext};
 const condition=scope?' AND c.location_id IN ('+scope.map(()=>'?').join(',')+')':'';
 const data=rows(await env.DB.prepare(`SELECT c.*,l.name location_name,
 (SELECT COUNT(*) FROM purchase_context_order_links ol WHERE ol.org_id=c.org_id AND ol.context_id=c.id) order_count,
 (SELECT COALESCE(SUM(o.gross_total),0) FROM purchase_context_order_links ol JOIN orders o ON o.id=ol.order_id AND o.org_id=ol.org_id WHERE ol.org_id=c.org_id AND ol.context_id=c.id AND o.status NOT IN ('draft','cancelled')) ordered_total,
 (SELECT COUNT(*) FROM purchase_context_invoice_links il WHERE il.org_id=c.org_id AND il.context_id=c.id) invoice_count,
 (SELECT COALESCE(SUM(${signedSql('i.document_type','i.gross_total')}),0) FROM purchase_context_invoice_links il JOIN invoices i ON i.id=il.invoice_id AND i.org_id=il.org_id WHERE il.org_id=c.org_id AND il.context_id=c.id AND i.status!='void' AND EXISTS(SELECT 1 FROM invoice_location_links z WHERE z.org_id=i.org_id AND z.invoice_id=i.id AND z.location_id=c.location_id) AND NOT EXISTS(SELECT 1 FROM invoice_location_links z WHERE z.org_id=i.org_id AND z.invoice_id=i.id AND z.location_id<>c.location_id)) billed_total
 FROM purchase_contexts c JOIN locations l ON l.id=c.location_id AND l.org_id=c.org_id
 WHERE c.org_id=? AND (?='' OR c.location_id=?)${condition} ORDER BY c.starts_on DESC,c.id LIMIT 101`).bind(actor.orgId,locationId,locationId,...(scope||[])).all());
 return{contexts:data.slice(0,100).map(c=>({id:c.id,name:c.name,locationId:c.location_id,locationName:c.location_name,kind:c.kind,status:c.status,startsOn:c.starts_on,endsOn:c.ends_on,budgetClp:c.budget_clp,revision:c.revision,orderCount:Number(c.order_count),invoiceCount:actor.canViewContextFinance?Number(c.invoice_count):null,orderedTotal:Number(c.ordered_total),billedTotal:actor.canViewContextFinance?Number(c.billed_total):null})),hasMore:data.length>100,canCreate:actor.canCreateContext};
}
export async function createContext(request,env,actor){
 await verifySchema(env);actor=await contextActor(env,actor);if(!actor.canCreateContext)throw new HttpError(403,'No puedes crear contextos de compra','forbidden');
 const b=await readJson(request),name=text(b.name,160),locationId=text(b.locationId,160),kind=String(b.kind||'event'),startsOn=day(b.startsOn),endsOn=day(b.endsOn),budget=Number(b.budgetClp||0);
 if(!name||!allowed(actor,locationId)||!['event','routine','project'].includes(kind)||endsOn<startsOn||!Number.isSafeInteger(budget)||budget<0||budget>999999999999)throw new HttpError(400,'Contexto inválido','invalid_purchase_context');
 if(!await env.DB.prepare('SELECT id FROM locations WHERE org_id=? AND id=? AND active=1').bind(actor.orgId,locationId).first())throw new HttpError(404,'Local no encontrado','not_found');
 const id=uuid(),stamp=nowIso();
 await env.DB.batch([
  env.DB.prepare("INSERT INTO purchase_contexts(id,org_id,location_id,name,kind,status,starts_on,ends_on,budget_clp,created_by,created_at,updated_at) VALUES(?,?,?,?,?,'planning',?,?,?,?,?,?)").bind(id,actor.orgId,locationId,name,kind,startsOn,endsOn,budget,actor.userId,stamp,stamp),
  env.DB.prepare("INSERT INTO audit_logs(id,org_id,actor_user_id,actor_email,action,entity_type,entity_id,metadata_json,ip_hash,created_at) VALUES(?,?,?,?,'purchase_context.create','purchase_context',?,?,'',?)").bind(uuid(),actor.orgId,actor.userId,actor.email||'',id,JSON.stringify({locationId,kind}),stamp)
 ]);
 return{id,name,locationId,kind,startsOn,endsOn,budgetClp:budget,revision:1,status:'planning'};
}
export async function linkContext(request,env,actor,id){
 await verifySchema(env);actor=await contextActor(env,actor);if(!actor.canLinkContext)throw new HttpError(403,'No puedes asignar contextos','forbidden');
 const c=await one(env,actor,id);if(c.status==='closed')throw new HttpError(409,'Contexto cerrado','context_closed');
 const b=await readJson(request),kind=String(b.kind||''),entityId=text(b.entityId,160);
 if(!entityId||!['order','invoice'].includes(kind))throw new HttpError(400,'Documento inválido','invalid_context_link');
 if(kind==='order'){
  if(!['owner','admin','purchaser'].includes(actor.role)&&!actor.canCreateContext)throw new HttpError(403,'No puedes vincular pedidos','forbidden');
  const o=await env.DB.prepare('SELECT o.id,o.location_id,oc.cost_center_id FROM orders o LEFT JOIN order_cost_centers oc ON oc.org_id=o.org_id AND oc.order_id=o.id WHERE o.org_id=? AND o.id=?').bind(actor.orgId,entityId).first();
  if(!o||o.location_id!==c.location_id)throw new HttpError(404,'Pedido fuera del local del contexto','not_found');
  await assertPermissionV44(env,actor,'create',{locationId:o.location_id,costCenterId:o.cost_center_id||''});
 }else{
  await financeActor(env,actor);
  const i=await env.DB.prepare(`SELECT i.id FROM invoices i WHERE i.org_id=? AND i.id=? AND i.status!='void'
  AND EXISTS(SELECT 1 FROM invoice_location_links l WHERE l.org_id=i.org_id AND l.invoice_id=i.id AND l.location_id=?)
  AND NOT EXISTS(SELECT 1 FROM invoice_location_links l WHERE l.org_id=i.org_id AND l.invoice_id=i.id AND l.location_id<>?)`).bind(actor.orgId,entityId,c.location_id,c.location_id).first();
  if(!i)throw new HttpError(409,'Factura sin asignación exclusiva al local del contexto','context_invoice_location_conflict');
 }
 const table=kind==='order'?'purchase_context_order_links':'purchase_context_invoice_links',column=kind==='order'?'order_id':'invoice_id',stamp=nowIso();
 const prior=()=>env.DB.prepare(`SELECT context_id FROM ${table} WHERE org_id=? AND ${column}=?`).bind(actor.orgId,entityId).first();
 const existing=await prior();if(existing){if(existing.context_id===id)return{contextId:id,entityId,kind};throw new HttpError(409,'El documento ya pertenece a otro contexto','context_link_conflict')}
 try{await env.DB.batch([
  env.DB.prepare(`INSERT INTO ${table}(org_id,context_id,${column},linked_by,linked_at) VALUES(?,?,?,?,?)`).bind(actor.orgId,id,entityId,actor.userId,stamp),
  env.DB.prepare("INSERT INTO audit_logs(id,org_id,actor_user_id,actor_email,action,entity_type,entity_id,metadata_json,ip_hash,created_at) VALUES(?,?,?,?,'purchase_context.link',?,?,?,'',?)").bind(uuid(),actor.orgId,actor.userId,actor.email||'',kind,entityId,JSON.stringify({contextId:id}),stamp)
 ])}catch(error){const race=await prior();if(race?.context_id===id)return{contextId:id,entityId,kind};if(race)throw new HttpError(409,'El documento ya pertenece a otro contexto','context_link_conflict');throw error}
 return{contextId:id,entityId,kind};
}
