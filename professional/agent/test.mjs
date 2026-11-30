import assert from 'node:assert/strict';
import {test} from 'node:test';
import {makeLocalClient} from './client.mjs';
const token='synthetic-test-session-token';
const marker={localOnly:true,synthetic:true,aiExternal:false,origin:'http://127.0.0.1:8787'};
const fixture={id:'p1',name:'QA Product',active:true,suppliers:[{id:'r1',supplierId:'s1',supplierName:'QA Supplier',orderUnit:'CAJA',unitsPerOrderUnit:6,lastGrossUnitPrice:100}],costCenters:[{id:'c1',name:'QA',locationId:'l1'}]};
test('local client refuses external, non-QA or mutating access; preview uses scoped catalog',async()=>{
 const requests=[];
 const fetcher=async (input,init)=>{const u=new URL(input);requests.push([u.href,init?.method||'GET']);assert.equal(u.origin,marker.origin);
 if(u.pathname==='/_local/ready')return Response.json(marker);
 assert.equal(init.headers.Authorization,'Bearer '+token);
 if(u.pathname==='/api/me')return Response.json({organization:{name:'Nuvasto QA'},user:{email:'e2e@nuvasto.dev'}});
 if(u.pathname==='/api/catalog/products')return Response.json({products:[fixture],page:{hasMore:false}});
 throw new Error('Unexpected route');
 };
 const api=makeLocalClient({token,fetcher});await api.verify();
 const result=await api.previewDraft({productId:'p1',supplierId:'s1',costCenterId:'c1',quantity:2});
 assert.equal(result.estimatedGross,1200);assert.equal(result.previewOnly,true);
 assert.ok(requests.every(([,method])=>method==='GET'));
 assert.ok(requests.some(([u])=>u.includes('productId=p1')));
 assert.equal((await api.products({q:'QA',limit:10})).products[0].name,'QA Product');
 await assert.rejects(makeLocalClient({token,fetcher:async()=>Response.json({...marker,localOnly:false})}).verify(),/Refusing/);
});

test('MCP protocol negotiates and lists only bounded read-only tools',async()=>{
 const {createServer}=await import('./server.mjs');
 const {Client}=await import('@modelcontextprotocol/sdk/client/index.js');
 const {InMemoryTransport}=await import('@modelcontextprotocol/sdk/inMemory.js');
 const api={products:async()=>({products:[{name:'QA Product'}]}),orders:async()=>({}),invoices:async()=>({}),statistics:async()=>({}),finance:async()=>({}),productInsights:async()=>({}),receptionQueue:async()=>({}),compareSuppliers:async()=>({}),eventBudgets:async()=>({}),previewDraft:async()=>({previewOnly:true})};
 const server=createServer(api),client=new Client({name:'local-test',version:'1.0.0'});
 const [a,b]=InMemoryTransport.createLinkedPair();
 try{
  await server.connect(a);await client.connect(b);
  const listed=await client.listTools();assert.equal(listed.tools.length,10);
  assert.ok(listed.tools.every(t=>t.annotations.readOnlyHint===true&&t.annotations.destructiveHint===false));
  const result=await client.callTool({name:'search_products',arguments:{q:'QA',limit:1}});assert.equal(result.isError,undefined);assert.match(result.content[0].text,/QA Product/);
 }finally{await client.close();await server.close()}
});
