// Non-secret supplier settings. Secrets belong to a separate restricted credential owner.
const DAY=86400000;
export function normalizeSupplierOrderPolicy(input={}){
 const channel=input.channel??'none';
 if(!['seller','portal','none'].includes(channel))throw Error('INVALID_SUPPLIER_CHANNEL');
 const raw=input.dispatchDays??[];
 if(!Array.isArray(raw)||raw.length>7||raw.some(x=>!Number.isInteger(x)||x<1||x>7)||new Set(raw).size!==raw.length)throw Error('INVALID_DISPATCH_DAYS');
 let portalUrl='';
 if(input.portalUrl){
  if(typeof input.portalUrl!=='string'||input.portalUrl.length>2048)throw Error('INVALID_SUPPLIER_PORTAL');
  let u;try{u=new URL(input.portalUrl.trim())}catch{throw Error('INVALID_SUPPLIER_PORTAL')}
  if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||!u.hostname)throw Error('INVALID_SUPPLIER_PORTAL');
  portalUrl=u.href;
 }
 return {version:1,channel,dispatchDays:[...raw].sort((a,b)=>a-b),portalUrl:channel==='portal'?portalUrl:''};
}
export function readSupplierOrderPolicy(settings,phone=''){
 let value;try{value=typeof settings==='string'?JSON.parse(settings):settings}catch{}
 try{return normalizeSupplierOrderPolicy(value?.orderPolicy??{channel:phone?'seller':'none'})}catch{return normalizeSupplierOrderPolicy({channel:phone?'seller':'none'})}
}
function civilDay(day){if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day))throw Error('INVALID_ORDER_DATE');const d=new Date(day+'T00:00:00Z');if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==day)throw Error('INVALID_ORDER_DATE');return d}
export function nextSupplierDispatch({orderDate,localTime,leadDays=0,cutoffTime='',dispatchDays=[]}){
 const day=civilDay(orderDate),days=normalizeSupplierOrderPolicy({dispatchDays}).dispatchDays;
 if(!Number.isInteger(leadDays)||leadDays<0||leadDays>365||!/^([01]\d|2[0-3]):[0-5]\d$/.test(localTime)||cutoffTime&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(cutoffTime))throw Error('INVALID_DISPATCH_POLICY');
 const afterCutoff=Boolean(cutoffTime&&localTime>=cutoffTime);
 const first=new Date(day.getTime()+(leadDays+Number(afterCutoff))*DAY);
 for(let i=0;i<7;i++){
  const next=new Date(first.getTime()+i*DAY),weekday=next.getUTCDay()||7;
  if(!days.length||days.includes(weekday))return {date:next.toISOString().slice(0,10),afterCutoff,dispatchDays:days,leadDays};
 }
 throw Error('NO_DISPATCH_DAY');
}

// Chile civil time, independent of device locale or UTC offset (including DST).
// Use the company's configured time zone when multi-country support is mounted.
export function supplierDispatchSuggestion({now,leadDays=0,cutoffTime='',dispatchDays=[],timeZone='America/Santiago'}){
 if(!dispatchDays.length)return null; // legacy / unspecified calendar is not a promise
 const instant=new Date(now);
 if(!Number.isFinite(instant.getTime()))throw Error('INVALID_ORDER_DATE');
 const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(instant).filter(p=>p.type!=='literal').map(p=>[p.type,p.value]));
 return nextSupplierDispatch({orderDate:parts.year+'-'+parts.month+'-'+parts.day,localTime:parts.hour+':'+parts.minute,leadDays,cutoffTime,dispatchDays}).date;
}
