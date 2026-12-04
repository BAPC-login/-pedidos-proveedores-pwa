import assert from 'node:assert/strict';
import {assertLocalOnly} from './local-only-guard.mjs';

const base=String(process.env.NUVASTO_BASE_URL||'').replace(/\/$/,'');
const email=String(process.env.NUVASTO_E2E_EMAIL||'').trim();
const password=String(process.env.NUVASTO_E2E_PASSWORD||'');
if(process.env.NUVASTO_LOCAL_ONLY==='1')await assertLocalOnly(base);
else assert.equal(new URL(base).origin,'https://pedidos-pro-ai-dev.botreservasmultilocal.workers.dev','invoice reception E2E is allowed on isolated DEV only');
assert.equal(email,'e2e@nuvasto.dev','only reserved DEV QA identity can execute');
assert.ok(password,'DEV QA password missing');
let token='';
async function call(path,{method='GET',json,headers={}}={}){
  const response=await fetch(base+path,{method,headers:{...(token?{Authorization:'Bearer '+token}:{}),...(json?{'Content-Type':'application/json'}:{}),...headers},body:json?JSON.stringify(json):undefined});
  const data=await response.json().catch(()=>({}));
  if(!response.ok||data.ok===false)throw Object.assign(new Error(method+' '+path+' · '+response.status+' · '+(data.error||'error')), {status:response.status});
  return data;
}
const health=await call('/platform/health');
assert.equal(health.environment,'development');
assert.equal(health.developmentEnvironment,true);
token=(await call('/api/auth/login',{method:'POST',json:{email,password}})).token;
const me=await call('/api/me');
assert.equal(me.organization?.name,'Nuvasto QA','must never create test data in an unknown organization');
const [locations,centers,products,suppliers]=await Promise.all([call('/api/locations'),call('/api/cost-centers'),call('/api/products'),call('/api/suppliers?active=all')]);
const location=locations.locations.find(x=>x.name==='Laboratorio');
const center=centers.costCenters.find(x=>x.locationId===location?.id&&x.name==='E2E');
const seededSupplier=suppliers.suppliers.find(x=>x.name==='Proveedor E2E');
const ordered=products.products.find(x=>x.name==='Producto E2E');
const seededRelation=ordered?.suppliers.find(x=>x.supplierId===seededSupplier?.id);
assert.ok(location?.id&&center?.id&&seededSupplier?.id&&seededRelation?.id,'DEV QA seed must have synthetic sample products');
const suffix=Date.now().toString(36),today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Santiago'}).format(new Date());
const dateOffset=offset=>{const d=new Date(today+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+offset);return d.toISOString().slice(0,10)};
const invoiceDate=dateOffset(-1),expectedDue=dateOffset(15);
// Unique supplier isolates payment-term changes from existing QA invoice history.
const supplier=(await call('/api/suppliers',{method:'POST',json:{name:'Proveedor QA Recepción '+suffix,legalName:'QA Recepción',paymentTerms:'Crédito a 15 días'}})).supplier;
assert.ok(supplier?.id,'dedicated payment term supplier created');
await call('/api/suppliers/'+encodeURIComponent(supplier.id)+'/payment-terms',{method:'PUT',json:{type:'days',days:15,anchor:'reception'}});
await call('/api/products/'+encodeURIComponent(ordered.id)+'/suppliers',{method:'POST',json:{supplierId:supplier.id,supplierProductName:ordered.name,orderUnit:seededRelation.orderUnit||'UNIDAD',unitsPerOrderUnit:Number(seededRelation.unitsPerOrderUnit||1),quantityMultiple:1}});
const relation=(await call('/api/products?'+new URLSearchParams({supplierId:supplier.id}))).products.find(x=>x.id===ordered.id)?.suppliers.find(x=>x.supplierId===supplier.id);
assert.ok(relation?.id,'dedicated supplier relation created');
const newName='Unrequested Invoice Item QA '+suffix;
const created=(await call('/api/products',{method:'POST',json:{name:newName,baseUnit:'unidad',brand:'Nuvasto QA',contentValue:1,contentUnit:'un',costCenterIds:[center.id]}})).product;
assert.ok(created?.id,'create missing invoice product');
await call('/api/products/'+encodeURIComponent(created.id)+'/suppliers',{method:'POST',json:{supplierId:supplier.id,supplierProductName:newName,orderUnit:'UNIDAD',unitsPerOrderUnit:1,quantityMultiple:1}});
const related=(await call('/api/products?'+new URLSearchParams({supplierId:supplier.id}))).products.find(x=>x.id===created.id);
const extraRelation=related?.suppliers.find(x=>x.supplierId===supplier.id);
assert.ok(extraRelation?.id,'new product must be linked to supplier before receiving extra');
// A competing supplier has a previous invoice for the identical product.
const competitor=(await call('/api/suppliers',{method:'POST',json:{name:'Proveedor QA Comparador '+suffix,legalName:'Comparador QA',paymentTerms:'Contra entrega'}})).supplier;
assert.ok(competitor?.id,'QA competing supplier created');
await call('/api/products/'+encodeURIComponent(created.id)+'/suppliers',{method:'POST',json:{supplierId:competitor.id,supplierProductName:newName,orderUnit:'UNIDAD',unitsPerOrderUnit:1,quantityMultiple:1}});
const benchmark=await call('/api/invoices',{method:'POST',json:{supplierId:competitor.id,locationId:location.id,orderIds:[],documentType:'33',
  invoiceNumber:'QA-BASE-'+suffix,invoiceDate:dateOffset(-2),currency:'CLP',totals:{net:1000,vat:190,total:1190},markReceived:false,
  aiModel:'qa-price-history',aiConfidence:1,lines:[{productId:created.id,sourceDescription:newName,packageQty:1,invoiceQuantity:1,packSize:1,units:1,totalUnits:1,netLineTotal:1000,grossLineTotal:1190,grossUnitPrice:1190,matchMethod:'qa-history'}]}}); 
