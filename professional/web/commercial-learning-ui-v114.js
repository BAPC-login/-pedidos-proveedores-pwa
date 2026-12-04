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
export function renderCommercialAdmin(skills){
 const stats=summarizeCommercialPage(skills);
 return `<section class="v114-admin"><h2>Reglas y aprendizaje comercial</h2><p>Resumen de la página cargada; no representa el total del tenant.</p><div class="v114-quantity"><span>Reglas: ${stats.total}</span><span>Automatizadas: ${stats.counts.automated||0}</span><span>En revisión: ${stats.counts.in_review||0}</span><span>Proveedores: ${stats.providers}</span></div>
 ${skills.map(s=>`<article class="v114-cost"><details><summary><strong>${esc(s.scope.supplierRut)}</strong> · ${esc(reasons[s.kind]||s.kind)} · v${esc(s.version)} · ${esc(states[s.state]||s.state)}</summary><dl><dt>Vigencia</dt><dd>${esc(s.validFrom)} – ${esc(s.validTo||'Sin expiración')}</dd><dt>Evidencia entrenamiento / validación</dt><dd>${esc(s.report.trainingIds?.length??0)} / ${esc(s.report.validationIds?.length??0)}</dd><dt>Modelo</dt><dd>${esc(s.model?JSON.stringify(s.model):'Sin selección única')}</dd><dt>Ambigüedad</dt><dd>${s.report.ambiguous?'Sí':'No'}</dd><dt>Aprobación</dt><dd>${esc(s.approvedBy||'Pendiente')}</dd><dt>Origen</dt><dd>${s.report.synthetic?'Fixture sintético':'Evidencia declarada por servicio autorizado'}</dd></dl><h4>Modelos evaluados</h4><ul>${(s.report.candidates||[]).map(c=>'<li>'+esc(c.model.type+' / '+(c.model.basis||c.model.group||''))+' · MAE validación: '+(Number.isFinite(c.validation.maeClp)?money(c.validation.maeClp):'No disponible')+'</li>').join('')}</ul></details></article>`).join('')||'<p>No hay reglas en esta página.</p>'}</section>`;
}
