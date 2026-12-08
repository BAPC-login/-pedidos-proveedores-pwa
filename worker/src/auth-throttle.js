// Gate unauthenticated credential operations before any D1 or password work.
// Cloudflare rate limiting is per colo and approximate, not a global quota.
const PUBLIC_AUTH_PATHS=new Set(['/api/auth/login','/api/bootstrap','/api/auth/passkeys/login/options','/api/auth/passkeys/login/verify']);
export async function guardPublicAuth(request,env){
 const path=new URL(request.url).pathname;
 if(request.method!=='POST'||!PUBLIC_AUTH_PATHS.has(path))return null;
 const limiter=env.AUTH_RATE_LIMITER;
 const response=(status,code,message)=>new Response(JSON.stringify({ok:false,error:message,code}),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Retry-After':'60','X-Content-Type-Options':'nosniff'}});
 if(typeof limiter?.limit!=='function')return response(503,'auth_guard_unavailable','El acceso está temporalmente protegido. Intenta nuevamente.');
 // This header is supplied by Cloudflare; do not trust user-defined XFF.
 const key='nuvasto:auth:'+String(request.headers.get('CF-Connecting-IP')||'unknown').slice(0,64);
 try{const result=await limiter.limit({key});return result.success?null:response(429,'rate_limited','Demasiados intentos. Intenta nuevamente en un minuto.')}
 catch{return response(503,'auth_guard_unavailable','El acceso está temporalmente protegido. Intenta nuevamente.')}
}
