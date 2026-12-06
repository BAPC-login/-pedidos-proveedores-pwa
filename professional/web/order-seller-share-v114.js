// Vendor sharing is an explicit user action; never send automatically.
// The PDF stays private. wa.me supports a text draft, not binary attachment.
export function normalizeSellerPhone(value){
 const raw=String(value??'').trim();
 if(!raw||!/^[+\d() .-]+$/.test(raw))return null;
 const digits=raw.replace(/\D/g,'');
 if(raw.startsWith('+'))return /^[1-9]\d{7,14}$/.test(digits)?digits:null;
 if(digits.startsWith('00')){const international=digits.slice(2);return /^[1-9]\d{7,14}$/.test(international)?international:null}
 if(/^56[2-9]\d{8}$/.test(digits))return digits;
 if(/^[2-9]\d{8}$/.test(digits))return '56'+digits;
 return null; // ambiguous country/legacy 8-digit numbers require correction
}
const clean=x=>String(x??'').replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim();
export function buildSellerOrderMessage(order){
 if(!order?.id||!clean(order.folio)||!clean(order.locationName)||!Array.isArray(order.items)||!order.items.length||['draft','cancelled'].includes(order.status))throw Error('Pedido emitido no disponible');
 const lines=order.items.map(item=>{
  const name=clean(item.description),unit=clean(item.orderUnit),q=Number(item.quantityOrdered),pack=Number(item.unitsPerOrderUnit);
  if(!name||!unit||!Number.isFinite(q)||q<=0||!Number.isFinite(pack)||pack<=0)throw Error('Línea de pedido inválida');
  return '• '+q+' '+unit+(pack!==1?' × '+pack:'')+' — '+name;
 });
 const head=['Hola, te envío el pedido '+clean(order.folio)+'.','Local: '+clean(order.locationName),...(clean(order.costCenterName)?['Centro de costo: '+clean(order.costCenterName)]:[]),...(clean(order.deliveryDate)?['Entrega: '+clean(order.deliveryDate).slice(0,10)]:[])];
 const text=[...head,'',...lines,...(clean(order.notes)?['','Nota: '+clean(order.notes)]:[])].join('\n');
 return text;
}
export function sellerWhatsAppDraft(order,phone){
 const number=normalizeSellerPhone(phone);
 if(!number)throw Error('Registra un teléfono válido del vendedor en Proveedores');
 const full=buildSellerOrderMessage(order);
 const base='https://wa.me/'+number+'?text=';
 const url=base+encodeURIComponent(full);
 if(url.length<=6000)return {url,mode:'order_text'};
 const short='Hola, te envío el pedido '+clean(order.folio)+' para '+clean(order.locationName)+'. Adjunto el PDF del pedido.';
 return {url:base+encodeURIComponent(short),mode:'attach_pdf_manually'};
}