assert.ok(benchmark.invoice?.id,'baseline from another supplier recorded');
const idempotency='qa-unified-'+suffix;
const createdBatch=await call('/api/order-batches/v2',{method:'POST',headers:{'Idempotency-Key':idempotency},json:{locationId:location.id,costCenterId:center.id,deliveryMode:'all',deliveryDate:today,notes:'Synthetic DEV unified invoice reception '+suffix,items:[{supplierProductId:relation.id,quantity:1,orderUnit:relation.orderUnit||'UNIDAD',unitsPerOrderUnit:Number(relation.unitsPerOrderUnit||1)}]}});
const batch=createdBatch.batch||createdBatch;
const orderId=batch.orders?.[0]?.id;
assert.ok(orderId&&batch.batchId,'created QA order');
await call('/api/order-batches/'+encodeURIComponent(batch.batchId)+'/emit',{method:'POST',json:{}});
// Independent physical receipt without any invoice, with an extra from the supplier catalog.
const manualBatch=(await call('/api/order-batches/v2',{method:'POST',headers:{'Idempotency-Key':'manual-'+suffix},json:{locationId:location.id,costCenterId:center.id,deliveryMode:'all',deliveryDate:today,items:[{supplierProductId:relation.id,quantity:2,orderUnit:relation.orderUnit||'UNIDAD',unitsPerOrderUnit:Number(relation.unitsPerOrderUnit||1)}]}})).batch;
await call('/api/order-batches/'+encodeURIComponent(manualBatch.batchId)+'/emit',{method:'POST',json:{}});
const manualId=manualBatch.orders[0].id,manual=(await call('/api/orders/'+manualId)).order;
const manualBody={expectedRevision:manual.revision,items:[{orderItemId:manual.items[0].id,quantityAccepted:1,quantityRejected:0}],extraItems:[{productId:created.id,quantityAccepted:2,quantityRejected:0}],receivedAt:today};
const manualRequest={method:'POST',headers:{'Idempotency-Key':'receipt-'+suffix},json:manualBody};
await call('/api/orders/'+manualId+'/receptions',manualRequest);await call('/api/orders/'+manualId+'/receptions',manualRequest);
const manualAfter=(await call('/api/orders/'+manualId)).order;
assert.equal(manualAfter.items.length,1,'extra must not mutate issued order');
assert.equal(manualAfter.items[0].quantityReceived,1,'idempotent receipt');
assert.equal(manualAfter.extraItems.length,1);assert.equal(manualAfter.extraItems[0].quantityAccepted,2);
assert.equal((await call('/api/orders/'+manualId+'/invoices')).invoices.length,0,'invoice remains optional');
const manualClosed=await call('/api/orders/'+manualId+'/finalize',{method:'POST',json:{notes:'QA receipt without invoice'}});assert.equal(manualClosed.invoicePending,true);
const physical=Math.max(.001,Number(relation.unitsPerOrderUnit||1)),number='QA-UNIFIED-'+suffix,net=2000,vat=380,total=2380;
const invoice=await call('/api/invoices',{method:'POST',json:{
  supplierId:supplier.id,locationId:location.id,orderIds:[orderId],documentType:'33',invoiceNumber:number,invoiceDate,
  currency:'CLP',totals:{net,vat,total,freight:0,additionalTax:0},markReceived:true,receptionDate:today,aiModel:'qa-e2e-not-ai',aiConfidence:1,
  lines:[
    {productId:ordered.id,supplierProductId:relation.id,sourceDescription:ordered.name,packageQty:1,invoiceQuantity:1,packSize:physical,units:physical,totalUnits:physical,netLineTotal:1000,grossLineTotal:1190,grossUnitPrice:Math.round(1190/physical),receivedUnits:physical,rejectedUnits:0,extraAccepted:false,matchMethod:'qa-confirmed'},
    {productId:created.id,supplierProductId:extraRelation.id,sourceDescription:newName,packageQty:2,invoiceQuantity:2,packSize:1,units:2,totalUnits:2,netLineTotal:1000,grossLineTotal:1190,grossUnitPrice:595,receivedUnits:1,rejectedUnits:1,qualityType:'damaged',qualityNote:'QA: one extra item rejected',extraAccepted:true,matchMethod:'qa-catalog-created'}
  ]
}});
assert.ok(invoice.invoice?.id,'invoice saved');
assert.ok(!invoice.receptionError,'invoice reception must not return a partial-save error: '+String(invoice.receptionError||''));
assert.ok(invoice.reception?.id,'invoice-derived reception persisted');
assert.equal(invoice.invoice.reportingDate,today,'reporting date follows completed receipt');
assert.equal(invoice.invoice.dueDate,expectedDue,'invoice response reflects reception plus 15 days');
assert.equal(Number(invoice.reception?.extraItemCount??invoice.extraReceivedCount),1,'extra product must be recorded independently from ordered items');
const impact=(await call('/api/invoices/'+encodeURIComponent(invoice.invoice.id)+'/price-impact')).impact;
assert.equal(impact.invoiceId,invoice.invoice.id,'price impact belongs to the saved invoice');
const priceExtra=impact.lines.find(line=>line.productId===created.id);
assert.ok(priceExtra,'new extra product appears in price report');
assert.equal(priceExtra.currentPrice,595,'current price per physical unit');
assert.equal(priceExtra.sameSupplier.previousPrice,0,'no history at same supplier means zero');
assert.equal(priceExtra.sameSupplier.delta,0,'no supplier history shows zero CLP difference');
assert.equal(priceExtra.sameSupplier.percent,0,'no supplier history shows zero percent');
assert.equal(priceExtra.otherSupplier.supplierId,competitor.id,'same product is compared to a different supplier');
assert.equal(priceExtra.otherSupplier.previousPrice,1190,'previous competing supplier unit price');
assert.equal(priceExtra.otherSupplier.delta,-595,'cross supplier delta in CLP');
assert.equal(priceExtra.otherSupplier.percent,-50,'cross supplier difference in percent');
const ledger=await call('/api/finance/invoice-register?'+new URLSearchParams({supplierId:supplier.id,from:invoiceDate,to:today,invoiceNumber:number}));
assert.ok(ledger.invoices.some(item=>item.id===invoice.invoice.id),'invoice is present in finance register');
assert.ok(ledger.invoices.every(item=>item.supplierId===supplier.id),'supplier filter isolates provider');
assert.ok(ledger.invoices.every(item=>item.invoiceNumber.includes(number)),'invoice number filter');
assert.ok(ledger.invoices.every(item=>item.invoiceDate===invoiceDate),'date range filter');
assert.equal(ledger.invoices.find(item=>item.id===invoice.invoice.id)?.dueDate,expectedDue,'finance ledger reflects corrected due date');

