import {$,$$,esc,state,api,toast,date,money,clearResponseCache} from './app-core.js';
import {registerRouteRenderer,openRoute} from './app-router-v14.js';
import {editProcurementContext} from './app-procurement-context-v105.js';
import {openOrderDetail,openCloseOrderForOrder,canCloseReceivedOrder} from './app-order-detail-v30.js';
import {prepareOrderShare,shareDocument,sharePreparedOrderNow} from './app-file-actions.js';
import {supplierOrderContact} from './supplier-contact-v114.js';
import {openModal,closeModal} from './app-modal.js';
import {openOrder} from './app-actions.js';
import {loadCapabilitiesV30} from './app-runtime-v30.js';
import {filterCount,openFilterDrawer,optionList,savedFilters,skeletonCards,statusLabel,uniq} from './app-v32-base.js';

const TERMINAL=new Set(['closed','cancelled']);
const RECEIVED=new Set(['partially_received','received','reconciled','closed']);
const ROLE_WEIGHT={readonly:10,finance:40,receiver:50,purchaser:60,approver:70,admin:80,owner:100};
const STATE_ACTIONS={
  requested:[['approved','Aprobar'],['cancelled','Anular']],
  approved:[['sent','Marcar enviado'],['cancelled','Anular']],
  sent:[['confirmed','Confirmar'],['cancelled','Anular']],
  confirmed:[['cancelled','Anular']],
  partially_received:[['closed','Cerrar pedido'],['cancelled','Anular']],
  received:[['closed','Cerrar pedido']],
  reconciled:[['closed','Cerrar pedido']]
};
const STATE_REQUIRED={sent:'purchaser',confirmed:'purchaser',cancelled:'purchaser',approved:'approver',closed:'receiver'};
const day=value=>value?date(value):'Sin fecha';
const svg=name=>({
  share:'<svg class="v67-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V3m0 0-4 4m4-4 4 4M5 11v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8"/></svg>',
  preview:'<svg class="v67-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M2.7 12s3.4-5.8 9.3-5.8 9.3 5.8 9.3 5.8-3.4 5.8-9.3 5.8S2.7 12 2.7 12Z"/><circle cx="12" cy="12" r="2.6"/></svg>',
  more:'<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/></svg>',
  plus:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>'
}[name]||'');

function injectStyles(){
  if($('#v67OrderStyles'))return;
  const style=document.createElement('style');
  style.id='v67OrderStyles';
  style.textContent=`
.v67-icon{width:20px;height:20px;display:block;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
.v67-order-actions{position:relative;display:grid;place-items:center;width:44px;height:44px;border:1px solid var(--line);border-radius:14px;background:var(--card);color:var(--text)}
.v114-order-choices{display:grid;gap:10px}.v114-order-choices .btn{min-height:48px;width:100%;justify-content:center}.v67-order-actions[hidden]{display:none!important}.v67-order-actions>span{pointer-events:none}.v67-order-actions svg{width:21px;height:21px;fill:currentColor;stroke:none}
.v67-order-actions select{position:absolute;inset:0;width:100%;height:100%;opacity:.001;z-index:2;border:0;background:transparent;-webkit-appearance:menulist;appearance:auto}
.v67-order-select{position:absolute;left:10px;top:10px;z-index:4;display:grid;place-items:center;width:34px;height:34px;border:1px solid var(--line);border-radius:11px;background:var(--card)}
.v67-order-select input{width:19px;height:19px;accent-color:var(--primary)}
.v32-card.v67-selectable{position:relative}.v32-card.v67-selectable .v32-card-head{padding-left:48px}
.v67-bulkbar{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:8px;align-items:center;margin:0 0 12px;padding:11px;border:1px solid var(--line);border-radius:17px;background:var(--card)}
.v67-bulkbar strong,.v67-bulkbar small{display:block}.v67-bulkbar small{margin-top:3px;color:var(--muted);font-size:12px}.v67-bulkbar button:disabled{opacity:.45}
.v67-taskline{display:flex;gap:6px;flex-wrap:wrap;margin-top:10px}.v67-task{padding:5px 9px;border-radius:999px;background:var(--soft);font-size:11px;color:var(--muted)}
.v67-task.pending{color:var(--warning);background:color-mix(in srgb,var(--warning) 11%,var(--card))}.v67-task.danger{color:var(--danger);background:color-mix(in srgb,var(--danger) 10%,var(--card))}.v67-task.ok{color:var(--success);background:color-mix(in srgb,var(--success) 11%,var(--card))}
.v67-task.optional{color:var(--muted);background:color-mix(in srgb,var(--text) 5%,var(--card))}.v67-task.ready{color:var(--primary);background:color-mix(in srgb,var(--primary) 10%,var(--card))}
.v67-legacy{display:block;margin-top:4px;color:var(--muted);font-size:10px}.v32-actions .v67-icon-button{display:grid;place-items:center;min-width:44px;padding:0}
.v32-actions .v67-icon-button svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}.v32-actions .v67-icon-button:disabled{opacity:.45;cursor:default}
.v32-actions [data-v41-collaboration]{display:none!important}
.v67-load-more{display:flex;justify-content:center;padding:10px 0 4px}.v67-load-more .btn{min-width:180px}.v32-card-head h3{font-size:17px!important}.v32-card-head p,.v32-metric small,.v32-chip{font-size:12px!important}.v32-metric strong{font-size:15px!important}
@media(max-width:680px){.v67-bulkbar{grid-template-columns:1fr 1fr}.v67-bulkbar>div{grid-column:1/-1}.v32-metrics{grid-template-columns:1fr 1fr!important}.v32-chips{display:none!important}}
`;
  document.head.append(style);
}

