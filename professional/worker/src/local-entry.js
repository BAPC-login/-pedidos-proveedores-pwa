// Not imported by either deployed Worker. Fail closed outside the loopback lab.
import combined from '../../../worker/src/combined.js';
const ORIGIN='http://127.0.0.1:8787';
export default {
  async fetch(request,env,ctx){
    const url=new URL(request.url);
    if(url.origin!==ORIGIN)return new Response('Local only',{status:403});
    if(url.pathname==='/_local/ready')return Response.json({localOnly:true,origin:ORIGIN,synthetic:true,aiExternal:false});
    // Explicit allowlist: ignore inherited cloud secrets and all external AI keys.
    const local={DB:env.DB,FILES:env.FILES,ASSETS:env.ASSETS,
      ENVIRONMENT:'development',PRODUCT_NAME:'Nuvasto LOCAL QA',
      REQUIRE_R2:'true',ALLOWED_ORIGINS:ORIGIN,PURCHASE_CONTEXTS_ENABLED:'true',LOCAL_METRICS:'true',
      IP_HASH_SALT:'local-synthetic-fixture-only-not-a-production-secret',
      BOOTSTRAP_ADMIN_TOKEN:'local-bootstrap-synthetic-only',
      GEMINI_API_KEY:'',AI_ENDPOINT:ORIGIN};
    return combined.fetch(request,local,ctx);
  }
};
