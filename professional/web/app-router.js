import {$,state,beginViewRequestScope} from './app-core.js';

const renderers=new Map();
const preferredRenderers=new Map([['dashboard','renderDashboardV82'],['receiving','renderReceivingV41']]);
let current={view:'dashboard',subview:'',depth:0};
let scrollTimer=0,running=false,activeKey='',activePromise=null,pending=null;
const key=route=>`${route.view}:${route.subview||'root'}`;
const rendererName=renderer=>String(renderer?.routeOwner||renderer?.name||'anonymous');
function desktopContentScroll(){return matchMedia('(min-width: 921px)').matches?$('#mainContent'):null}
const scrollTop=()=>Number(desktopContentScroll()?.scrollTop??document.scrollingElement?.scrollTop??window.scrollY??0);
function restoreScroll(y=0){const target=desktopContentScroll();if(target)target.scrollTo({top:Number(y||0),behavior:'auto'});else window.scrollTo({top:Number(y||0),behavior:'auto'})}
function saveScroll(){const y=scrollTop();sessionStorage.setItem(`pp:scroll:${key(current)}`,String(y));if(history.state?.pp&&history.state.view===current.view&&String(history.state.subview||'')===String(current.subview||''))history.replaceState({...history.state,scrollY:y},'',location.href)}
function updateBack(){const button=$('#routeBack');if(button)button.classList.toggle('hidden',!(current.depth>0||current.subview))}
function path(route){return `#/${route.view}${route.subview?`/${route.subview}`:''}`}
// Motion is decorative, cancellable and independent of loading or navigation.
let routeAnimations=[];
function cancelRouteMotion(){for(const animation of routeAnimations)animation?.cancel();routeAnimations=[]}
function animateRouteContent(route){
 cancelRouteMotion();
 if(current!==route||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
 const main=$('#mainContent'),heading=document.querySelector('.page-heading');
 const timing=getComputedStyle(document.documentElement),duration=Number.parseFloat(timing.getPropertyValue('--nv-motion-route-ms'))||240,easing=timing.getPropertyValue('--nv-motion-standard').trim()||'cubic-bezier(.2,.8,.2,1)';
 for(const [element,offset] of [[main,6],[heading,3]]){if(!element?.animate)continue;const animation=element.animate([{opacity:.84,transform:'translate3d(0,'+offset+'px,0)'},{opacity:1,transform:'translate3d(0,0,0)'}],{duration,easing});routeAnimations.push(animation);animation.finished.catch(()=>{})}
}


export function registerRouteRenderer(view,renderer){
  if(!view||typeof renderer!=='function')throw new Error('Registro de ruta inválido');
  const incoming={renderer,name:rendererName(renderer)},existing=renderers.get(view),preferred=preferredRenderers.get(view)||'';
  if(!existing){renderers.set(view,incoming);return true}
  if(existing.renderer===renderer)return true;
  if(preferred&&incoming.name===preferred&&existing.name!==preferred){renderers.set(view,incoming);console.info('route_owner_promoted',{view,from:existing.name,to:incoming.name});return true}
  if(preferred&&existing.name===preferred){console.warn('route_registration_blocked',{view,owner:existing.name,rejected:incoming.name});return false}
  const error=new Error(`Ruta duplicada bloqueada: ${view} (${existing.name} / ${incoming.name})`);error.code='duplicate_route_owner';throw error;
}
export function registeredRouteOwners(){return Object.freeze(Object.fromEntries([...renderers].map(([view,value])=>[view,value.name])))}
export function routeState(){return {...current}}
async function performRoute(view,subview,options){const entry=renderers.get(view),renderer=entry?.renderer;if(!renderer)throw new Error(`Vista no registrada: ${view}`);cancelRouteMotion();beginViewRequestScope();if(!options.fromHistory)saveScroll();const oldDepth=Number(history.state?.depth||0),same=current.view===view&&current.subview===subview,route={pp:true,view,subview,depth:options.fromHistory?Number(options.depth||0):(options.replace?oldDepth:same?oldDepth:oldDepth+1),scrollY:Number(options.scrollY??sessionStorage.getItem(`pp:scroll:${key({view,subview})}`)??0)};if(!options.fromHistory)history[options.replace||!history.state?.pp?'replaceState':'pushState'](route,'',path(route));current=route;state.view=view;state.subview=subview;updateBack();document.documentElement.classList.add('route-loading');document.documentElement.setAttribute('aria-busy','true');try{await renderer(route);window.dispatchEvent(new CustomEvent('pedidos:view-rendered',{detail:route}));requestAnimationFrame(()=>{if(current!==route)return;restoreScroll(options.restore||options.fromHistory?route.scrollY:0);animateRouteContent(route)});return route}finally{document.documentElement.classList.remove('route-loading');document.documentElement.removeAttribute('aria-busy')}}
async function pump(){if(running)return;running=true;try{while(pending){const request=pending;pending=null;activeKey=request.key;activePromise=performRoute(request.view,request.subview,request.options);try{const result=await activePromise;request.waiters.forEach(waiter=>waiter.resolve(result))}catch(error){if(error?.code==='request_superseded'||error?.silent)request.waiters.forEach(waiter=>waiter.resolve({superseded:true}));else request.waiters.forEach(waiter=>waiter.reject(error))}finally{activePromise=null;activeKey=''}}}finally{running=false}}
export function openRoute(view,subview='',options={}){const routeKey=key({view,subview});if(activePromise&&activeKey===routeKey&&!pending)return activePromise;if(activePromise&&activeKey!==routeKey)beginViewRequestScope();return new Promise((resolve,reject)=>{if(pending&&pending.key===routeKey){pending.waiters.push({resolve,reject});return}if(pending){pending.waiters.forEach(waiter=>waiter.resolve({superseded:true}));pending=null}pending={key:routeKey,view,subview,options,waiters:[{resolve,reject}]};void pump()})}
export function goBack(){saveScroll();if(current.depth>0)return history.back();if(current.subview)return openRoute(current.view,'home',{replace:true,restore:true});return openRoute('dashboard','',{replace:true,restore:true})}
export function initializeRouter(){const scheduleScrollSave=()=>{clearTimeout(scrollTimer);scrollTimer=setTimeout(saveScroll,120)};$('#routeBack')?.addEventListener('click',goBack);window.addEventListener('scroll',scheduleScrollSave,{passive:true});$('#mainContent')?.addEventListener('scroll',scheduleScrollSave,{passive:true});window.addEventListener('popstate',event=>{const route=event.state?.pp?event.state:{view:'dashboard',subview:'',depth:0};openRoute(route.view,route.subview||'',{fromHistory:true,restore:true,depth:route.depth,scrollY:route.scrollY}).catch(console.error)});window.addEventListener('pagehide',saveScroll);updateBack()}
export function initialRoute(){const stateRoute=history.state?.pp?history.state:null;if(stateRoute)return stateRoute;const parts=location.hash.replace(/^#\/?/,'').split('/').filter(Boolean);return{view:parts[0]||'dashboard',subview:parts[1]||'',depth:0,scrollY:Number(sessionStorage.getItem(`pp:scroll:${parts[0]||'dashboard'}:${parts[1]||'root'}`)||0)}}