function canTransition(role,to){return Number(ROLE_WEIGHT[role]||0)>=Number(ROLE_WEIGHT[STATE_REQUIRED[to]||'admin']||80)}
function hasReception(order){return Boolean(order.lastReceivedAt)||RECEIVED.has(order.status)}
function stateInfo(order){
  if(order.status==='draft')return{label:'En edición',className:'info'};
  if(order.status==='cancelled'&&order.deliveryOutcome==='not_presented')return{label:'No presentado',className:'warn'};
  if(order.status==='cancelled')return{label:'Anulado',className:'warn'};
  if(order.status==='closed')return{label:'Cerrado',className:'ok'};
  if(hasReception(order))return{label:'Listo para cerrar',className:'ok'};
  return{label:'Recepción pendiente',className:'info'};
}
function taskMarkup(order){
  if(order.status==='draft')return'';
  if(order.status==='cancelled'&&order.deliveryOutcome==='not_presented')return'<div class="v67-taskline"><span class="v67-task danger">Proveedor no se presentó</span><span class="v67-task optional">Sin recepción</span></div>';
  const invoice=Number(order.invoiceCount||0)>0,reception=hasReception(order),paid=order.paymentState==='paid',overdue=order.paymentState==='overdue',reviewable=invoice&&reception;
  return`<div class="v67-taskline"><span class="v67-task ${reception?'ok':'pending'}">${reception?'Recepción registrada':'Falta recepción'}</span><span class="v67-task ${invoice?'ok':'optional'}">${invoice?'Factura vinculada':order.status==='closed'?'Factura pendiente':'Factura opcional'}</span>${reviewable?'<span class="v67-task ready">Revisión de diferencias disponible</span>':'<span class="v67-task optional">Conciliación opcional</span>'}${invoice?`<span class="v67-task ${paid?'ok':overdue?'danger':'optional'}">${paid?'Factura pagada':overdue?'Pago vencido':'Pago pendiente'}</span>`:''}</div>`;
}
function fallbackMeta(orders){return{suppliers:uniq(orders.map(item=>item.supplierId?{id:item.supplierId,name:item.supplierName}:null)),locations:uniq(orders.map(item=>item.locationId?{id:item.locationId,name:item.locationName}:null)),costCenters:uniq(orders.map(item=>item.costCenterId?{id:item.costCenterId,name:item.costCenterName}:null)),brands:[...new Set(orders.flatMap(item=>item.productBrands||[]))].sort((a,b)=>a.localeCompare(b,'es')),categories:uniq(orders.flatMap(item=>item.categories||[]))}}
function stringOptions(items,selected=''){return`<option value="">Todas</option>${(items||[]).map(item=>`<option value="${esc(item)}" ${item===selected?'selected':''}>${esc(item)}</option>`).join('')}`}
function clientMatch(order,filters,history){if(history!==TERMINAL.has(order.status))return false;const q=String(filters.query||'').trim().toLowerCase(),stamp=String(order.emittedAt||order.createdAt||'').slice(0,10),haystack=`${order.folio||''} ${order.legacyFolio||''} ${order.supplierName||''} ${order.locationName||''} ${order.costCenterName||''} ${order.notes||''} ${order.contextNote||''}`.toLowerCase();return(!q||haystack.includes(q))&&(!filters.from||stamp>=filters.from)&&(!filters.to||stamp<=filters.to)&&(!filters.supplier||order.supplierId===filters.supplier)&&(!filters.location||order.locationId===filters.location)&&(!filters.center||order.costCenterId===filters.center)&&(!filters.status||order.status===filters.status)&&(!filters.brand||(order.productBrands||[]).includes(filters.brand))&&(!filters.category||(order.categories||[]).some(item=>item.id===filters.category))&&(!filters.invoice||(filters.invoice==='pending'&&Number(order.invoiceCount||0)===0)||(filters.invoice==='linked'&&Number(order.invoiceCount||0)>0))&&(!filters.reception||(filters.reception==='pending'&&!hasReception(order))||(filters.reception==='received'&&hasReception(order)))}
function queryFor(history,filters,cursor=''){const query=new URLSearchParams({view:history?'history':'active',limit:'60'});const pairs={q:filters.query,from:filters.from,to:filters.to,supplier:filters.supplier,location:filters.location,center:filters.center,status:filters.status,brand:filters.brand,category:filters.category,invoice:filters.invoice,reception:filters.reception,cursor};for(const[key,value]of Object.entries(pairs))if(value)query.set(key,value);return query.toString()}
async function loadOrdersPage(history,filters,cursor=''){
  try{return await api(`/api/orders/advanced?${queryFor(history,filters,cursor)}`,{fresh:true,timeout:30000})}
  catch(error){
    // Legacy fallback cannot prove archive eligibility; do not misclassify orders.
    throw error;
  }
}
function transitionOptions(){return[]} // No manual approve/send/confirm steps in the operative UI.
function actionOptions(order,{history=false,cap={}}={}){
  const contextActions=['owner','admin','purchaser'].includes(state.me?.user?.role)?[['context','Observación interna']]:[];
  if(history)return[['view','Ver detalle'],...contextActions,...(order.status==='closed'&&Number(order.invoiceCount||0)===0&&cap.invoices?.upload?[['invoice','Adjuntar factura pendiente']]:[]),['preview','Vista previa PDF'],['documents','Documentos'],['share','Compartir PDF']];
  if(order.status==='draft')return[['view','Ver pedido'],...contextActions,['edit','Editar'],['preview','Vista previa PDF'],['emit','Emitir'],['duplicate','Duplicar'],['collaboration','Colaboración interna'],['delete-draft','Eliminar borrador']];
  const options=[];
  if(canCloseReceivedOrder(order,cap.role||state.me?.user?.role))options.push(['close','Cerrar pedido']);
  const contact=supplierOrderContact(order);if(contact)options.push(['supplier-contact',contact.label]);
  if(cap.invoices?.upload)options.push(['invoice','Adjuntar factura (opcional)']);
  if(!hasReception(order)&&['requested','approved','sent','confirmed'].includes(order.status)&&canTransition(cap.role,'cancelled'))options.push(['no-show','Proveedor no presentado']);
  if(Number(order.invoiceCount||0)>0&&hasReception(order)&&cap.invoices?.reconcile)options.push(['reconcile','Revisar diferencias']);
  if(['owner','admin','finance'].includes(String(state.me?.user?.role||'')))options.push(['payment','Asignar pago']);
  return options;
}
function card(order,{selectable=false,history=false,cap={}}={}){
  const info=stateInfo(order),select=selectable?`<label class="v67-order-select"><input type="checkbox" data-v67-select="${esc(order.id)}" aria-label="Seleccionar ${esc(order.supplierName)}"></label>`:'',native=!history&&order.status!=='draft'?`<button type="button" class="v67-order-actions" data-v114-order-more="${esc(order.id)}" aria-label="Más acciones de ${esc(order.supplierName)}">${svg('more')}</button>`:`<label class="v67-order-actions" aria-label="Acciones"><span>${svg('more')}</span><select data-v67-order-actions="${esc(order.id)}" aria-label="Acciones de ${esc(order.supplierName)}"><option value="" selected>Acciones</option>${actionOptions(order,{history,cap}).map(([value,text])=>`<option value="${value}">${text}</option>`).join('')}</select></label>`,primary=history?'Visualizar':order.status==='draft'?'Emitir':canCloseReceivedOrder(order,cap.role||state.me?.user?.role)?'Ver pedido / cerrar ⌄':'Ver pedido / recepcionar ⌄',legacy=order.legacyFolio&&order.legacyFolio!==order.folio?`<small class="v67-legacy">Folio anterior: ${esc(order.legacyFolio)}</small>`:'';
  return`<article class="v32-card ${selectable?'v67-selectable':''}" data-v32-order-card="${esc(order.id)}">${select}<header class="v32-card-head"><div class="nv-order-identity"><h3>${esc(order.supplierName)}</h3><span class="eyebrow">${esc(order.status==='draft'?'Borrador':order.folio)}</span>${legacy}${order.archiveReason==='invoice_timeout'?'<small class="v67-legacy">Archivado por plazo · factura no vinculada a tiempo</small>':''}<p>${esc(order.locationName)} · ${esc(order.costCenterName||'Sin centro')}</p></div><div class="nv-order-total"><strong>${Number(order.grossTotal||0)>0?money(order.grossTotal):'—'}</strong><small>Estimado</small><span class="v32-chip ${info.className}">${esc(info.label)}</span></div></header><div class="v32-metrics"><article class="v32-metric"><strong>${day(order.deliveryDate)}</strong><small>Entrega</small></article><article class="v32-metric"><strong>${Number(order.itemCount||0)}</strong><small>Productos</small></article><article class="v32-metric"><strong>${Number(order.invoiceCount||0)>0?money(order.invoicedGrossTotal||0):'—'}</strong><small>Facturado</small></article></div>${taskMarkup(order)}<div class="v32-actions v100-order-shortcuts"><button class="btn primary primary-action" data-v32-order-primary="${esc(order.id)}" type="button">${primary}</button><button class="btn v100-order-share" data-v32-order-share="${esc(order.id)}" type="button" aria-label="Compartir pedido">${svg('share')}<span>Compartir</span></button><button class="btn v100-order-preview" data-v32-order-preview="${esc(order.id)}" type="button" aria-label="Visualizar pedido">${svg('preview')}<span>Visualizar</span></button>${native}</div></article>`;
}
async function sharePreparedOrders(orders){const prepared=[];for(const order of orders)prepared.push(await prepareOrderShare(order));const files=prepared.map(item=>item.file).filter(Boolean);if(!files.length)throw new Error('No hay PDFs disponibles');if(navigator.share&&(!navigator.canShare||navigator.canShare({files}))){try{await navigator.share({title:`${files.length} pedido${files.length===1?'':'s'}`,files});return}catch(error){if(error?.name==='AbortError')return;throw error}}for(const item of prepared)await shareDocument(item.document.key,item.document.name)}
function shareOrder(order){if(!order)return;try{const result=sharePreparedOrderNow(order);Promise.resolve(result).catch(error=>{if(error?.name!=='AbortError')toast(error.message,'error')})}catch(error){if(error?.code==='share_not_ready')prepareOrderShare(order).catch(()=>{});toast(error.message,'error')}}
async function previewOrder(order){
  if(!order)return;
  const nativeWindow=window.open('about:blank','_blank');
  if(nativeWindow){try{nativeWindow.document.title='Preparando pedido…';nativeWindow.document.body.innerHTML='<p style="font:17px -apple-system,BlinkMacSystemFont,sans-serif;padding:24px">Preparando documento…</p>'}catch{}}
  try{
    const prepared=await prepareOrderShare(order),url=URL.createObjectURL(prepared.blob);
    if(nativeWindow)nativeWindow.location.replace(url);else{const link=document.createElement('a');link.href=url;link.target='_blank';link.rel='noopener';document.body.append(link);link.click();link.remove()}
    setTimeout(()=>URL.revokeObjectURL(url),10*60*1000);
  }catch(error){try{nativeWindow?.close()}catch{}throw error}
}
async function deleteDraft(order){
  if(!order||order.status!=='draft')throw new Error('Solo los borradores pueden eliminarse. Los pedidos emitidos deben anularse.');
  if(!confirm(`¿Eliminar el borrador de ${order.supplierName}? Esta acción solo está disponible antes de emitir.`))return;
  await api(`/api/orders/${encodeURIComponent(order.id)}`,{method:'DELETE'});clearResponseCache();state.cache.orders=[];toast('Borrador eliminado');await openRoute('orders','',{replace:true});
}
async function detailAction(id,selector){await openOrderDetail(id);setTimeout(()=>document.querySelector(selector)?.click(),70)}
async function transitionState(order,to){
  if(!order||!to)return;
  // All order closures use the auditable one-step finalize modal.
  if(to==='closed')return openOrderDetail(order.id);
  const destructive=to==='cancelled';
  if(destructive&&!confirm(`¿Anular ${order.folio}? Pasará a Historial como anulado.`))return;
  await api(`/api/orders/${encodeURIComponent(order.id)}/transition`,{method:'POST',json:{status:to,reason:to==='closed'?'Cierre operativo posterior a recepción':to==='cancelled'?'Anulación desde Pedidos':'Actualización de estado desde Pedidos'}});
  clearResponseCache();state.cache.orders=[];toast(to==='closed'?'Pedido cerrado · enviado a Historial':to==='cancelled'?'Pedido anulado':`Estado actualizado: ${statusLabel(to)}`);await openOrderDetail(order.id);
}
async function markNotPresented(order){
  if(!order)return;
  if(!confirm(`¿Marcar ${order.folio} como “Proveedor no presentado”? Se archivará sin recepción y quedará identificado en Historial.`))return;
  await api(`/api/orders/${encodeURIComponent(order.id)}/transition`,{method:'POST',json:{status:'cancelled',reason:'Proveedor no presentado · pedido archivado sin recepción'}});
  clearResponseCache();state.cache.orders=[];toast('Pedido archivado como no presentado');await openOrderDetail(order.id);
}
async function collaboration(order){const button=document.querySelector(`[data-v41-collaboration="${CSS.escape(String(order?.id||''))}"]`);if(button)return button.click();return openOrderDetail(order.id)}
async function runNativeAction(order,action,{history=false}={}){if(!order||!action)return;if(action==='close')return openCloseOrderForOrder(order.id);if(action==='payment')return (await import('./app-payment-workflow.js')).openPaymentForOrder(order.id,{returnView:history?'history':'orders'});if(action==='supplier-contact'){const contact=supplierOrderContact(order);if(contact)window.open(contact.url,'_blank','noopener,noreferrer');return}if(action==='context')return editProcurementContext('order',order.id,order.folio||order.supplierName,()=>openRoute(history?'history':'orders','',{replace:true}));if(action==='view')return openOrderDetail(order.id);if(action==='edit')return detailAction(order.id,'#v30EditOrder');if(action==='preview')return previewOrder(order);if(action==='emit')return detailAction(order.id,'#v30EmitOrder');if(action==='duplicate')return detailAction(order.id,'#v30Duplicate');if(action==='delete-draft')return deleteDraft(order);if(action==='collaboration')return collaboration(order);if(action==='invoice')return detailAction(order.id,'#v30AttachInvoice');if(action==='receive')return detailAction(order.id,'#v30Reception');if(action==='reconcile')return detailAction(order.id,'#v30Reconcile');if(action==='no-show')return markNotPresented(order);if(action==='documents'){if(window.NuvastoMultiInvoice?.open)return window.NuvastoMultiInvoice.open({orderId:order.id,returnToHistory:history});return openOrderDetail(order.id)}if(action==='share')return sharePreparedOrderNow(order);if(action.startsWith('state:'))return transitionState(order,action.slice(6))}

