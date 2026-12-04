import {HttpError,readJson,nowIso,uuid} from '../core.js';
import {assertPermissionV44,resolveOrderContextV44} from './procurement-os-v44.js';
const scope=(actor,id)=>actor.locationScope?.includes('*')||actor.locationScope?.includes(id);
async function context(env,actor,id){
 const order=await env.DB.prepare("SELECT id,org_id,location_id,supplier_id,status,revision FROM orders WHERE id=? AND org_id=?").bind(id,actor.orgId).first();
 if(!order||!scope(actor,order.location_id))throw new HttpError(404,'Pedido no encontrado','not_found');
 if(['draft','cancelled'].includes(order.status))throw new HttpError(409,'Pedido no elegible','invalid_state');
 await assertPermissionV44(env,actor,'receive',await resolveOrderContextV44(env,actor,id));return order;
}
const eligible="i.org_id=? AND i.supplier_id=? AND i.status!='void' AND i.document_type IN ('33','34') AND EXISTS(SELECT 1 FROM invoice_location_links l WHERE l.org_id=i.org_id AND l.invoice_id=i.id AND l.location_id=?) AND NOT EXISTS(SELECT 1 FROM invoice_location_links l WHERE l.org_id=i.org_id AND l.invoice_id=i.id AND l.location_id<>?) AND NOT EXISTS(SELECT 1 FROM invoice_order_links ol WHERE ol.org_id=i.org_id AND ol.invoice_id=i.id AND ol.order_id<>?)";
export async function listInvoiceCandidates(env,actor,id,url){
 const o=await context(env,actor,id),q=String(url.searchParams.get('q')||'').trim().slice(0,80);
 const result=await env.DB.prepare("SELECT i.id,i.invoice_number,i.invoice_date,i.gross_total,i.document_type,EXISTS(SELECT 1 FROM invoice_order_links x WHERE x.org_id=i.org_id AND x.invoice_id=i.id AND x.order_id=?) linked FROM invoices i WHERE "+eligible+" AND (?='' OR i.invoice_number LIKE '%'||?||'%') ORDER BY i.invoice_date DESC,i.id LIMIT 51").bind(id,actor.orgId,o.supplier_id,o.location_id,o.location_id,id,q,q).all();
 return{orderRevision:o.revision,invoices:(result.results||[]).slice(0,50).map(i=>({id:i.id,number:i.invoice_number,date:i.invoice_date,total:i.gross_total,type:i.document_type,linked:Boolean(i.linked)})),hasMore:result.results.length>50};
}
export async function linkExistingInvoice(request,env,actor,id){
 const o=await context(env,actor,id),body=await readJson(request),invoiceId=String(body.invoiceId||'');
 const existing=await env.DB.prepare('SELECT 1 ok FROM invoice_order_links WHERE org_id=? AND invoice_id=? AND order_id=?').bind(actor.orgId,invoiceId,id).first();if(existing)return{orderId:id,invoiceId,replayed:true};
 if(body.expectedRevision!==o.revision)throw new HttpError(409,'El pedido cambió; recarga antes de vincular','revision_conflict');
 // A single invoice may be attached here only to one order; multi-order allocation is a separate command.
 const result=await env.DB.prepare("INSERT INTO invoice_order_links(id,org_id,invoice_id,order_id,created_at) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM invoices i WHERE i.id=? AND "+eligible+") AND EXISTS(SELECT 1 FROM orders WHERE id=? AND org_id=? AND revision=? AND status NOT IN ('draft','cancelled')) AND NOT EXISTS(SELECT 1 FROM invoice_order_links WHERE org_id=? AND invoice_id=?)").bind(uuid(),actor.orgId,invoiceId,id,nowIso(),invoiceId,actor.orgId,o.supplier_id,o.location_id,o.location_id,id,id,actor.orgId,o.revision,actor.orgId,invoiceId).run();
 if(result.meta.changes!==1){if(await env.DB.prepare('SELECT 1 ok FROM invoice_order_links WHERE org_id=? AND invoice_id=? AND order_id=?').bind(actor.orgId,invoiceId,id).first())return{orderId:id,invoiceId,replayed:true};throw new HttpError(409,'Factura no elegible, ya vinculada o pedido modificado','invoice_link_conflict')}
 return{orderId:id,invoiceId,replayed:false};
}
