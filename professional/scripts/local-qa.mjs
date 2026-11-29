import {spawnSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {assertLocalOnly,LOCAL_ORIGIN} from '../tests/local-only-guard.mjs';
await assertLocalOnly(LOCAL_ORIGIN);
const env={...process.env,NUVASTO_LOCAL_ONLY:'1',NUVASTO_BASE_URL:LOCAL_ORIGIN,NUVASTO_E2E_EMAIL:'e2e@nuvasto.dev',NUVASTO_E2E_PASSWORD:'Local-QA-'+randomBytes(18).toString('hex'),NUVASTO_BOOTSTRAP_TOKEN:'local-bootstrap-synthetic-only'};
for(const key of Object.keys(env))if(/^(CLOUDFLARE_|CF_API_|GEMINI_)/.test(key))delete env[key];
const steps=['tests/development-seed.mjs','scripts/local-migrate-v111.mjs','tests/development-unified-invoice-reception-v100.mjs','tests/local-enterprise-api-v111.mjs'];
if(process.argv.includes('--browser'))steps.push('tests/development-browser-smoke-v107.mjs');
for(const path of steps){
  const result=spawnSync(process.execPath,[path],{env,stdio:'inherit'});
  if(result.status!==0)process.exit(result.status||1);
}