function openOrderChoices(order,options,title,{history=false}={}){
  if(!options.length)return;
  openModal({eyebrow:order.folio,title,subtitle:order.supplierName,size:'compact',hideSubmit:true,body:`<div class="v114-order-choices">${options.map(([key,label])=>`<button class="btn ${['receive','close'].includes(key)?'primary':''}" type="button" data-v114-choice="${esc(key)}">${esc(label)}</button>`).join('')}</div>`});
  $$('[data-v114-choice]').forEach(button=>button.onclick=()=>{const action=button.dataset.v114Choice;closeModal('order-choice');Promise.resolve(runNativeAction(order,action,{history})).catch(error=>{if(error?.name!=='AbortError')toast(error.message,'error')})});
}
// Both legacy URLs remain valid; the visible workspace is a single Orders screen.
function orderSegments(history){return `<div class="nv-order-segments" role="group" aria-label="Vista de pedidos"><button type="button" data-nv-order-mode="orders" aria-pressed="${!history}">Vigentes</button><button type="button" data-nv-order-mode="history" aria-pressed="${history}">Historial</button></div>`}
function bindOrderSegments(root,mode){
 const change=next=>{if(next!==mode)openRoute(next,'',{replace:true}).catch(error=>{if(!error?.silent)toast(error.message,'error')})};
 root.querySelectorAll('[data-nv-order-mode]').forEach(button=>button.onclick=()=>change(button.dataset.nvOrderMode));
 let start=null;
 root.addEventListener('touchstart',event=>{
  start=null;if(event.touches.length!==1||event.target.closest('button,input,select,textarea,a,label,summary,[contenteditable],.v32-table-wrap'))return;
  const t=event.touches[0];if(t.clientX<24||t.clientX>innerWidth-24)return;start={x:t.clientX,y:t.clientY,at:performance.now()};
 },{passive:true});
 root.addEventListener('touchcancel',()=>{start=null},{passive:true});
 root.addEventListener('touchend',event=>{const origin=start;start=null;if(!origin||event.changedTouches.length!==1)return;const t=event.changedTouches[0],dx=t.clientX-origin.x,dy=t.clientY-origin.y;if(performance.now()-origin.at>900||Math.abs(dx)<70||Math.abs(dx)<Math.abs(dy)*1.7)return;if(dx<0&&mode==='orders')change('history');else if(dx>0&&mode==='history')change('orders')},{passive:true});
}
export async function renderOrdersHistoryV32(mode='orders'){
  injectStyles();const history=mode==='history';state.view=mode;$$('.nav-item[data-view],.bottom-item[data-view]').forEach(button=>button.classList.toggle('active',button.dataset.view==='orders'));if($('#pageEyebrow'))$('#pageEyebrow').textContent='';if($('#pageTitle'))$('#pageTitle').textContent='Pedidos';$('#mainContent').innerHTML=`<section class="v32-page">${skeletonCards(4)}</section>`;
  try{
    const cap=await loadCapabilitiesV30(),defaults={query:'',from:'',to:'',supplier:'',location:'',center:'',status:'',brand:'',category:'',invoice:'',reception:''};let filters=savedFilters(mode,defaults),orders=[],meta={suppliers:[],locations:[],costCenters:[],brands:[],categories:[]},page={hasMore:false,nextCursor:''},selected=new Set(),shareObserver=null,loadSerial=0,searchTimer=0;
    $('#mainContent').innerHTML=`<section class="v32-page nv-ops-orders nv-unified-orders"><header class="v32-head"><div><span class="eyebrow">${history?'TRAZABILIDAD CERRADA':'OPERACIÓN ACTIVA'}</span><h2>Pedidos</h2><p>${history?'Pedidos cerrados, anulados o archivados por siete días sin factura. Factura, conciliación y pago mantienen su trazabilidad de forma independiente.':'Un pedido se cierra después de registrar una recepción. Factura, conciliación y pago son controles independientes y nunca bloquean el cierre operativo.'}</p></div><div class="v32-head-actions">${!history&&cap.orders?.create?`<button class="btn primary" id="v32NewOrder">${svg('plus')} Nuevo pedido</button>`:''}${history&&cap.invoices?.view?'<button class="btn" id="v32HistoryInvoices" type="button">Buscar facturas</button>':''}</div></header><div id="v67Fallback"></div><div class="v32-toolbar"><label class="v32-search"><span class="sr-only">Buscar pedidos</span><input id="v32OrderSearch" value="${esc(filters.query)}" placeholder="Buscar folio, proveedor u observación"></label><button class="v32-filter-trigger" id="v32OrderFilters" type="button">Filtros <span class="v32-filter-count ${filterCount(filters)?'':'hidden'}" id="v32OrderFilterCount">${filterCount(filters)}</span></button></div>${orderSegments(history)}<h3 class="nv-order-section-label">${history?'Pedidos finalizados':'Pedidos vigentes'}</h3>${history?'':'<section class="v67-bulkbar"><div><strong id="v67BulkCount">0 borradores seleccionados</strong><small>La selección masiva solo modifica borradores. Los emitidos se gestionan individualmente hasta su recepción y cierre.</small></div><button class="btn primary" id="v67BulkEmit" type="button" disabled>Emitir</button><button class="btn danger" id="v67BulkDelete" type="button" disabled>Eliminar</button></section>'}<div class="v32-grid" id="v32OrderGrid"></div><div class="v67-load-more" id="v67LoadMoreWrap"></div></section>`;
    const workspace=$('#mainContent .nv-unified-orders');bindOrderSegments(workspace,mode);
    const cacheLoaded=()=>{const current=new Map((state.cache.orders||[]).map(item=>[item.id,item]));for(const order of orders)current.set(order.id,order);state.cache.orders=[...current.values()]};
    const updateBulk=()=>{const count=$('#v67BulkCount');if(count)count.textContent=`${selected.size} borrador${selected.size===1?'':'es'} seleccionado${selected.size===1?'':'s'}`;const bulk=$('.v67-bulkbar');if(bulk)bulk.hidden=!selected.size;['v67BulkEmit','v67BulkDelete'].forEach(id=>{const button=$(`#${id}`);if(button)button.disabled=!selected.size})};
    const primeOrderShare=order=>{if(!order||order.status==='draft')return;prepareOrderShare(order).then(()=>{const button=$(`[data-v32-order-share="${CSS.escape(String(order.id))}"]`);if(button){button.disabled=false;button.dataset.shareReady='1'}}).catch(error=>console.warn('order_share_prepare_failed',order.id,error))};
    const bindCards=()=>{
      shareObserver?.disconnect();shareObserver=null;const cards=$$('[data-v32-order-card]');if(cards.length){if('IntersectionObserver'in window){shareObserver=new IntersectionObserver(entries=>{for(const entry of entries){if(!entry.isIntersecting)continue;shareObserver?.unobserve(entry.target);primeOrderShare(orders.find(item=>item.id===entry.target.dataset.v32OrderCard))}},{rootMargin:'700px 0px'});cards.forEach(node=>shareObserver.observe(node))}else cards.slice(0,8).forEach(node=>primeOrderShare(orders.find(item=>item.id===node.dataset.v32OrderCard)))}
      $$('[data-v32-order-share]').forEach(button=>button.onclick=()=>shareOrder(orders.find(item=>item.id===button.dataset.v32OrderShare)));
      $$('[data-v32-order-share]').filter(button=>orders.find(item=>item.id===button.dataset.v32OrderShare)?.status==='draft').forEach(button=>button.disabled=true);
      $$('[data-v32-order-preview]').forEach(button=>button.onclick=()=>previewOrder(orders.find(item=>item.id===button.dataset.v32OrderPreview)).catch(error=>toast(error.message,'error')));
      $$('[data-v32-order-primary]').forEach(button=>button.onclick=async()=>{
        const order=orders.find(item=>item.id===button.dataset.v32OrderPrimary);
        if(!order)return;
        try{
          if(history)return await openOrderDetail(order.id);
          if(order.status==='draft')return await detailAction(order.id,'#v30EmitOrder');
          const choices=[['view','Ver pedido / detalle']];if(canCloseReceivedOrder(order,cap.role||state.me?.user?.role))choices.push(['close','Cerrar pedido']);if(['owner','admin','receiver','purchaser'].includes(String(state.me?.user?.role||''))&&!TERMINAL.has(order.status)&&!['received','reconciled'].includes(order.status))choices.push(['receive',hasReception(order)?'Registrar otra recepción':'Recepcionar']);openOrderChoices(order,choices,'Pedido');
        }catch(error){toast(error.message,'error')}
      });
      $$('[data-v114-order-more]').forEach(button=>{const order=orders.find(item=>item.id===button.dataset.v114OrderMore);const options=order?actionOptions(order,{history,cap}):[];button.hidden=!options.length;button.onclick=()=>openOrderChoices(order,options,'Más acciones',{history})});
      $$('[data-v67-order-actions]').forEach(select=>select.onchange=async()=>{const action=select.value;select.value='';if(!action)return;select.disabled=true;try{await runNativeAction(orders.find(item=>item.id===select.dataset.v67OrderActions),action,{history})}catch(error){if(error?.code==='share_not_ready'){const order=orders.find(item=>item.id===select.dataset.v67OrderActions);prepareOrderShare(order).catch(()=>{})}if(error?.name!=='AbortError')toast(error.message,'error')}finally{select.disabled=false}});
      $$('[data-v67-select]').forEach(input=>{input.checked=selected.has(input.dataset.v67Select);input.onchange=()=>{input.checked?selected.add(input.dataset.v67Select):selected.delete(input.dataset.v67Select);updateBulk()}});
    };
    const paint=()=>{for(const id of [...selected])if(!orders.some(order=>order.id===id&&order.status==='draft'))selected.delete(id);$('#v32OrderGrid').innerHTML=orders.map(order=>card(order,{selectable:!history&&order.status==='draft',history,cap})).join('')||`<div class="v32-empty"><h3>${history?'Aún no hay pedidos archivados':'No hay pedidos pendientes'}</h3><p>${history?'Los pedidos aparecerán aquí al cerrarse, anularse o vencer el plazo sin factura.':'La operación está al día.'}</p></div>`;$('#v67LoadMoreWrap').innerHTML=page.hasMore?'<button class="btn" id="v67LoadMore" type="button">Cargar más</button>':'';$('#v67LoadMore')?.addEventListener('click',()=>load(true));bindCards();updateBulk();const count=filterCount(filters),badge=$('#v32OrderFilterCount');badge.textContent=count;badge.classList.toggle('hidden',!count)};
    const load=async append=>{const serial=++loadSerial,cursor=append?page.nextCursor:'';if(append){const button=$('#v67LoadMore');if(button){button.disabled=true;button.textContent='Cargando…'}}else $('#v32OrderGrid').innerHTML=skeletonCards(4);const payload=await loadOrdersPage(history,filters,cursor);if(serial!==loadSerial||!workspace.isConnected||state.view!==mode)return;const supplierMeta=new Map((payload.meta?.suppliers||[]).map(p=>[p.id,p]));const incoming=(payload.orders||[]).map(o=>({...o,supplierPhone:supplierMeta.get(o.supplierId)?.phone||'',supplierPortalUrl:supplierMeta.get(o.supplierId)?.portalUrl||''}));orders=append?[...orders,...incoming.filter(item=>!orders.some(current=>current.id===item.id))]:incoming;meta={...meta,...(payload.meta||{})};page=payload.page||{hasMore:false,nextCursor:''};$('#v67Fallback').innerHTML=payload.fallback?'<div class="v33-inline-notice" role="status">Se usó el servicio de respaldo. La vista principal se reintentará en la próxima carga.</div>':'';cacheLoaded();paint()};
    $('#v32OrderSearch').oninput=()=>{clearTimeout(searchTimer);filters.query=$('#v32OrderSearch').value;searchTimer=setTimeout(()=>load(false).catch(error=>toast(error.message,'error')),280)};
    $('#v32NewOrder')?.addEventListener('click',()=>openOrder());
    $('#v32HistoryInvoices')?.addEventListener('click',()=>openRoute('finance'));

    $('#v32OrderFilters').onclick=()=>openFilterDrawer({scope:mode,title:history?'Filtros de historial':'Filtros de pedidos',subtitle:history?'Busca exclusivamente entre operaciones terminadas.':'Combina período, proveedor, local, centro y estado de la cola activa.',filters,fields:`<label class="field"><span>Desde</span><input type="date" name="from"></label><label class="field"><span>Hasta</span><input type="date" name="to"></label><label class="field"><span>Proveedor</span><select name="supplier">${optionList(meta.suppliers||[],filters.supplier)}</select></label><label class="field"><span>Local</span><select name="location">${optionList(meta.locations||[],filters.location)}</select></label><label class="field"><span>Centro de costo</span><select name="center">${optionList(meta.costCenters||[],filters.center)}</select></label><label class="field"><span>Estado</span><select name="status">${optionList(uniq(orders.map(item=>({id:item.status,name:item.deliveryOutcome==='not_presented'?'No presentado':statusLabel(item.status)}))),filters.status)}</select></label><label class="field"><span>Marca</span><select name="brand">${stringOptions(meta.brands||[],filters.brand)}</select></label><label class="field"><span>Categoría</span><select name="category">${optionList(meta.categories||[],filters.category)}</select></label><label class="field"><span>Factura</span><select name="invoice"><option value="">Todas</option><option value="pending" ${filters.invoice==='pending'?'selected':''}>Sin factura</option><option value="linked" ${filters.invoice==='linked'?'selected':''}>Con factura</option></select></label><label class="field"><span>Recepción</span><select name="reception"><option value="">Todas</option><option value="pending" ${filters.reception==='pending'?'selected':''}>Pendiente</option><option value="received" ${filters.reception==='received'?'selected':''}>Registrada</option></select></label>`,onApply:next=>{filters={...defaults,...next,query:$('#v32OrderSearch').value};selected.clear();load(false).catch(error=>toast(error.message,'error'))}});
    if(!history){
      $('#v67BulkEmit').onclick=async()=>{const button=$('#v67BulkEmit');button.disabled=true;try{const full=await Promise.all([...selected].map(async id=>(await api(`/api/orders/${encodeURIComponent(id)}`,{fresh:true,timeout:20000})).order)),batchIds=[...new Set(full.map(order=>order?.batchId).filter(Boolean))];if(!batchIds.length)throw new Error('Los pedidos seleccionados no pertenecen a un archivo emitible');for(const batchId of batchIds)await api(`/api/order-batches/${encodeURIComponent(batchId)}/emit`,{method:'POST',json:{}});clearResponseCache();toast('Pedidos emitidos. Quedarán pendientes de recepción.');selected.clear();await load(false);try{const fresh=await Promise.all(full.map(async order=>(await api(`/api/orders/${encodeURIComponent(order.id)}`,{fresh:true,timeout:15000})).order));await sharePreparedOrders(fresh)}catch(error){if(error?.name!=='AbortError')toast('Emitidos. Puedes compartirlos desde el menú de cada pedido.','ok')}}catch(error){toast(error.message,'error')}finally{button.disabled=false}};
      $('#v67BulkDelete').onclick=async()=>{if(!selected.size||!confirm(`¿Eliminar ${selected.size} borrador${selected.size===1?'':'es'}?`))return;for(const id of selected)await api(`/api/orders/${encodeURIComponent(id)}`,{method:'DELETE'});selected.clear();clearResponseCache();toast('Borradores eliminados');await load(false)};
    }
    await load(false);
  }catch(error){if(error?.silent||state.view!==mode)return;const diagnostic=[error.code,error.status].filter(Boolean).join(' · ');$('#mainContent').innerHTML=`<section class="v32-page nv-ops-orders nv-unified-orders">${orderSegments(history)}<div class="v32-empty" role="alert"><h3>No se pudo cargar ${history?'el historial':'los pedidos'}</h3><p>${esc(error.message)}</p>${diagnostic?`<small>${esc(diagnostic)}</small>`:''}<button class="btn primary" id="v32RetryOrders">Reintentar</button></div></section>`;bindOrderSegments($('#mainContent .nv-unified-orders'),mode);$('#v32RetryOrders').onclick=()=>renderOrdersHistoryV32(mode)}
}
export function initializeOrdersHistoryV32(){injectStyles();registerRouteRenderer('orders',()=>renderOrdersHistoryV32('orders'));registerRouteRenderer('history',()=>renderOrdersHistoryV32('history'))}