const detail=(await call('/api/orders/'+encodeURIComponent(orderId))).order;
assert.ok(['received','reconciled'].includes(detail.status),'order records reception and may automatically reconcile a balanced invoice');
assert.equal(Number(detail.items.find(x=>x.productId===ordered.id)?.quantityReceived),1,'invoice accepted physical units normalized to order units');
const linked=await call('/api/orders/'+encodeURIComponent(orderId)+'/invoices');
assert.ok(linked.invoices?.some(x=>x.id===invoice.invoice.id),'linked invoice visible in order');
const finished=await call('/api/orders/'+encodeURIComponent(orderId)+'/finalize',{method:'POST',json:{notes:'QA unified invoice receipt success'}});
assert.equal(finished.status,'closed','order closes directly after invoice-driven reception');
assert.equal(finished.invoicePending,false);
console.log('DEV unified invoice reception v100: OK · ordered product, created supplier extra, accepted/rejected amounts, linked invoice and closure');

 // v105: context, searchable history and actual order-frequency analytics.
const eventNote='Pedido Oktoberfest QA '+suffix;
const orderContextPath='/api/orders/'+encodeURIComponent(orderId)+'/context';
const invoiceContextPath='/api/invoices/'+encodeURIComponent(invoice.invoice.id)+'/context';
const initialOrderContext=(await call(orderContextPath)).context;
assert.equal(initialOrderContext.note,'');
const updatedOrderContext=(await call(orderContextPath,{method:'PUT',json:{note:eventNote,version:initialOrderContext.version}})).context;
assert.equal(updatedOrderContext.note,eventNote);
assert.ok(updatedOrderContext.version>initialOrderContext.version);
const initialInvoiceContext=(await call(invoiceContextPath)).context;
const updatedInvoiceContext=(await call(invoiceContextPath,{method:'PUT',json:{note:eventNote,version:initialInvoiceContext.version}})).context;
assert.equal(updatedInvoiceContext.note,eventNote);
const history=await call('/api/orders/advanced?'+new URLSearchParams({view:'history',q:eventNote}));
assert.ok(history.orders.some(item=>item.id===orderId&&item.contextNote===eventNote),'archived order is searchable by current internal context');
const search=await call('/api/finance/invoice-register?'+new URLSearchParams({q:eventNote,supplierId:supplier.id,from:invoiceDate,to:today}));
assert.ok(search.invoices.some(item=>item.id===invoice.invoice.id&&item.contextNote===eventNote),'invoice is searchable by current internal context');
const invoiceSearch=await call('/api/finance/invoice-register?'+new URLSearchParams({q:number,supplierId:supplier.id}));
assert.ok(invoiceSearch.invoices.some(item=>item.id===invoice.invoice.id),'general invoice search supports invoice number');
const unchanged=(await call('/api/invoices/'+encodeURIComponent(invoice.invoice.id)+'/price-impact')).impact;
assert.equal(unchanged.lines.find(line=>line.productId===created.id)?.currentPrice,595,'internal context never modifies historical prices');
const stats=(await call('/api/dashboard/analytics-v40?'+new URLSearchParams({from:invoiceDate,to:today,locationId:location.id,supplierId:supplier.id,costCenterId:center.id}))).analytics;
assert.ok(stats.productOrderRank.some(item=>item.id===ordered.id&&item.orderCount>=1),'issued product is ranked for Chile business date '+today+'; emitted '+String(detail.emittedAt||detail.createdAt||'unknown')+'; rank count '+stats.productOrderRank.length);
assert.ok(stats.categoryOrderRank.length>0,'category frequency includes uncategorized products if applicable');
assert.ok(stats.topSuppliers.some(item=>item.id===supplier.id&&item.spend>=total),'actual invoice contributes to supplier spend');
assert.ok(stats.descriptive.count>=1&&stats.descriptive.maximum>=total,'descriptive invoice statistics use actual documents');
console.log('DEV v105: internal context, searchable history, invoice lookup, unchanged prices and dashboard rankings OK');

 // v112: use the existing synthetic supplier and relation, never a real organization.
