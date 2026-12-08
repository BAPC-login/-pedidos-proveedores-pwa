import assert from 'node:assert/strict';
import {assertLocalOnly} from './local-only-guard.mjs';
import { chromium, webkit, devices } from 'playwright';

const base=String(process.env.NUVASTO_BASE_URL||'').replace(/\/$/,'');
const email=String(process.env.NUVASTO_E2E_EMAIL||'');
const password=String(process.env.NUVASTO_E2E_PASSWORD||'');
if(process.env.NUVASTO_LOCAL_ONLY==='1')await assertLocalOnly(base);
else assert.equal(new URL(base).origin,'https://pedidos-pro-ai-dev.botreservasmultilocal.workers.dev','isolated DEV only');
assert.equal(email,'e2e@nuvasto.dev');
assert.ok(password);
const health=await fetch(base+'/platform/health').then(r=>r.json());
assert.equal(health.environment,'development');
assert.equal(health.developmentEnvironment,true);
for(const [engine,options,label] of [[webkit,devices['iPhone 15'],'iPhone WebKit'],[chromium,{viewport:{width:1440,height:900}},'desktop Chromium']]){
  const browser=await engine.launch({headless:true});
  try{
    const context=await browser.newContext({...options,...(process.env.NUVASTO_LOCAL_ONLY==='1'?{serviceWorkers:'block'}:{})});
    const page=await context.newPage();
    const faults=[],apiFaults=[],trace=[];
    page.on('framenavigated',frame=>{if(frame===page.mainFrame())trace.push({event:'navigation',path:new URL(frame.url()).pathname})});
    page.on('request',request=>{const path=new URL(request.url()).pathname;if(path.startsWith('/api/'))trace.push({event:'request',method:request.method(),path})});
    page.on('requestfailed',request=>{const path=new URL(request.url()).pathname;if(path.startsWith('/api/'))trace.push({event:'requestfailed',path,error:request.failure()?.errorText})});
    page.on('response',async response=>{const path=new URL(response.url()).pathname;if(!path.startsWith('/api/')||response.status()<400)return;const payload=await response.json().catch(()=>({}));apiFaults.push({path,status:response.status(),code:String(payload.code||''),error:String(payload.error||'').slice(0,400)})});
    page.on('pageerror',error=>faults.push(error.message));
    page.on('console',message=>{if(/duplicate_route_owner|Ruta duplicada bloqueada/.test(message.text()))faults.push(message.text())});
    await page.goto(base,{waitUntil:'domcontentloaded',timeout:60000});
    await page.locator('#loginEmail').waitFor({state:'visible',timeout:30000});
    await page.locator('#loginEmail').fill(email);
    await page.locator('#loginPassword').fill(password);
    const loginResponse=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/auth/login'&&response.request().method()==='POST',{timeout:30000});
    await page.locator('#loginForm button[type=submit]').click();
    try{const response=await loginResponse;assert.equal(response.status(),200,'password authentication response')}catch(error){console.error('Login request failure',label,JSON.stringify({trace,apiFaults,faults}));throw error}
    try{await page.locator('#appShell').waitFor({state:'visible',timeout:60000})}catch(error){console.error('Authenticated UI failure',label,JSON.stringify({trace,apiFaults,faults,toast:await page.locator('#toastRegion').textContent().catch(()=>null)}));throw error}
    await page.locator('#startupScreen').waitFor({state:'hidden',timeout:3000});
    assert.equal(await page.locator('#startupScreen').evaluate(node=>getComputedStyle(node).display),'none','launch overlay cannot cover authenticated shell');
    await page.locator('#v82DashboardFilters').waitFor({state:'visible',timeout:10000});
    await page.locator('#v82DashboardContent .v82-kpis').first().waitFor({state:'visible',timeout:60000});
    // Render the same authenticated synthetic data with opt-in visual styles disabled/enabled.
    // These are actual browser screenshots, not design mockups or a separate old deployment.
    const visualEvidence=async(scope,selector,screen)=>{
      if(process.env.NUVASTO_VISUAL_QA!=='1')return;
      const root=page.locator(scope),target=page.locator(selector).first();
      await root.waitFor({state:'visible'});await target.waitFor({state:'visible'});
      const original=await page.evaluate(()=>({theme:document.documentElement.dataset.theme,scheme:document.documentElement.style.colorScheme}));
      const fs=await import('node:fs/promises'),dir=process.env.NUVASTO_VISUAL_DIR||'/tmp/nuvasto-visual';
      await fs.mkdir(dir,{recursive:true});
      const slug=label.toLowerCase().replace(/[^a-z0-9]+/g,'-');
      const cls=scope.slice(1);
      try{
        for(const theme of ['dark','light']){
          await page.evaluate(value=>{document.documentElement.dataset.theme=value;document.documentElement.style.colorScheme=value},theme);
          await root.evaluate((el,c)=>el.classList.remove(c),cls);
          // Capture page, not the complete long scroll surface.
          await target.scrollIntoViewIfNeeded();
          await page.screenshot({path:dir+'/'+slug+'-'+screen+'-'+theme+'-before.png',animations:'disabled'});
          const restored=page.locator('#mainContent > section').first();
          await restored.evaluate((el,c)=>el.classList.add(c),cls);
          await target.scrollIntoViewIfNeeded();
          await page.screenshot({path:dir+'/'+slug+'-'+screen+'-'+theme+'-after.png',animations:'disabled'});
          const data=await target.evaluate(el=>{
            const cs=getComputedStyle(el),r=el.getBoundingClientRect();
            const shell=document.querySelector('#mainContent').getBoundingClientRect();
            const buttons=[...el.querySelectorAll('button')].filter(b=>b.getClientRects().length).map(b=>({height:b.getBoundingClientRect().height,width:b.getBoundingClientRect().width,text:b.textContent}));
            return {background:cs.backgroundColor,radius:cs.borderTopLeftRadius,left:r.left,right:r.right,shellLeft:shell.left,shellRight:shell.right,buttons};
          });
          assert.equal(data.radius,'0px',screen+' grouped row');
          assert.equal(data.background,'rgba(0, 0, 0, 0)',screen+' flattened row surface');
          assert.ok(data.left>=data.shellLeft-2&&data.right<=data.shellRight+2,screen+' no row overflow');
          for(const b of data.buttons)assert.ok(b.height>=43.5,screen+' touch height '+b.text);
          console.log('VISUAL_QA',JSON.stringify({label,screen,theme,...data}));
        }
      }finally{await page.locator('#mainContent > section').first().evaluate((el,c)=>el.classList.add(c),cls);await page.evaluate(value=>{document.documentElement.dataset.theme=value.theme;document.documentElement.style.colorScheme=value.scheme},original)}
    };
    await visualEvidence('.nv-ops-dashboard','#v82DashboardContent .v82-kpi','dashboard');
    const alignment=await page.locator('#v82DashboardContent .v82-kpi').first().evaluate(el=>{const n=el.querySelector('strong'),a=el.getBoundingClientRect(),b=n.getBoundingClientRect();return{centerDelta:Math.abs((a.left+a.right-b.left-b.right)/2),align:getComputedStyle(n).textAlign}});
    assert.ok(alignment.centerDelta<2&&alignment.align==='center','KPI centered inside its cell');
    const snapshot=async(name)=>{
      if(process.env.NUVASTO_VISUAL_QA!=='1')return;
      const fs=await import('node:fs/promises'),dir=process.env.NUVASTO_VISUAL_DIR||'/tmp/nuvasto-visual';
      await fs.mkdir(dir,{recursive:true});
      const original=await page.evaluate(()=>({theme:document.documentElement.dataset.theme,scheme:document.documentElement.style.colorScheme}));
      try{for(const theme of ['dark','light']){await page.evaluate(value=>{document.documentElement.dataset.theme=value;document.documentElement.style.colorScheme=value},theme);await page.screenshot({path:dir+'/'+label.toLowerCase().replace(/[^a-z0-9]+/g,'-')+'-v117-'+name+'-'+theme+'.png',animations:'disabled'})}}
      finally{await page.evaluate(value=>{document.documentElement.dataset.theme=value.theme;document.documentElement.style.colorScheme=value.scheme},original)}
    };
    await snapshot('dashboard');
    // Motion preference is checked on the real routed page and modal.
    await page.emulateMedia({reducedMotion:'reduce'});
    const motionTokens=await page.evaluate(()=>{const s=getComputedStyle(document.documentElement);return [s.getPropertyValue('--nv-motion-press').trim(),s.getPropertyValue('--nv-motion-sheet').trim()]});
    assert.deepEqual(motionTokens,['120ms','320ms']);
    await page.evaluate(async()=>{const {openRoute}=await import('/app-router.js');await openRoute('orders');await openRoute('dashboard')});
    await page.waitForFunction(()=>!document.documentElement.hasAttribute('aria-busy'));
    assert.equal(await page.locator('#mainContent').evaluate(el=>el.getAnimations().length),0,'reduced motion must suppress route animations');
    await page.emulateMedia({reducedMotion:'no-preference'});
    console.log('Motion route preference PASS',label);


    await page.locator('[data-v113-detail="invoices"]').first().click();
    await page.locator('#v113DrillRows').waitFor({state:'visible'});
    await page.waitForFunction(()=>!document.querySelector('#v113DrillRows')?.textContent.includes('Cargando'));
    assert.match(await page.locator('#v113DrillRows').textContent(),/Página 1/);
    await page.locator('#modalClose').click();
    await page.evaluate(async()=>{const {openRoute}=await import('/app-router.js');await openRoute('catalog')});
    await page.locator('#v32CatalogContent .v32-product-card').first().waitFor({state:'visible',timeout:30000});
    await visualEvidence('.nv-ops-catalog','#v32CatalogContent .v32-product-card','products');
    await page.locator('#v32NewProduct').click();await page.getByRole('heading',{name:'Nuevo producto'}).waitFor({state:'visible'});
    if(process.env.NUVASTO_LOCAL_ONLY==='1'){
      const original=await page.evaluate(()=>document.documentElement.dataset.theme);
      for(const theme of ['dark','light','dark']){
        await page.evaluate(value=>{document.documentElement.dataset.theme=value;document.documentElement.style.colorScheme=value},theme);
        if(theme==='dark'){
          await page.waitForFunction(()=>{const node=document.querySelector('#modalBody input[name="name"]');return node&&getComputedStyle(node).backgroundColor==='rgb(41, 41, 46)'},{},{timeout:4000});
          const colors=await page.locator('#modalBody').evaluate(node=>({bg:getComputedStyle(node).backgroundColor,input:getComputedStyle(node.querySelector('input[name="name"]')).backgroundColor,text:getComputedStyle(node.querySelector('input[name="name"]')).color,label:getComputedStyle(node.querySelector('.field>span')).color}));
          assert.equal(colors.bg,'rgb(24, 24, 27)');assert.equal(colors.input,'rgb(41, 41, 46)');assert.equal(colors.text,'rgb(245, 245, 247)');assert.equal(colors.label,'rgb(212, 212, 220)');
        }
      }
      await page.evaluate(value=>{document.documentElement.dataset.theme=value;document.documentElement.style.colorScheme=''},original);
    }
    const advanced=page.locator('#modalBody .nv-advanced');
    assert.equal(await advanced.count(),1);
    assert.equal(await advanced.evaluate(node=>node.open),false);
    assert.equal(await page.locator('#modalBody input[name="barcode"]').isVisible(),false);
    await advanced.locator('summary').click();
    assert.equal(await page.locator('#modalBody input[name="barcode"]').isVisible(),true);
    await advanced.locator('summary').click();
    await snapshot('product-form');
    const newName='QA producto navegador '+Date.now();
    await page.locator('#modalBody input[name="name"]').fill(newName);
    await page.locator('#modalBody select[name="supplierId"]').selectOption({index:1});
    await page.locator('#modalBody input[name="costCenterIds"]').first().check();
    await page.locator('#modalSubmit').click();
    await page.locator('#modal').waitFor({state:'hidden',timeout:30000});
    await page.locator('#v32CatalogSearch').fill(newName);
    await page.locator('#v32CatalogContent .v32-product-card').filter({hasText:newName}).waitFor({state:'visible',timeout:30000});
    await page.locator('#v32CatalogSearch').fill('');
    await page.locator('[data-v32-view="matrix"]').click();await page.locator('.v32-matrix').waitFor({state:'visible'});
    if(process.env.NUVASTO_LOCAL_ONLY==='1'){
      const route='**/api/catalog/matrix*';
      let fixtureRequests=0;
      await page.evaluate(()=>sessionStorage.removeItem('nuvasto:v32:filters:catalog'));
      await page.route(route,async interception=>{
        const response=await interception.fetch(),payload=await response.json();fixtureRequests++;
        const product=payload.products[0],supplier=payload.suppliers[0];
        assert.ok(product&&supplier);
        payload.products=[...payload.products,...Array.from({length:80},(_,i)=>({...product,id:'synthetic-scroll-'+i,name:'QA scroll '+String(i).padStart(3,'0')}))];
        payload.suppliers=[...payload.suppliers,...Array.from({length:12},(_,i)=>({...supplier,id:'synthetic-supplier-'+i,name:'QA proveedor '+i}))];
        await interception.fulfill({response,json:payload});
      });
      await page.evaluate(async()=>{const {renderCatalogV32}=await import('/app-catalog.js');await renderCatalogV32()});
      await page.locator('.v81-matrix-scroll').waitFor({state:'visible'});
      assert.ok(fixtureRequests>0,'synthetic catalog interception must execute');
      await page.waitForFunction(()=>document.querySelectorAll('.v32-matrix tbody tr').length>=32);
      const before=await page.locator('.v32-matrix tbody tr').count();
      assert.ok(before>=32);
      const scroll=await page.locator('.v81-matrix-scroll').evaluate(el=>{el.scrollLeft=400;return{left:el.scrollLeft,width:el.clientWidth,total:el.scrollWidth}});
      assert.ok(scroll.total>scroll.width&&scroll.left>0,'matrix horizontal scrolling');
      await page.locator('#v81LoadMore').scrollIntoViewIfNeeded();
      await page.waitForFunction(n=>document.querySelectorAll('.v32-matrix tbody tr').length>n,before);
      assert.ok(await page.locator('.v81-matrix-scroll').evaluate(el=>el.scrollLeft)>0,'append preserves horizontal offset');
      assert.ok(await page.locator('.v32-matrix tbody tr').count()>32,'later products must be appended');
      // Scroll-only pagination must finish both views, with or without the observer.
      const scrollLast=async(selector)=>{for(let i=0;i<12;i++){const progress=await page.evaluate(sel=>({count:document.querySelectorAll(sel).length,more:!!document.querySelector('#v81LoadMore'),button:!!document.querySelector('button#v81LoadMore')}),selector);assert.equal(progress.button,false,'no manual load-more button');if(!progress.more)return progress.count;await page.locator(selector).last().scrollIntoViewIfNeeded();await page.waitForFunction(({sel,n})=>document.querySelectorAll(sel).length>n||!document.querySelector('#v81LoadMore'),{sel:selector,n:progress.count},{timeout:10000})}throw Error('catalog did not exhaust scroll batches')};
      const matrixTotal=await scrollLast('.v32-matrix tbody tr');
      assert.ok(matrixTotal>=80);
      const requestsBefore=fixtureRequests;
      await page.locator('[data-v32-view="list"]').click();
      await page.locator('#v32CatalogContent .v32-product-card').first().waitFor({state:'visible'});
      assert.equal(await scrollLast('#v32CatalogContent .v32-product-card'),matrixTotal,'list and matrix reach all products');
      assert.equal(fixtureRequests,requestsBefore,'append does not repeat matrix network fetch');
      await page.evaluate(()=>{window.__qaCatalogObserver=window.IntersectionObserver;window.IntersectionObserver=undefined;document.querySelector('#v32CatalogSearch').value='QA scroll';document.querySelector('#v32CatalogSearch').dispatchEvent(new Event('input',{bubbles:true}))});
      await page.waitForFunction(()=>document.querySelector('#v81CatalogCount')?.textContent.includes('80 productos'));
      assert.equal(await scrollLast('#v32CatalogContent .v32-product-card'),80,'scroll fallback exhausts filtered products');
      await page.evaluate(()=>{window.IntersectionObserver=window.__qaCatalogObserver;delete window.__qaCatalogObserver;document.querySelector('#v32CatalogSearch').value='';document.querySelector('#v32CatalogSearch').dispatchEvent(new Event('input',{bubbles:true}))});
      await page.locator('[data-v32-view="matrix"]').click();
      console.log('Catalog automatic pagination PASS: list, matrix, fallback, no duplicate matrix fetch',label);
      await page.unroute(route);
      await page.evaluate(async()=>{const {renderCatalogV32}=await import('/app-catalog.js');await renderCatalogV32()});
      await page.locator('.v81-matrix-scroll').waitFor({state:'visible'});
    }
    await page.locator('[data-v32-view="list"]').click();await page.locator('[data-v32-suppliers]').first().click();await page.locator('[data-v32-supplier-link]').first().waitFor({state:'visible'});await page.locator('#modalClose').click();
    if(process.env.NUVASTO_LOCAL_ONLY==='1'){
      // Use the actual local command API to create an active emitted order. Earlier QA closes its fixtures.
      const login=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})}).then(r=>r.json());
      assert.ok(login.token);
      const call=async(path,method='GET',json,headers={})=>{
        const r=await fetch(base+path,{method,headers:{Authorization:'Bearer '+login.token,...(json?{'Content-Type':'application/json'}:{}),...headers},body:json?JSON.stringify(json):undefined});
        const payload=await r.json();assert.ok(r.ok&&payload.ok!==false,method+' '+path+' '+r.status+' '+(payload.error||''));return payload;
      };
      assert.equal((await call('/api/me')).organization?.name,'Nuvasto QA');
      const [locations,centers,products,suppliers]=await Promise.all(['/api/locations','/api/cost-centers','/api/products','/api/suppliers?active=all'].map(p=>call(p)));
      const location=locations.locations.find(x=>x.name==='Laboratorio'),center=centers.costCenters.find(x=>x.locationId===location?.id&&x.name==='E2E'),supplier=suppliers.suppliers.find(x=>x.name==='Proveedor E2E'),product=products.products.find(x=>x.name==='Producto E2E'),relation=product?.suppliers.find(x=>x.supplierId===supplier?.id);
      assert.ok(location?.id&&center?.id&&relation?.id);
      const today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Santiago'}).format(new Date());
      const batch=(await call('/api/order-batches/v2','POST',{locationId:location.id,costCenterId:center.id,deliveryMode:'all',deliveryDate:today,notes:'QA nota visible solo en detalle',items:[{supplierProductId:relation.id,quantity:1,orderUnit:relation.orderUnit||'UNIDAD',unitsPerOrderUnit:Number(relation.unitsPerOrderUnit||1)}]},{'Idempotency-Key':'qa-menu-'+label+'-'+Date.now()})).batch;
      await call('/api/order-batches/'+encodeURIComponent(batch.batchId)+'/emit','POST',{});
      const orderId=batch.orders[0].id;
      await page.evaluate(async()=>{sessionStorage.removeItem('nuvasto:v32:filters:orders');const {openRoute}=await import('/app-router.js');await openRoute('orders')});
      const more=page.locator('[data-v114-order-more="'+orderId+'"]');
      await more.waitFor({state:'visible',timeout:30000});
      const card=more.locator('xpath=ancestor::article[1]');
      await visualEvidence('.nv-ops-orders','[data-v32-order-card="'+orderId+'"]','orders');
      await more.click();await page.locator('#modal .v114-order-choices').waitFor({state:'visible'});
      const checkCompact=async()=>{
        const dimensions=await page.locator('#modalFrame').evaluate(el=>{const r=el.getBoundingClientRect();return {width:r.width,height:r.height,x:r.x,y:r.y,vw:innerWidth,vh:innerHeight,footer:getComputedStyle(document.querySelector('#modalFoot')).display,mode:document.querySelector('#modal').dataset.presentation}});
        assert.equal(dimensions.mode,'compact');assert.equal(dimensions.footer,'none');
        assert.ok(dimensions.width<=400&&dimensions.width<=dimensions.vw-30,'compact window width');
        assert.ok(dimensions.height<dimensions.vh-24&&dimensions.height<580,'content-sized height');
        assert.ok(Math.abs(dimensions.x+dimensions.width/2-dimensions.vw/2)<5,'centered horizontally');
        assert.ok(dimensions.y>=8,'window must stay inside viewport');
      };
      await checkCompact();
      const labels=await page.locator('#modal [data-v114-choice]').allTextContents();
      assert.ok(labels.length>0);assert.ok(labels.every(l=>!['Ver detalle','Observación interna','Vista previa PDF','Recepcionar','Colaboración interna','Documentos','Compartir PDF'].includes(l.trim())));
      await page.locator('#modalClose').click();
      await card.locator('[data-v32-order-primary]').click();
      await page.locator('#modal .v114-order-choices').waitFor({state:'visible'});
      assert.deepEqual(await page.locator('#modal [data-v114-choice]').allTextContents(),['Ver pedido / detalle','Recepcionar']);
      await checkCompact();
      await page.locator('#modalClose').click();
      const detail=(await call('/api/orders/'+encodeURIComponent(orderId))).order;
      await call('/api/orders/'+encodeURIComponent(orderId)+'/receptions','POST',{expectedRevision:detail.revision,items:[{orderItemId:detail.items[0].id,quantityAccepted:1,quantityRejected:0}],receivedAt:today},{'Idempotency-Key':'qa-menu-receipt-'+orderId});
      await page.evaluate(async()=>{const {openRoute}=await import('/app-router.js');await openRoute('orders')});
      await page.locator('[data-v114-order-more="'+orderId+'"]').click();
      await page.locator('#modal [data-v114-choice="close"]').waitFor({state:'visible'});
      await checkCompact();
      await page.locator('#modalClose').click();
      await page.locator('[data-v32-order-primary="'+orderId+'"]').click();
      await page.locator('#modal [data-v114-choice="close"]').click();
      await page.locator('#modalSubmit').waitFor({state:'visible'});
      assert.equal(await page.locator('#modal').getAttribute('data-presentation'),'standard','confirmation restores normal modal');
      await page.locator('#modalSubmit').click();
      await page.locator('#modal').waitFor({state:'hidden',timeout:30000});
      assert.equal((await call('/api/orders/'+encodeURIComponent(orderId))).order.status,'closed');
      await page.locator('[data-v32-order-card="'+orderId+'"]').waitFor({state:'detached',timeout:30000});
      assert.equal(await page.locator('.side-nav [data-view="history"],.bottom-nav [data-view="history"]').count(),0,'one navigation destination');
      await page.locator('[data-nv-order-mode="history"]').click();
      await page.locator('.nv-unified-orders [data-v32-order-card="'+orderId+'"]').waitFor({state:'visible',timeout:30000});
      assert.equal(await page.locator('[data-nv-order-mode="history"]').getAttribute('aria-pressed'),'true');
      await snapshot('history');
      const historyRow=page.locator('.nv-unified-orders [data-v32-order-card="'+orderId+'"]');
      assert.equal(await historyRow.evaluate(el=>getComputedStyle(el).borderTopLeftRadius),'0px','history uses grouped row');
      assert.equal(await historyRow.locator('.nv-order-total').count(),1);
      assert.equal(await page.locator('.bottom-nav [data-view="orders"]').getAttribute('class').then(c=>c.includes('active')),true);
      await page.locator('[data-nv-order-mode="orders"]').click();
      await page.locator('[data-nv-order-mode="orders"][aria-pressed="true"]').waitFor({state:'visible'});
      // Touch events are dispatched on non-interactive whitespace, not controls.
      const swipe=async(dx)=>page.locator('.nv-unified-orders .nv-order-section-label').evaluate((el,delta)=>{
        const x=innerWidth/2,y=200;
        for(const [type,px] of [['touchstart',x],['touchend',x+delta]]){
          const event=new Event(type,{bubbles:true});const touch={clientX:px,clientY:y};
          Object.defineProperties(event,{touches:{value:type==='touchstart'?[touch]:[]},changedTouches:{value:[touch]}});
          el.dispatchEvent(event);
        }
      },dx);
      // A selected segment is painted before its asynchronous data request completes.
      // Wait for the real route completion, not merely the new segment markup.
      const settled=async(mode)=>{await page.locator('[data-nv-order-mode="'+mode+'"][aria-pressed="true"]').waitFor({state:'visible'});await page.waitForFunction(value=>location.hash==='#/'+value&&!document.documentElement.hasAttribute('aria-busy')&&!document.querySelector('#v32OrderGrid .v32-skeleton'),mode);assert.equal(await page.locator('.nv-unified-orders [role="alert"]').count(),0)};
      await settled('orders');
      await swipe(-100);await settled('history');
      await swipe(100);await settled('orders');
      await snapshot('orders');
      try{await page.evaluate(async()=>{const {openRoute}=await import('/app-router.js');await openRoute('receiving')})}catch(error){console.error('Receiving navigation diagnostic',label,JSON.stringify({trace:trace.slice(-25),apiFaults,faults}));throw error}
      await page.locator('.v41-page').waitFor({state:'visible'});await snapshot('receiving');
      await page.evaluate(async()=>{const {openRoute}=await import('/app-router.js');await openRoute('suppliers')});
      await page.locator('.supplier-v94-grid').waitFor({state:'visible'});await snapshot('suppliers');
            console.log('Unified orders tabs, legacy routes, advanced disclosure and swipe PASS',label);

      console.log('Compact menus and receipt-to-close PASS: '+label);
      // Actual master order modal: large synthetic catalogue, isolated draft endpoint.
      const masterProductsRoute='**/api/products',masterDraftRoute='**/api/autosave*';
      let masterRequests=0;
      await page.route(masterProductsRoute,async interception=>{
        const response=await interception.fetch(),payload=await response.json();masterRequests++;
        const source=payload.products.find(p=>p.id===product.id);assert.ok(source);
        payload.products=[...payload.products,...Array.from({length:170},(_,i)=>({...source,id:'qa-master-scroll-'+i,name:'QA master scroll '+String(i).padStart(3,'0')}))];
        await interception.fulfill({response,json:payload});
      });
      await page.route(masterDraftRoute,interception=>interception.fulfill({json:{ok:true,draft:null}}));
      await page.evaluate(async({fallback,loc,centerId})=>{
        const {clearResponseCache}=await import('/app-core.js');clearResponseCache();
        for(const key of Object.keys(localStorage))if(key.startsWith('nuvasto:master-draft:'))localStorage.removeItem(key);
        if(fallback){window.__masterObserver=window.IntersectionObserver;window.IntersectionObserver=undefined}
        const {openMasterOrder}=await import('/app-master-order.js');await openMasterOrder();
        const location=document.querySelector('#orderFileLocation');if(location.tagName==='SELECT'){location.value=loc;location.dispatchEvent(new Event('change',{bubbles:true}))}
        const center=document.querySelector('#orderFileCenter');center.value=centerId;center.dispatchEvent(new Event('change',{bubbles:true}));
      },{fallback:label==='desktop Chromium',loc:location.id,centerId:center.id});
      const masterRows=page.locator('#orderFileProducts [data-order-product]');
      await page.locator('#orderFileSearch').fill('QA master scroll');
      await page.waitForFunction(()=>document.querySelector('#masterVisibleCount')?.textContent.includes('de 170 productos'));
      assert.ok(masterRequests>0,'large fixture reached master order');
      assert.equal(await page.locator('#masterLoadMore').count(),0,'no manual pagination button');
      const initialCount=await masterRows.count();assert.ok(initialCount>=80&&initialCount<170);
      const first=masterRows.first().locator('[data-core-quantity]');await first.fill('7');
      await first.evaluate(el=>{window.__masterFirstInput=el});
      const requestsBeforeScroll=masterRequests;
      // Capture handler identity; appending may not rebind the original row.
      await first.evaluate(el=>{window.__masterInputHandler=el.oninput});
      const tail=masterRows.last().locator('[data-core-quantity]');
      const tailId=await tail.evaluate(el=>el.closest('[data-order-product]').dataset.orderProduct);
      await tail.focus();await tail.press('Enter');
      await page.waitForFunction(id=>document.activeElement?.matches('#modalSubmit')||document.activeElement?.matches('[data-core-quantity]')&&document.activeElement.closest('[data-order-product]').dataset.orderProduct!==id,tailId);
      assert.equal(await first.evaluate(el=>el.oninput===window.__masterInputHandler),true,'old row listeners remain intact');

      for(let i=0;i<6;i++){
        const n=await masterRows.count();if(n===170)break;
        await masterRows.last().scrollIntoViewIfNeeded();
        await page.waitForFunction(count=>document.querySelectorAll('#orderFileProducts [data-order-product]').length>count,n,{timeout:15000});
      }
      assert.equal(await masterRows.count(),170);
      assert.equal(await page.locator('#masterLoadSentinel').isVisible(),false);
      assert.equal(await first.evaluate(el=>el===window.__masterFirstInput&&el.value==='7'),true,'append preserves original edited input');
      const ids=await masterRows.evaluateAll(rows=>rows.map(row=>row.dataset.orderProduct));assert.equal(new Set(ids).size,170);
      assert.equal(masterRequests,requestsBeforeScroll,'scroll does not fetch products again');
      await page.locator('#masterSelectedOnly').click();await page.waitForFunction(()=>document.querySelector('#masterVisibleCount')?.textContent.includes('1 de 1 productos'));
      assert.equal(await masterRows.count(),1);assert.equal(await masterRows.first().locator('[data-core-quantity]').inputValue(),'7');
      await page.locator('#masterSelectedOnly').click();await page.waitForFunction(()=>document.querySelector('#masterVisibleCount')?.textContent.includes('de 170 productos'));
      assert.ok(await masterRows.count()<170,'filter resets mounted window');
      await snapshot('master-list');
      await page.locator('#modalClose').click();await page.locator('#modal').waitFor({state:'hidden'});
      await page.evaluate(()=>{if(window.__masterObserver){window.IntersectionObserver=window.__masterObserver;delete window.__masterObserver}delete window.__masterFirstInput;for(const key of Object.keys(localStorage))if(key.startsWith('nuvasto:master-draft:'))localStorage.removeItem(key)});
      await page.unroute(masterProductsRoute);
      // Keep the synthetic autosave interception for the lifetime of this test context.
      console.log('Master order automatic pagination PASS: 170 unique rows, preserved quantity, filter reset, no refetch',label);

    }
    await page.evaluate(async()=>{const {openRoute}=await import('/app-router.js');await openRoute('audit')});
    await page.locator('#v113AuditConfig').click();await page.locator('#v113AuditConfig.primary').waitFor({state:'visible'});
    const owners=await page.evaluate(async()=>{const router=await import('/app-router.js');return router.registeredRouteOwners()});
    assert.equal(owners.receiving,'renderReceivingV41');
    assert.equal(owners.dashboard,'renderDashboardV82');
    for(const view of ['orders','history','catalog','suppliers','finance','operations'])assert.ok(owners[view],'missing active route '+view);
    assert.equal(await page.locator('#workspaceName').textContent(),'Nuvasto QA');
    await page.evaluate(async()=>{const {openRoute}=await import('/app-router.js');await openRoute('receiving')});
    await page.getByRole('heading',{name:'Bandeja de recepciones'}).waitFor({state:'visible',timeout:30000});
    await page.evaluate(async()=>{const {openRoute}=await import('/app-router.js');await openRoute('dashboard')});
    await page.locator('#v82DashboardContent .v82-kpis').first().waitFor({state:'visible',timeout:60000});
    await page.reload({waitUntil:'domcontentloaded'});
    await page.locator('#appShell').waitFor({state:'visible',timeout:60000});
    await page.locator('#v82DashboardContent .v82-kpis').first().waitFor({state:'visible',timeout:60000});
    assert.deepEqual(faults,[],'browser runtime errors');
    console.log('Authenticated browser smoke PASS: '+label);
    await context.close();
  }finally{await browser.close()}
}
