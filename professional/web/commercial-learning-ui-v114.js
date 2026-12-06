// Presentation primitives for the candidate receipt and administration panels.
// No endpoint or mutation is mounted. The host supplies the trusted server read model.
const esc=x=>String(x??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
const money=x=>Number.isFinite(x)?new Intl.NumberFormat('es-CL',{style:'currency',currency:'CLP',minimumFractionDigits:2,maximumFractionDigits:2}).format(x):'Sin dato';
const reasons={freight:'Distribución de flete',discount:'Descuento',conversion:'Factor de conversión',tax:'Impuesto',price:'Precio',surcharge:'Recargo',delivery_difference:'Diferencia de entrega',bonus:'Bonificación',typo:'Digitación',other:'Otro'};
const states={unknown:'Desconocido',inferred:'Inferido',validated:'Validado',automated:'Automatizado',in_review:'En revisión',obsolete:'Obsoleto'};
export function renderReceiptCostFields({recommendation,description,orderedQuantity,billedQuantity,receivedQuantity,format,ruleRef}){
 const r=recommendation;
 if(!r||!Number.isFinite(r.grossUnitClp))return '<div class="v114-cost"><strong>Costo pendiente de revisión</strong><small>No existe recomendación conciliada. La recepción física puede continuar.</small></div>';
 return `<fieldset class="v114-cost" data-commercial-line="${esc(r.lineId)}">
 <legend>${esc(description||'Costo de adquisición')}</legend>
 <div class="v114-quantity"><span>Pedido: ${esc(orderedQuantity??'—')}</span><span>Facturado: ${esc(billedQuantity??'—')}</span><span>Recibido: ${esc(receivedQuantity??'—')}</span></div>
 <div class="v114-cost-grid"><div><small>Bruto unitario recomendado</small><strong>${money(r.grossUnitClp)}</strong></div><label>Bruto unitario confirmado<input type="number" min="0" max="1000000000000" step="0.000001" inputmode="decimal" data-confirmed value="${esc(r.grossUnitClp.toFixed(6))}"></label></div>
 <output data-difference aria-live="polite">Diferencia: $0</output>
 <label data-reason-wrap hidden>Motivo de corrección<select data-reason><option value="">Seleccionar motivo</option>${Object.entries(reasons).map(([k,v])=>'<option value="'+esc(k)+'">'+esc(v)+'</option>').join('')}</select></label>
 <details><summary>Datos avanzados · impuestos, cargos y evidencia</summary><dl><dt>Formato</dt><dd>${esc(format||'No informado')}</dd><dt>Unidades físicas</dt><dd>${esc(r.physicalUnits)}</dd><dt>Neto mercadería</dt><dd>${money(r.merchandiseNetClp)}</dd><dt>Neto con cargos</dt><dd>${money(r.netClp)}</dd>${Object.entries(r.taxes||{}).map(([k,v])=>'<dt>'+esc(k)+'</dt><dd>'+money(v)+'</dd>').join('')}${(r.allocations||[]).map(a=>'<dt>'+esc(reasons[a.kind]||a.kind)+'</dt><dd>'+money(a.netClp)+' neto</dd>').join('')}<dt>Regla</dt><dd>${esc(ruleRef?ruleRef.id+' v'+ruleRef.version:'Evidencia documental / hipótesis')}</dd><dt>Costo contable</dt><dd>No determinado por Compras</dd></dl></details>
 </fieldset>`;
}
export function bindReceiptCostFields(root,recommendations){
 const byId=new Map(recommendations.map(r=>[r.lineId,r]));
 const fields=[...root.querySelectorAll('[data-commercial-line]')];
 for(const field of fields){
  const r=byId.get(field.dataset.commercialLine);if(!r)throw Error('UNKNOWN_RECOMMENDATION');
  const input=field.querySelector('[data-confirmed]'),reason=field.querySelector('[data-reason]'),wrap=field.querySelector('[data-reason-wrap]'),diff=field.querySelector('[data-difference]');
  const refresh=()=>{const value=input.value===''?NaN:Number(input.value),delta=value-r.grossUnitClp,changed=Number.isFinite(delta)&&Math.abs(delta)>0.00000051;diff.textContent=Number.isFinite(delta)?'Diferencia: '+money(delta):'Ingresa un costo válido';wrap.hidden=!changed;reason.required=changed;if(!changed)reason.value='';};
  input.addEventListener('input',refresh);refresh();
 }
 return ()=>fields.map(field=>{
  const r=byId.get(field.dataset.commercialLine),input=field.querySelector('[data-confirmed]'),value=input.value===''?NaN:Number(input.value),changed=Math.abs(value-r.grossUnitClp)>0.00000051,reason=field.querySelector('[data-reason]').value;
  if(!Number.isFinite(value)||value<0||value>1e12||(changed&&!Object.hasOwn(reasons,reason)))throw Error('Confirma el costo y el motivo de corrección');
  return {lineId:r.lineId,confirmedGrossUnitClp:value,reason:changed?reason:null};
 });
}
export function summarizeCommercialPage(skills){
 const counts={};for(const s of skills)counts[s.state]=(counts[s.state]||0)+1;
 return {scope:'loaded_page_only',total:skills.length,counts,providers:new Set(skills.map(s=>s.scope.supplierRut)).size};
}
export function renderCommercialAdmin(skills,{allowedActions={},metrics=null}={}){
 const stats=summarizeCommercialPage(skills);
 return `<section class="v114-admin"><h2>Reglas y aprendizaje comercial</h2><p>Resumen de la página cargada; no representa el total del tenant.</p><div class="v114-quantity"><span>Reglas: ${stats.total}</span><span>Automatizadas: ${stats.counts.automated||0}</span><span>En revisión: ${stats.counts.in_review||0}</span><span>Proveedores: ${stats.providers}</span></div>${metrics?renderCommercialMetricPanel(metrics):''}
 ${skills.map(s=>`<article class="v114-cost"><details><summary><strong>${esc(s.scope.supplierRut)}</strong> · ${esc(reasons[s.kind]||s.kind)} · v${esc(s.version)} · ${esc(states[s.state]||s.state)}</summary><dl><dt>Vigencia</dt><dd>${esc(s.validFrom)} – ${esc(s.validTo||'Sin expiración')}</dd><dt>Evidencia entrenamiento / validación</dt><dd>${esc(s.report.trainingIds?.length??0)} / ${esc(s.report.validationIds?.length??0)}</dd><dt>Modelo</dt><dd>${esc(s.model?JSON.stringify(s.model):'Sin selección única')}</dd><dt>Ambigüedad</dt><dd>${s.report.ambiguous?'Sí':'No'}</dd><dt>Aprobación</dt><dd>${esc(s.approvedBy||'Pendiente')}</dd><dt>Origen</dt><dd>${s.report.synthetic?'Fixture sintético':'Evidencia declarada por servicio autorizado'}</dd></dl><h4>Modelos evaluados</h4><ul>${(s.report.candidates||[]).map(c=>'<li>'+esc(c.model.type+' / '+(c.model.basis||c.model.group||''))+' · MAE validación: '+(Number.isFinite(c.validation.maeClp)?money(c.validation.maeClp):'No disponible')+'</li>').join('')}</ul>${renderCommercialActions(s,Object.hasOwn(allowedActions,s.id)?allowedActions[s.id]:[])}</details></article>`).join('')||'<p>No hay reglas en esta página.</p>'}</section>`;
}

const transitionNames={approve:'Aprobar automatización',review:'Enviar a revisión',obsolete:'Desactivar regla',rollback:'Revisar versión anterior'};
const metricNames={providersLearned:'Proveedores con modelos validados',providersPending:'Proveedores pendientes',skillsActive:'Skills automatizadas',skillsInReview:'Skills en revisión',documentsAutomatic:'Documentos conciliados automáticamente',documentsHumanReview:'Documentos que requieren revisión',corrections:'Correcciones de costo',tariffChanges:'Posibles cambios de tarifa'};
const labelId=x=>typeof x==='string'&&x.length>0&&x.length<=200;
function availableTransitions(skill,allowed){
 if(!Array.isArray(allowed))return [];
 return [...new Set(allowed)].filter(a=>Object.hasOwn(transitionNames,a)&&(
  a==='approve'?skill.state==='validated'&&skill.report?.synthetic===false:
  a==='review'?['validated','automated'].includes(skill.state):
  a==='obsolete'?skill.state!=='obsolete':
  Number.isSafeInteger(skill.version)&&skill.version>1));
}
function renderCommercialActions(skill,allowed){
 const actions=availableTransitions(skill,allowed);
 if(!actions.length)return '';
 return '<form data-commercial-transition="'+esc(skill.id)+'"><label>Acción<select name="action" required>'+actions.map(a=>'<option value="'+esc(a)+'">'+esc(transitionNames[a])+'</option>').join('')+'</select></label><label>Motivo<input name="reason" required maxlength="1000"></label><label>Versión anterior (solo rollback)<input name="targetRevision" type="number" min="1" max="'+esc(Math.max(1,skill.version-1))+'" step="1"></label><button type="submit">Enviar solicitud</button><output data-transition-status aria-live="polite"></output></form>';
}
export function buildCommercialTransitionRequestV114({skill,allowed,action,reason,targetRevision,commandKey}){
 if(!skill||!labelId(skill.id)||!Number.isSafeInteger(skill.version)||skill.version<1||!availableTransitions(skill,allowed).includes(action)||typeof reason!=='string'||!reason.trim()||reason.length>1000||typeof commandKey!=='string'||!commandKey.trim()||commandKey.length>100)throw Error('Solicitud de revisión inválida');
 if(action==='rollback'&&(!Number.isSafeInteger(targetRevision)||targetRevision<1||targetRevision>=skill.version))throw Error('Selecciona una versión anterior válida');
 return {skillId:skill.id,expectedRevision:skill.version,action,reason:reason.trim(),targetRevision:action==='rollback'?targetRevision:null,commandKey};
}
export function renderCommercialMetricPanel(metrics){
 if(metrics?.coverage!=='authorized_input_window_only')throw Error('Cobertura de indicadores no identificada');
 const percent=x=>Number.isFinite(x)?(x*100).toFixed(1)+'%':'Sin evidencia';
 const ms=x=>Number.isFinite(x)?x.toFixed(2)+' ms':'Sin evidencia';
 return '<section aria-label="Indicadores de aprendizaje"><p>Ventana de datos autorizados; no necesariamente representa todos los registros.</p><div class="v114-quantity">'+Object.entries(metricNames).map(([k,v])=>'<button type="button" data-commercial-metric="'+esc(k)+'" '+(!metrics[k]?.count?'disabled':'')+'>'+esc(v)+': '+esc(metrics[k]?.count??0)+'</button>').join('')+'</div><dl><dt>Tasa de corrección</dt><dd>'+esc(percent(metrics.correctionRate))+'</dd><dt>Error absoluto medio validado</dt><dd>'+esc(money(metrics.validatedMaeClp))+'</dd><dt>Tiempo p95</dt><dd>'+esc(ms(metrics.processing?.p95Ms))+'</dd><dt>Ahorro manual</dt><dd>Sin medición suficiente</dd></dl></section>';
}
// UI permission hints are never authorization. Host callbacks must use authenticated
// domain commands, verify the current revision, and reload the authoritative read model.
export function bindCommercialAdmin(root,{skills,allowedActions={},metrics,onTransition,onDrilldown}){
 const byId=new Map(skills.map(s=>[s.id,s])),cleanups=[];
 for(const form of root.querySelectorAll('[data-commercial-transition]')){
  const skill=byId.get(form.dataset.commercialTransition),allowed=skill&&Object.hasOwn(allowedActions,skill.id)?allowedActions[skill.id]:[];
  if(!skill||typeof onTransition!=='function')throw Error('Missing commercial transition host');
  const button=form.querySelector('button[type=submit]'),status=form.querySelector('[data-transition-status]');
  let lastSignature=null,lastKey=null,busy=false;
  const submit=async e=>{
   e.preventDefault();if(busy)return;busy=true;button.disabled=true;
   try{
    const action=form.elements.action.value,reason=form.elements.reason.value,targetRevision=Number(form.elements.targetRevision.value);
    const signature=JSON.stringify([skill.id,skill.version,action,reason,targetRevision]);
    if(lastSignature!==signature){lastSignature=signature;lastKey=crypto.randomUUID()}
    const request=buildCommercialTransitionRequestV114({skill,allowed,action,reason,targetRevision,commandKey:lastKey});
    await onTransition(request);
    status.textContent='Solicitud procesada. Actualiza la regla antes de otra modificación.';
    // Keep the stale version disabled after success until the host reloads the panel.
    return;
   }catch(error){status.textContent=error instanceof Error?error.message:'No se pudo procesar la solicitud';busy=false;button.disabled=false}
  };
  form.addEventListener('submit',submit);cleanups.push(()=>form.removeEventListener('submit',submit));
 }
 for(const button of root.querySelectorAll('[data-commercial-metric]')){
  const key=button.dataset.commercialMetric;
  const click=()=>{if(Object.hasOwn(metricNames,key)&&typeof onDrilldown==='function'&&Array.isArray(metrics?.[key]?.ids))onDrilldown({metric:key,ids:[...metrics[key].ids]})};
  button.addEventListener('click',click);cleanups.push(()=>button.removeEventListener('click',click));
 }
 return ()=>cleanups.forEach(fn=>fn());
}