const pendingBatch=(await call('/api/order-batches/v2',{method:'POST',headers:{'Idempotency-Key':'qa-v112-'+suffix},json:{locationId:location.id,costCenterId:center.id,deliveryMode:'all',deliveryDate:today,notes:'QA v112 '+suffix,items:[{supplierProductId:relation.id,quantity:2,orderUnit:relation.orderUnit||'UNIDAD',unitsPerOrderUnit:physical}]}}));
const pending=pendingBatch.batch||pendingBatch,pendingId=pending.orders[0].id;
const draft=(await call('/api/orders/'+encodeURIComponent(pendingId))).order;
assert.equal(draft.batchId,pending.batchId,'direct detail retains canonical emit batch');
await call('/api/order-batches/'+encodeURIComponent(pending.batchId)+'/emit',{method:'POST',json:{}});
const lateNumber='QA-V112-'+suffix;
const unlinked=(await call('/api/invoices',{method:'POST',json:{supplierId:supplier.id,locationId:location.id,orderIds:[],documentType:'33',invoiceNumber:lateNumber,invoiceDate:today,currency:'CLP',totals:{net:2000,vat:380,total:2380},markReceived:false,lines:[{productId:ordered.id,supplierProductId:relation.id,sourceDescription:ordered.name,packageQty:2,invoiceQuantity:2,packSize:physical,units:physical*2,totalUnits:physical*2,netLineTotal:2000,grossLineTotal:2380,grossUnitPrice:Math.round(1190/physical),matchMethod:'qa-confirmed'}]}})).invoice;
assert.ok(unlinked.id);
const path='/api/orders/'+encodeURIComponent(pendingId);
const candidates=await call(path+'/invoice-link?q='+encodeURIComponent(lateNumber));
assert.ok(candidates.invoices.some(i=>i.id===unlinked.id&&!i.linked));
const linkBody={invoiceId:unlinked.id,expectedRevision:candidates.orderRevision};
assert.equal((await call(path+'/invoice-link',{method:'POST',json:linkBody})).replayed,false);
assert.equal((await call(path+'/invoice-link',{method:'POST',json:linkBody})).replayed,true);
let current=(await call(path)).order;
const lineId=current.items[0].id;
const zeroBody={expectedRevision:current.revision,confirmNoDelivery:true,receivedAt:today,items:[{orderItemId:lineId,quantityAccepted:0,quantityRejected:0}]};
const zeroKey='qa-v112-zero-'+suffix;
const zero=(await call(path+'/receptions',{method:'POST',headers:{'Idempotency-Key':zeroKey},json:zeroBody})).reception;
assert.equal((await call(path+'/receptions',{method:'POST',headers:{'Idempotency-Key':zeroKey},json:zeroBody})).reception.id,zero.id);
current=(await call(path)).order;assert.equal(current.items[0].quantityReceived,0);
await call(path+'/receptions',{method:'POST',headers:{'Idempotency-Key':'qa-v112-partial-'+suffix},json:{expectedRevision:current.revision,receivedAt:today,items:[{orderItemId:lineId,quantityAccepted:1,quantityRejected:0}]}});
current=(await call(path)).order;assert.equal(current.items[0].quantityReceived,1);
assert.equal(current.receptions.filter(r=>r.status==='completed').length,2,'replayed receipt does not create another document');
assert.equal((await call(path+'/finalize',{method:'POST',json:{notes:'QA close before payment'}})).status,'closed');
const archived=await call('/api/orders/advanced?'+new URLSearchParams({view:'history',q:current.folio}));
assert.ok(archived.orders.some(o=>o.id===pendingId));
const methods=(await call('/api/finance/payment-methods')).methods;
const cash=methods.find(m=>m.kind==='cash'&&m.active!==false);assert.ok(cash?.id);
const paid=(await call('/api/finance/payment-documents',{method:'POST',json:{supplierId:supplier.id,paymentMethodId:cash.id,status:'paid',paymentDate:today,totalAmount:2380,reference:'QA '+suffix,allocations:[{invoiceId:unlinked.id,amount:2380}]}})).document;
assert.ok(paid?.id,'synthetic payment registered after operational closure');
assert.equal((await call(path)).order.status,'closed','payment must not reopen closed order');
console.log('DEV v112 PASS: direct detail, existing invoice, zero and partial receipts, replay, history and payment after closure');
