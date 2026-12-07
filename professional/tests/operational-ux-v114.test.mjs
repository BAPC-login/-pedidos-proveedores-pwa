import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {normalizeVendorPhone,safeSupplierPortal,supplierOrderContact} from '../web/supplier-contact-v114.js';
import {normalizeSupplierOrderPolicy,readSupplierOrderPolicy,nextSupplierDispatch,supplierDispatchSuggestion} from '../../worker/src/supplier-order-policy-v114.js';
test('supplier dispatch policy preserves selected weekdays and accounts for Chile civil cutoff',()=>{
 assert.deepEqual(normalizeSupplierOrderPolicy({channel:'portal',dispatchDays:[5,1,3],portalUrl:'https://portal.example.com/orders'}),{version:1,channel:'portal',dispatchDays:[1,3,5],portalUrl:'https://portal.example.com/orders'});
 assert.equal(readSupplierOrderPolicy('{}','912345678').channel,'seller');
 assert.throws(()=>normalizeSupplierOrderPolicy({dispatchDays:[1,1]}),/INVALID_DISPATCH/);
 assert.throws(()=>normalizeSupplierOrderPolicy({channel:'portal',portalUrl:'https://user:password@portal.example.com/'}),/INVALID_SUPPLIER_PORTAL/);
 const input={orderDate:'2026-12-04',localTime:'15:59',leadDays:0,cutoffTime:'16:00',dispatchDays:[1,3,5]};
 assert.equal(nextSupplierDispatch(input).date,'2026-12-04');
 assert.equal(nextSupplierDispatch({...input,localTime:'16:00'}).date,'2026-12-07');
 assert.equal(nextSupplierDispatch({...input,leadDays:2}).date,'2026-12-07');
 assert.equal(nextSupplierDispatch({...input,orderDate:'2026-12-06',leadDays:2}).date,'2026-12-09');
 assert.throws(()=>nextSupplierDispatch({...input,orderDate:'2026-02-30'}),/INVALID_ORDER_DATE/);
});
test('contact action prefers phone, falls back to HTTPS portal, disappears without either; never attaches PDF',()=>{
 const order={id:'o',status:'sent'};
 assert.equal(normalizeVendorPhone('9 1234 5678'),'56912345678');
 assert.equal(normalizeVendorPhone('invalid'),null);
 assert.equal(safeSupplierPortal('javascript:alert(1)'),null);
 assert.equal(safeSupplierPortal('https://user:secret@portal.example.com/'),null);
 assert.equal(safeSupplierPortal('https://portal.example.com/?token=secret'),null);
 assert.deepEqual(supplierOrderContact({...order,supplierPhone:'+56 9 1234 5678',supplierPortalUrl:'https://portal.example.com/'}),{kind:'seller',label:'Contactar a vendedor',url:'https://wa.me/56912345678'});
 assert.equal(supplierOrderContact({...order,supplierPortalUrl:'https://portal.example.com/'}).kind,'portal');
 assert.equal(supplierOrderContact(order),null);
 assert.equal(supplierOrderContact({...order,status:'draft',supplierPhone:'912345678'}),null);
 assert.equal(supplierOrderContact({...order,status:'closed',supplierPhone:'912345678'}),null);
});
test('catalog matrix exposes bounded rows and columns, horizontal scroll and filter resets',()=>{
 const source=readFileSync(new URL('../web/app-catalog.js',import.meta.url),'utf8');
 assert.match(source,/products\.slice\(from,to\)/);
 assert.match(source,/slice\(columnPage\*MATRIX_SUPPLIERS,\(columnPage\+1\)\*MATRIX_SUPPLIERS\)/);
 assert.match(source,/tbody\.insertAdjacentHTML\('beforeend'/);
 assert.match(source,/data-matrix-col="1"/);
 assert.match(source,/overflow-x:auto!important/);
 assert.match(source,/scrollBy\(/);
 assert.match(source,/rowCount=MATRIX_PRODUCTS;columnPage=0;render\(false\)/);
 assert.match(source,/loadObserver\.observe\(sentinel\)/);
 assert.match(source,/grid\.insertAdjacentHTML\('beforeend'/);
});

test('dispatch recommendation uses Chile local time rather than UTC or device time',()=>{
 const policy={leadDays:0,cutoffTime:'16:00',dispatchDays:[1,3,5]};
 assert.equal(supplierDispatchSuggestion({...policy,now:'2026-12-04T18:59:00Z'}),'2026-12-04');
 assert.equal(supplierDispatchSuggestion({...policy,now:'2026-12-04T19:00:00Z'}),'2026-12-07');
 assert.equal(supplierDispatchSuggestion({...policy,dispatchDays:[],now:'2026-12-04T19:00:00Z'}),null);
});
