import {nowIso,HttpError} from '../core.js';
import {reportQueryMetrics} from './query-metrics-v111.js';
import {getEffectivePermissionV44} from './procurement-os-v44.js';
import {intersectScopes,invoiceVisibility,signedSql} from './finance-scope-v111.js';

const rows=result=>result?.results||[];
const number=value=>Number(value||0);
const round=(value,digits=0)=>{const factor=10**digits;return Math.round(number(value)*factor)/factor};
const mean=values=>values.length?values.reduce((sum,value)=>sum+value,0)/values.length:0;
function median(values){if(!values.length)return 0;const sorted=[...values].sort((a,b)=>a-b),middle=Math.floor(sorted.length/2);return sorted.length%2?sorted[middle]:(sorted[middle-1]+sorted[middle])/2}
function deviation(values){if(values.length<2)return 0;const average=mean(values);return Math.sqrt(values.reduce((sum,value)=>sum+(value-average)**2,0)/values.length)}
const dateOnly=value=>/^\d{4}-\d{2}-\d{2}$/.test(String(value||''))?String(value):'';
// Procurement reporting uses the same Chilean business calendar as receptions.
const businessZone='America/Santiago';
const businessFormatter=new Intl.DateTimeFormat('en-CA',{timeZone:businessZone,year:'numeric',month:'2-digit',day:'2-digit'});
export function businessDate(value=new Date()){return businessFormatter.format(new Date(value))}
const offsetFormatter=new Intl.DateTimeFormat('en-GB',{timeZone:businessZone,timeZoneName:'longOffset',hour:'2-digit'});
function offsetMinutes(value){const name=offsetFormatter.formatToParts(new Date(value)).find(part=>part.type==='timeZoneName')?.value||'GMT',match=name.match(/^GMT([+-])(\d{2}):(\d{2})$/);return match?(match[1]==='-'?-1:1)*(Number(match[2])*60+Number(match[3])):0}
export function businessDateWindow(from,to){
  const boundary=day=>{const naive=Date.parse(day+'T00:00:00Z');let candidate=naive;for(let i=0;i<3;i++)candidate=naive-offsetMinutes(candidate)*60000;
    // Santiago's spring-forward can skip midnight. The first valid local instant is the later boundary.
    if(businessDate(candidate)<day)candidate=naive-offsetMinutes(candidate)*60000;
    return new Date(candidate).toISOString()};
  const next=new Date(to+'T00:00:00Z');next.setUTCDate(next.getUTCDate()+1);
  return {start:boundary(from),end:boundary(next.toISOString().slice(0,10))};
}
function startForMonths(months,today){const date=new Date(today+'T00:00:00Z');date.setUTCDate(1);date.setUTCMonth(date.getUTCMonth()-months+1);return date.toISOString().slice(0,10)}
function monthsBetween(from,to){const start=new Date(`${from}T00:00:00Z`),end=new Date(`${to}T00:00:00Z`),result=[];start.setUTCDate(1);end.setUTCDate(1);for(let cursor=new Date(start);cursor<=end&&result.length<24;cursor.setUTCMonth(cursor.getUTCMonth()+1))result.push(cursor.toISOString().slice(0,7));return result}
function recommendations(analytics){const list=[],m=analytics.metrics;if(!m.invoiceCount)list.push({priority:'high',title:'Faltan facturas',detail:'El gasto real necesita documentos cotejados.'});if(m.pendingRate>=.3)list.push({priority:'high',title:'Pedidos pendientes',detail:`${round(m.pendingRate*100)}% de los pedidos sigue pendiente.`});if(analytics.topSuppliers[0]?.share>=.55)list.push({priority:'medium',title:'Concentración de proveedor',detail:`${analytics.topSuppliers[0].name} representa ${round(analytics.topSuppliers[0].share*100)}% del gasto filtrado.`});if(analytics.dataQuality.productsWithoutPrice)list.push({priority:'medium',title:'Completar precios faltantes',detail:`${analytics.dataQuality.productsWithoutPrice} relaciones producto–proveedor no tienen precio histórico.`});return list.length?list:[{priority:'low',title:'Operación estable',detail:'No se detectaron alertas relevantes para los filtros aplicados.'}]}

