import {api,esc,toast} from './app-core.js';
import {openModal} from './app-modal.js';

export async function editProcurementContext(kind,id,title,onSaved){
  const url='/api/'+(kind==='order'?'orders':'invoices')+'/'+encodeURIComponent(id)+'/context';
  const response=await api(url,{fresh:true,noStaleFallback:true}),context=response.context;
  if(!context?.canEdit)throw new Error('Tu rol no permite modificar esta observación');
  openModal({eyebrow:'OBSERVACIÓN INTERNA',title,subtitle:'Identifica eventos o condiciones especiales de compra. No se envía al proveedor ni modifica precios, cantidades o pagos.',body:'<label class="field"><span>Evento u observación</span><textarea name="note" rows="4" maxlength="500" placeholder="Ej. Pedido Oktoberfest">'+esc(context.note)+'</textarea></label><small>Deja el campo vacío para quitar la observación visible.</small>',submitLabel:'Guardar observación',onSubmit:async form=>{
    await api(url,{method:'PUT',json:{note:String(form.get('note')||''),version:context.version}});
    toast('Observación guardada');await onSaved?.();
  }});
}
