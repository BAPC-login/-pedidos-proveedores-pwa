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
    const context=await browser.newContext(options);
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
    await page.locator('[data-v113-detail="invoices"]').first().click();
    await page.locator('#v113DrillRows').waitFor({state:'visible'});
    await page.waitForFunction(()=>!document.querySelector('#v113DrillRows')?.textContent.includes('Cargando'));
    assert.match(await page.locator('#v113DrillRows').textContent(),/Página 1/);
    await page.locator('#modalClose').click();
    await page.evaluate(async()=>{const {openRoute}=await import('/app-router.js');await openRoute('catalog')});
    await page.locator('#v32CatalogContent .v32-product-card').first().waitFor({state:'visible',timeout:30000});
    await page.locator('#v32NewProduct').click();await page.getByRole('heading',{name:'Nuevo producto'}).waitFor({state:'visible'});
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
    await page.locator('[data-v32-view="list"]').click();await page.locator('[data-v32-suppliers]').first().click();await page.locator('[data-v32-supplier-link]').first().waitFor({state:'visible'});await page.locator('#modalClose').click();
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
