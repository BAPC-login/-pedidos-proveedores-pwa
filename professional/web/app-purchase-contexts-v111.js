import {$,$$,api,esc,money,date,state,toast} from './app-core.js';
import {openModal} from './app-modal.js';
import {registerRouteRenderer,openRoute} from './app-router.js';
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Santiago'}).format(new Date());
const option=(id,label)=>'<option value="'+esc(id)+'">'+esc(label)+'</option>';
function card(c){const pct=c.budgetClp?Math.round(c.orderedTotal/c.budgetClp*100):0;return '<article class="v82-kpi"><span>'+esc(c.locationName)+' · '+esc(c.kind==='event'?'Evento':c.kind==='routine'?'Habitual':'Proyecto')+'</span><h3>'+esc(c.name)+'</h3><small>'+esc(date(c.startsOn))+' – '+esc(date(c.endsOn))+'</small><p>Presupuesto: <b>'+money(c.budgetClp)+'</b></p><p>Emitido: <b>'+money(c.orderedTotal)+'</b> · '+esc(c.orderCount)+' pedidos asociados</p>'+(c.billedTotal===null?'':'<p>Facturado neto: <b>'+money(c.billedTotal)+'</b> · '+esc(c.invoiceCount)+' documentos</p>')+(c.budgetClp?'<progress max="100" value="'+Math.min(100,Math.max(0,pct))+'" aria-label="Uso del presupuesto"></progress><small>'+esc(pct)+'% del presupuesto en pedidos emitidos</small>':'')+'</article>'}
async function create(){
 const data=await api('/api/locations');
 const locations=data.locations||[];
 openModal({eyebrow:'ABASTECIMIENTO',title:'Nuevo contexto de compra',size:'large',body:'<label class="field"><span>Nombre</span><input name="name" required maxlength="160" placeholder="Ej. Oktoberfest"></label><label class="field"><span>Local</span><select name="locationId" required>'+locations.map(l=>option(l.id,l.name)).join('')+'</select></label><label class="field"><span>Tipo</span><select name="kind"><option value="event">Evento especial</option><option value="routine">Compra habitual</option><option value="project">Proyecto</option></select></label><label class="field"><span>Desde</span><input type="date" name="startsOn" value="'+today()+'" required></label><label class="field"><span>Hasta</span><input type="date" name="endsOn" value="'+today()+'" required></label><label class="field"><span>Presupuesto CLP</span><input type="number" name="budgetClp" min="0" step="1" required value="0"></label>',onSubmit:async form=>{await api('/api/purchase-contexts',{method:'POST',json:{name:form.get('name'),kind:form.get('kind'),locationId:form.get('locationId'),startsOn:form.get('startsOn'),endsOn:form.get('endsOn'),budgetClp:Number(form.get('budgetClp'))}});toast('Contexto creado');await renderEvents()}});
}
export async function assignPurchaseContext(kind,entityId,locationId,onSaved){
 const query=new URLSearchParams(locationId?{locationId}:{});
 const data=await api('/api/purchase-contexts?'+query,{fresh:true});
 const contexts=(data.contexts||[]).filter(c=>c.status!=='closed');
 if(!contexts.length)throw new Error('Crea primero un evento para este local desde Inicio');
 openModal({eyebrow:'CONTEXTO DE COMPRA',title:'Asignar a evento o proyecto',subtitle:'No modifica los precios ni la recepción. Cada documento tiene un único contexto.',body:'<label class="field"><span>Contexto</span><select name="contextId" required>'+contexts.map(c=>option(c.id,c.name+' · '+c.locationName)).join('')+'</select></label>',onSubmit:async form=>{await api('/api/purchase-contexts/'+encodeURIComponent(form.get('contextId'))+'/links',{method:'POST',json:{kind,entityId}});toast('Contexto asignado');await onSaved?.()}});
}
async function renderEvents(){
 state.view='events';state.subview='';$('#pageTitle').textContent='Eventos y presupuestos';$('#pageEyebrow').textContent='ABASTECIMIENTO';$('#primaryAction')?.classList.add('hidden');
 $$('.nav-item[data-view],.bottom-item[data-view]').forEach(b=>b.classList.toggle('active',b.dataset.view==='events'));
 const target=$('#mainContent');
 target.innerHTML='<section class="v82-dashboard"><header class="v82-head"><h2>Eventos y presupuestos</h2><button type="button" class="btn" id="v111Back">Inicio</button></header><div id="v111ContextContent" role="status">Cargando contextos…</div></section>';
 $('#v111Back').onclick=()=>openRoute('dashboard');
 const content=$('#v111ContextContent');
 try{const result=await api('/api/purchase-contexts',{fresh:true});if(!content.isConnected)return;
 content.innerHTML=(result.canCreate?'<button type="button" class="btn primary" id="v111CreateContext">Nuevo contexto</button>':'')+'<p>Pedidos emitidos y documentos facturados se muestran por separado; no se suman entre sí.</p><div class="v82-kpis">'+(result.contexts||[]).map(card).join('')+'</div>'+(!(result.contexts||[]).length?'<p>No hay contextos registrados.</p>':'')+(result.hasMore?'<p>Se muestran los 100 contextos más recientes.</p>':'');
 $('#v111CreateContext')?.addEventListener('click',()=>create().catch(e=>toast(e.message,'error')));
 }catch(error){if(content.isConnected)content.textContent=error.message}
}
export function initializeEventsV111(){registerRouteRenderer('events',renderEvents)}
