import {HttpError,nowIso,readJson} from '../core.js';

// Context is internal operational metadata, separate from supplier-facing notes and all price/payment state.
const allowed=(actor,kind)=>['owner','admin','purchaser',...(kind==='invoice'?['receiver','finance']:[])].includes(actor.role);
const locations=actor=>Array.isArray(actor.locationScope)?actor.locationScope.filter(Boolean):[];
function validKind(kind){if(!['order','invoice'].includes(kind))throw new HttpError(404,'Documento no encontrado','not_found')}
async function authorizeEntity(env,actor,kind,id,write=false){
  validKind(kind);
  if(write&&!allowed(actor,kind))throw new HttpError(403,'Tu rol no puede editar observaciones internas','forbidden');
  const scope=locations(actor),all=scope.includes('*'),params=[actor.orgId,id];
  let sql=kind==='order'?'SELECT id FROM orders WHERE org_id=? AND id=?':'SELECT i.id FROM invoices i WHERE i.org_id=? AND i.id=?';
  if(!all){
    if(!scope.length)throw new HttpError(404,'Documento no encontrado','not_found');
    const list=scope.map(()=>'?').join(',');
    if(kind==='order')sql+=' AND location_id IN ('+list+')';
    else sql+=' AND EXISTS(SELECT 1 FROM invoice_location_links il WHERE il.org_id=i.org_id AND il.invoice_id=i.id AND il.location_id IN ('+list+'))';
    params.push(...scope);
  }
  if(!await env.DB.prepare(sql).bind(...params).first())throw new HttpError(404,'Documento no encontrado','not_found');
}
async function latest(env,actor,kind,id){
  const item=await env.DB.prepare('SELECT version_id,note,created_at FROM procurement_context_notes WHERE org_id=? AND entity_kind=? AND entity_id=? ORDER BY version_id DESC LIMIT 1').bind(actor.orgId,kind,id).first();
  return {version:Number(item?.version_id||0),note:String(item?.note||''),updatedAt:item?.created_at||null,canEdit:allowed(actor,kind)};
}
export async function readProcurementContext(env,actor,kind,id){
  await authorizeEntity(env,actor,kind,id);return latest(env,actor,kind,id);
}
export async function updateProcurementContext(request,env,actor,kind,id){
  await authorizeEntity(env,actor,kind,id,true);
  const body=await readJson(request);
  if(typeof body.note!=='string'||body.note.length>500||!Number.isSafeInteger(body.version)||body.version<0)throw new HttpError(400,'Observación o versión inválida','invalid_context');
  const note=body.note.trim(),previous=await latest(env,actor,kind,id);
  if(previous.version!==body.version)throw new HttpError(409,'La observación cambió. Vuelve a abrir el documento.','context_conflict');
  if(previous.note===note)return previous;
  const result=await env.DB.prepare(`INSERT INTO procurement_context_notes(org_id,entity_kind,entity_id,note,actor_id,created_at)
    SELECT ?,?,?,?,?,? WHERE COALESCE((SELECT MAX(version_id) FROM procurement_context_notes WHERE org_id=? AND entity_kind=? AND entity_id=?),0)=?`).bind(actor.orgId,kind,id,note,actor.userId,nowIso(),actor.orgId,kind,id,body.version).run();
  if(Number(result.meta?.changes||0)!==1)throw new HttpError(409,'La observación cambió. Vuelve a abrir el documento.','context_conflict');
  return latest(env,actor,kind,id);
}
