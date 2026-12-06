// Pure external destination policy. Contact never shares a document or credentials.
export function normalizeVendorPhone(value){
 const raw=String(value??'').trim();
 if(!raw||!/^[+\d() .-]+$/.test(raw))return null;
 const digits=raw.replace(/\D/g,'');
 if(raw.startsWith('+'))return /^[1-9]\d{7,14}$/.test(digits)?digits:null;
 if(digits.startsWith('00'))return /^[1-9]\d{7,14}$/.test(digits.slice(2))?digits.slice(2):null;
 if(/^56[2-9]\d{8}$/.test(digits))return digits;
 if(/^[2-9]\d{8}$/.test(digits))return '56'+digits;
 return null;
}
export function safeSupplierPortal(value){
 if(typeof value!=='string'||value.length>2048)return null;
 try{const url=new URL(value.trim());if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||!url.hostname)return null;return url.href}catch{return null}
}
export function supplierOrderContact(order){
 if(!order||!order.id||['draft','cancelled','closed'].includes(order.status))return null;
 const phone=normalizeVendorPhone(order.supplierPhone);
 if(phone)return {kind:'seller',label:'Contactar a vendedor',url:'https://wa.me/'+phone};
 const portal=safeSupplierPortal(order.supplierPortalUrl);
 return portal?{kind:'portal',label:'Abrir portal del proveedor',url:portal}:null;
}
