import {$} from './app-core.js';
let initialized=false,applying=false,observer=null;
const screens={startup:'#startupScreen',auth:'#authScreen',app:'#appShell'};
function detectedScreen(){const app=$(screens.app),auth=$(screens.auth);if(app&&!app.classList.contains('hidden'))return'app';if(auth&&!auth.classList.contains('hidden'))return'auth';return'startup'}
function applyScreen(screen){
  if(applying)return;applying=true;
  try{
    const changed=document.body.dataset.uiScreen!==screen;
    if(changed)document.body.dataset.uiScreen=screen;
    for(const [name,selector] of Object.entries(screens)){
      const node=$(selector);if(!node)continue;
      const visible=name===screen;
      if(name==='startup'&&!visible&&node.classList.contains('launch-exit'))node.classList.remove('launch-exit');
      // Never write an unchanged observed class (WebKit can emit mutation records).
      if(node.classList.contains('hidden')===visible)node.classList.toggle('hidden',!visible);
      if(node.hidden===visible)node.hidden=!visible;
      if(node.inert===visible)node.inert=!visible;
      if(node.getAttribute('aria-hidden')!==String(!visible))node.setAttribute('aria-hidden',String(!visible));
      if(visible){if(node.style.getPropertyValue('display'))node.style.removeProperty('display')}
      else if(node.style.getPropertyValue('display')!=='none'||node.style.getPropertyPriority('display')!=='important')node.style.setProperty('display','none','important');
    }
    if(changed)requestAnimationFrame(()=>window.scrollTo({top:0,left:0,behavior:'auto'}));
  }finally{applying=false}
}
function syncScreen(){applyScreen(detectedScreen())}
function injectStyles(){if($('#nuvastoScreenState'))return;const style=document.createElement('style');style.id='nuvastoScreenState';style.textContent='#startupScreen[hidden]:not(.launch-exit),#authScreen[hidden],#appShell[hidden]{display:none!important;visibility:hidden!important;pointer-events:none!important}body[data-ui-screen="startup"] #authScreen,body[data-ui-screen="startup"] #appShell,body[data-ui-screen="auth"] #startupScreen:not(.launch-exit),body[data-ui-screen="auth"] #appShell,body[data-ui-screen="app"] #startupScreen:not(.launch-exit),body[data-ui-screen="app"] #authScreen{display:none!important;visibility:hidden!important;pointer-events:none!important}#startupScreen.launch-exit{display:grid!important;visibility:visible!important;pointer-events:none!important}';document.head.append(style)}
export function initializeScreenState(){if(initialized)return;initialized=true;injectStyles();syncScreen();observer=new MutationObserver(records=>{if(applying)return;if(records.some(record=>record.type==='attributes'))queueMicrotask(syncScreen)});for(const selector of Object.values(screens)){const node=$(selector);if(node)observer.observe(node,{attributes:true,attributeFilter:['class']})}window.addEventListener('pageshow',syncScreen)}