export async function getDashboardAnalyticsV40(env,actor,url){
  const started=performance.now();
  const permission=actor.role==='owner'?{source:'role',canViewFinance:true}:await getEffectivePermissionV44(env,actor);
  if(permission.source==='custom'){actor={...actor,locationScope:intersectScopes(actor.locationScope,permission.locationScope)};if(!(permission.costCenterScope||[]).includes('*'))throw new HttpError(403,'El resumen requiere una proyección por centro de costo','analytics_center_scope_pending')}
  const financeVisible=Boolean(permission.canViewFinance);
  const empty=()=>Promise.resolve({results:[],meta:{rows_read:0,rows_written:0}});
  const months=Math.max(1,Math.min(24,Math.round(number(url.searchParams.get('months'))||6)));
  const today=businessDate(),fromDate=dateOnly(url.searchParams.get('from'))||startForMonths(months,today),toDate=dateOnly(url.searchParams.get('to'))||today;
  if(!Number.isFinite(Date.parse(fromDate+'T00:00:00Z'))||!Number.isFinite(Date.parse(toDate+'T00:00:00Z'))||fromDate>toDate||Date.parse(toDate)-Date.parse(fromDate)>731*86400000)throw new HttpError(400,'Rango de fechas inválido o superior a 24 meses','invalid_date_range');
  const orderWindow=businessDateWindow(fromDate,toDate);
  const locationId=String(url.searchParams.get('locationId')||''),supplierId=String(url.searchParams.get('supplierId')||''),costCenterId=String(url.searchParams.get('costCenterId')||''),categoryId=String(url.searchParams.get('categoryId')||'');

  const scope=Array.isArray(actor.locationScope)?actor.locationScope.filter(Boolean):[];
  const unrestricted=scope.includes('*'),scopeParams=unrestricted?[]:scope;
  const orderScope=unrestricted?'1=1':scope.length?`o.location_id IN (${scope.map(()=>'?').join(',')})`:'1=0';
  const visibility=invoiceVisibility(actor),invoiceScope=visibility.where;
  // Count distinct issued orders, never add unlike physical units across categories.
  const rankBase=` FROM orders o JOIN order_items oi ON oi.order_id=o.id
    JOIN products p ON p.id=oi.product_id AND p.org_id=o.org_id
    LEFT JOIN categories c ON c.id=p.category_id AND c.org_id=o.org_id
    WHERE o.org_id=? AND o.status NOT IN ('draft','cancelled')
    AND julianday(COALESCE(o.emitted_at,o.created_at))>=julianday(?) AND julianday(COALESCE(o.emitted_at,o.created_at))<julianday(?)
    AND (?='' OR o.location_id=?) AND (?='' OR o.supplier_id=?)
    AND (?='' OR EXISTS(SELECT 1 FROM order_cost_centers oc WHERE oc.order_id=o.id AND oc.org_id=o.org_id AND oc.cost_center_id=?))
    AND (?='' OR p.category_id=?) AND ${orderScope}`;
  const rankArgs=[actor.orgId,orderWindow.start,orderWindow.end,locationId,locationId,supplierId,supplierId,costCenterId,costCenterId,categoryId,categoryId,...scopeParams];
  const productRankSql=`SELECT p.id,p.name,COUNT(DISTINCT o.id) AS order_count${rankBase} GROUP BY p.id,p.name ORDER BY order_count DESC,p.name,p.id LIMIT 20`;
  const categoryRankSql=`SELECT COALESCE(c.id,'') AS id,COALESCE(c.name,'Sin categoría') AS name,COUNT(DISTINCT o.id) AS order_count${rankBase} GROUP BY c.id,c.name ORDER BY order_count DESC,name,id LIMIT 20`;

  const orderSql=`SELECT DISTINCT o.id,o.status,COALESCE(o.emitted_at,o.created_at) AS activity_date,o.gross_total,o.location_id,o.supplier_id,s.name AS supplier_name,cc.id AS cost_center_id,cc.name AS cost_center_name
    FROM orders o JOIN suppliers s ON s.id=o.supplier_id
    LEFT JOIN order_cost_centers occ ON occ.order_id=o.id LEFT JOIN cost_centers cc ON cc.id=occ.cost_center_id
    WHERE o.org_id=? AND julianday(COALESCE(o.emitted_at,o.created_at))>=julianday(?) AND julianday(COALESCE(o.emitted_at,o.created_at))<julianday(?)
      AND (?='' OR o.location_id=?) AND (?='' OR o.supplier_id=?) AND (?='' OR occ.cost_center_id=?)
      AND (?='' OR EXISTS(SELECT 1 FROM order_items oi JOIN products p ON p.id=oi.product_id WHERE oi.order_id=o.id AND p.category_id=?))
      AND ${orderScope}
    ORDER BY activity_date`;
  const invoiceSql=`SELECT DISTINCT i.id,i.invoice_date AS activity_date,${signedSql('i.document_type','i.gross_total')} AS gross_total,i.document_type,i.supplier_id,s.name AS supplier_name
    FROM invoices i JOIN suppliers s ON s.id=i.supplier_id
    WHERE i.org_id=? AND i.status!='void' AND date(i.invoice_date) BETWEEN date(?) AND date(?)
      AND (?='' OR i.supplier_id=?)
      AND (?='' OR EXISTS(SELECT 1 FROM invoice_order_links iol_location JOIN orders o_location ON o_location.id=iol_location.order_id WHERE iol_location.invoice_id=i.id AND o_location.location_id=?))
      AND (?='' OR EXISTS(SELECT 1 FROM invoice_order_links iol JOIN order_cost_centers occ ON occ.order_id=iol.order_id WHERE iol.invoice_id=i.id AND occ.cost_center_id=?))
      AND (?='' OR EXISTS(SELECT 1 FROM invoice_lines il JOIN products p ON p.id=il.product_id WHERE il.invoice_id=i.id AND p.category_id=?))
      AND ${invoiceScope}
    ORDER BY i.invoice_date`;
  const categorySql=`SELECT COALESCE(c.name,'Sin categoría') AS name,COALESCE(SUM(${signedSql('i.document_type','il.gross_line_total')}),0) AS spend
    FROM invoice_lines il JOIN invoices i ON i.id=il.invoice_id LEFT JOIN products p ON p.id=il.product_id LEFT JOIN categories c ON c.id=p.category_id
    WHERE i.org_id=? AND i.status!='void' AND date(i.invoice_date) BETWEEN date(?) AND date(?) AND (?='' OR i.supplier_id=?)
      AND (?='' OR EXISTS(SELECT 1 FROM invoice_order_links iol_location JOIN orders o_location ON o_location.id=iol_location.order_id WHERE iol_location.invoice_id=i.id AND o_location.location_id=?))
      AND (?='' OR EXISTS(SELECT 1 FROM invoice_order_links iol JOIN order_cost_centers occ ON occ.order_id=iol.order_id WHERE iol.invoice_id=i.id AND occ.cost_center_id=?))
      AND (?='' OR p.category_id=?) AND ${invoiceScope} GROUP BY COALESCE(c.name,'Sin categoría') ORDER BY spend DESC LIMIT 12`;
  const centerSql=`SELECT COALESCE(cc.name,'Sin centro') AS name,COALESCE(SUM(${signedSql('i.document_type','i.gross_total')}),0) AS spend,COUNT(DISTINCT i.id) AS documents
    FROM invoices i JOIN (SELECT DISTINCT io.org_id,io.invoice_id,oc.cost_center_id FROM invoice_order_links io JOIN order_cost_centers oc ON oc.order_id=io.order_id AND oc.org_id=io.org_id) occ ON occ.invoice_id=i.id AND occ.org_id=i.org_id JOIN cost_centers cc ON cc.id=occ.cost_center_id AND cc.org_id=i.org_id
    WHERE i.org_id=? AND i.status!='void' AND date(i.invoice_date) BETWEEN date(?) AND date(?) AND (?='' OR i.supplier_id=?)
      AND (?='' OR EXISTS(SELECT 1 FROM invoice_order_links iol_location JOIN orders o_location ON o_location.id=iol_location.order_id WHERE iol_location.invoice_id=i.id AND o_location.location_id=?))
      AND (?='' OR cc.id=?) AND (?='' OR EXISTS(SELECT 1 FROM invoice_lines il JOIN products p ON p.id=il.product_id WHERE il.invoice_id=i.id AND p.category_id=?))
    AND ${invoiceScope} GROUP BY cc.id,cc.name ORDER BY spend DESC LIMIT 12`;

  const detail=url.searchParams.get('detail');
  if(detail){
    const page=Math.min(1000,Math.max(1,Math.floor(Number(url.searchParams.get('page'))||1))),limit=30,offset=(page-1)*limit,entity=String(url.searchParams.get('entity')||'').slice(0,200);
    const orderArgs=[actor.orgId,orderWindow.start,orderWindow.end,locationId,locationId,supplierId,supplierId,costCenterId,costCenterId,categoryId,categoryId,...scopeParams];
    const invoiceArgs=[actor.orgId,fromDate,toDate,supplierId,supplierId,locationId,locationId,costCenterId,costCenterId,categoryId,categoryId,...visibility.params];
    let sql,args,kind='order';
    if(detail==='orders'||detail==='status'){
      sql='SELECT x.id,o.folio label,x.supplier_name subtitle,x.activity_date date,x.status status,'+(financeVisible?'x.gross_total':'NULL')+' amount FROM ('+orderSql+') x JOIN orders o ON o.id=x.id AND o.org_id=? '+(detail==='status'?'WHERE x.status=? ':'')+'GROUP BY x.id ORDER BY x.activity_date DESC,x.id';args=[...orderArgs,actor.orgId,...(detail==='status'?[entity]:[])];
    }else if(detail==='product'||detail==='category'){
      sql='SELECT DISTINCT o.id,o.folio label,s.name subtitle,COALESCE(o.emitted_at,o.created_at) date,o.status status,'+(financeVisible?'o.gross_total':'NULL')+' amount'+rankBase.replace(' FROM orders o ',' FROM orders o JOIN suppliers s ON s.id=o.supplier_id AND s.org_id=o.org_id ')+' AND '+(detail==='product'?'p.id=?':"COALESCE(c.id,'')=?")+' ORDER BY date DESC,o.id';args=[...rankArgs,entity];
    }else{
      if(!financeVisible)throw new HttpError(403,'Sin permiso financiero','forbidden');
      kind='invoice';
      if(['invoices','positive','supplier','month'].includes(detail)){
        const extra=detail==='positive'?'WHERE x.gross_total>0':detail==='supplier'?'WHERE x.supplier_id=?':detail==='month'?'WHERE substr(x.activity_date,1,7)=?':'';
        sql='SELECT x.id,i.invoice_number label,x.supplier_name subtitle,x.activity_date date,i.status status,x.gross_total amount FROM ('+invoiceSql+') x JOIN invoices i ON i.id=x.id AND i.org_id=? '+extra+' ORDER BY date DESC,x.id';args=[...invoiceArgs,actor.orgId,...(['supplier','month'].includes(detail)?[entity]:[])];
      }else if(detail==='categorySpend'){
        sql=categorySql.replace(/^SELECT[\s\S]*?FROM invoice_lines/, "SELECT i.id,i.invoice_number label,COALESCE(c.name,'Sin categoría') subtitle,i.invoice_date date,i.status status,SUM("+signedSql('i.document_type','il.gross_line_total')+") amount FROM invoice_lines").replace(/GROUP BY COALESCE\(c.name,'Sin categoría'\)[\s\S]*$/,"AND COALESCE(c.name,'Sin categoría')=? GROUP BY i.id ORDER BY date DESC,i.id");args=[...invoiceArgs,entity];
      }else if(detail==='centerSpend'){
        sql=centerSql.replace(/^SELECT[\s\S]*?FROM invoices/, "SELECT i.id,i.invoice_number label,cc.name subtitle,i.invoice_date date,i.status status,"+signedSql('i.document_type','i.gross_total')+" amount FROM invoices").replace(/GROUP BY cc.id,cc.name[\s\S]*$/,"AND cc.name=? GROUP BY i.id,cc.id ORDER BY date DESC,i.id");args=[...invoiceArgs,entity];
      }else throw new HttpError(400,'Detalle desconocido','invalid_detail');
    }
    const data=rows(await env.DB.prepare(sql+' LIMIT ? OFFSET ?').bind(...args,limit+1,offset).all());
    return{detail:{kind,rows:data.slice(0,limit),page,hasMore:data.length>limit}};
  }
  const [orderResult,invoiceResult,categoryResult,centerResult,priceResult,productRankResult,categoryRankResult]=await Promise.all([
    env.DB.prepare(orderSql).bind(actor.orgId,orderWindow.start,orderWindow.end,locationId,locationId,supplierId,supplierId,costCenterId,costCenterId,categoryId,categoryId,...scopeParams).all(),
    financeVisible?env.DB.prepare(invoiceSql).bind(actor.orgId,fromDate,toDate,supplierId,supplierId,locationId,locationId,costCenterId,costCenterId,categoryId,categoryId,...visibility.params).all():empty(),
    financeVisible?env.DB.prepare(categorySql).bind(actor.orgId,fromDate,toDate,supplierId,supplierId,locationId,locationId,costCenterId,costCenterId,categoryId,categoryId,...visibility.params).all():empty(),
    financeVisible?env.DB.prepare(centerSql).bind(actor.orgId,fromDate,toDate,supplierId,supplierId,locationId,locationId,costCenterId,costCenterId,categoryId,categoryId,...visibility.params).all():empty(),
    financeVisible&&unrestricted?env.DB.prepare('SELECT COUNT(*) AS total FROM supplier_products WHERE org_id=? AND active=1 AND last_gross_unit_price<=0').bind(actor.orgId).all():empty(),
    env.DB.prepare(productRankSql).bind(...rankArgs).all(),
    env.DB.prepare(categoryRankSql).bind(...rankArgs).all()
  ]);

  const orders=[...new Map(rows(orderResult).map(row=>[row.id,row])).values()],invoices=rows(invoiceResult),invoiceValues=invoices.map(item=>number(item.gross_total)).filter(value=>value>0),netInvoiceValues=invoices.map(item=>number(item.gross_total)),orderValues=orders.map(item=>number(item.gross_total)).filter(value=>value>0);
  const pendingStates=new Set(['requested','approved','sent','confirmed','partially_received']),pending=orders.filter(item=>pendingStates.has(item.status)).length,received=orders.filter(item=>['received','reconciled','closed'].includes(item.status)).length,cancelled=orders.filter(item=>item.status==='cancelled').length;
  const statusMap=new Map();for(const order of orders)statusMap.set(order.status,(statusMap.get(order.status)||0)+1);
  const supplierMap=new Map();for(const item of invoices){const current=supplierMap.get(item.supplier_id)||{id:item.supplier_id,name:item.supplier_name,spend:0,documents:0};current.spend+=number(item.gross_total);current.documents++;supplierMap.set(item.supplier_id,current)}
  const supplierTotal=[...supplierMap.values()].reduce((sum,item)=>sum+item.spend,0),topSuppliers=[...supplierMap.values()].sort((a,b)=>b.spend-a.spend).slice(0,10).map(item=>({...item,share:supplierTotal?item.spend/supplierTotal:0}));
  const series=monthsBetween(fromDate,toDate),monthMap=new Map(series.map(month=>[month,{month,orders:0,spend:0,estimatedSpend:0}]));for(const order of orders){const month=order.activity_date?businessDate(order.activity_date).slice(0,7):'',item=monthMap.get(month);if(item){item.orders++;item.estimatedSpend+=number(order.gross_total)}}for(const invoice of invoices){const item=monthMap.get(String(invoice.activity_date||'').slice(0,7));if(item)item.spend+=number(invoice.gross_total)}
  const spend=netInvoiceValues.reduce((sum,value)=>sum+value,0),estimatedSpend=orderValues.reduce((sum,value)=>sum+value,0),average=mean(invoiceValues),std=deviation(invoiceValues),monthly=[...monthMap.values()];
  const previous=monthly.at(-2)?.spend||0,current=monthly.at(-1)?.spend||0;
  const analytics={generatedAt:nowIso(),filters:{months,fromDate,toDate,locationId,supplierId,costCenterId,categoryId},metrics:{orders:orders.length,pending,received,cancelled,invoiceCount:invoices.length,spend,estimatedSpend,averageOrder:round(mean(orderValues)),averageInvoice:round(average),pendingRate:orders.length?pending/orders.length:0,cancelledRate:orders.length?cancelled/orders.length:0,completionRate:orders.length?received/orders.length:0,suppliersUsed:supplierMap.size,monthDeltaPct:previous?round((current/previous-1)*100,1):0},descriptive:{count:invoiceValues.length,mean:round(average),median:round(median(invoiceValues)),minimum:invoiceValues.length?Math.min(...invoiceValues):0,maximum:invoiceValues.length?Math.max(...invoiceValues):0,standardDeviation:round(std),coefficientOfVariation:average?round(std/average,3):0},statusBreakdown:[...statusMap].map(([status,total])=>({status,total})),monthly,topSuppliers,productOrderRank:rows(productRankResult).map(item=>({id:item.id,name:item.name,orderCount:number(item.order_count)})),categoryOrderRank:rows(categoryRankResult).map(item=>({id:item.id,name:item.name,orderCount:number(item.order_count)})),spendBasis:'signed_documents',costCenterSpendBasis:'associated_documents_non_additive',categorySpend:rows(categoryResult).map(item=>({category:item.name,spend:number(item.spend)})),costCenterSpend:rows(centerResult).map(item=>({name:item.name,spend:number(item.spend),documents:number(item.documents)})),dataQuality:{productsWithoutPrice:number(rows(priceResult)[0]?.total)}};
  analytics.financeVisible=financeVisible;
  if(!financeVisible){for(const key of ['spend','estimatedSpend','averageOrder','averageInvoice','invoiceCount','monthDeltaPct','suppliersUsed'])analytics.metrics[key]=null;analytics.descriptive=null;analytics.monthly=analytics.monthly.map(({month,orders})=>({month,orders}));analytics.recommendations=[]}else analytics.recommendations=recommendations(analytics);
  const metrics=reportQueryMetrics(env,'analytics.dashboard',started,[orderResult,invoiceResult,categoryResult,centerResult,priceResult,productRankResult,categoryRankResult]);if(env.LOCAL_METRICS==='true')analytics.queryMetrics=metrics;return analytics;
}
