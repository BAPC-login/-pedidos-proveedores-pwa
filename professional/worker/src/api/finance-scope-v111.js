import {HttpError} from '../core.js';
import {getEffectivePermissionV44} from './procurement-os-v44.js';
export function intersectScopes(base,custom){
 const a=Array.isArray(base)?[...new Set(base.filter(Boolean))]:[],c=Array.isArray(custom)?[...new Set(custom.filter(Boolean))]:[];
 if(a.includes('*'))return c;
 if(c.includes('*'))return a;
 return a.filter(id=>c.includes(id));
}
// Fail closed for organization-wide aggregates until line-level allocations are defined.
export async function financeActor(env,actor,{organizationWide=false}={}){
 const p=actor.role==='owner'?{canViewFinance:true,source:'role'}:await getEffectivePermissionV44(env,actor);
 if(!p.canViewFinance)throw new HttpError(403,'Tu perfil no tiene permiso financiero','procurement_permission_denied');
 const locationScope=p.source==='custom'?intersectScopes(actor.locationScope,p.locationScope):actor.locationScope||[];
 if(!locationScope.length)throw new HttpError(403,'No hay locales autorizados','location_scope_denied');
 if(p.source==='custom'&&!(p.costCenterScope||[]).includes('*'))throw new HttpError(403,'La vista financiera requiere asignación contable por centro para tu perfil','finance_center_scope_pending');
 if(organizationWide&&!locationScope.includes('*'))throw new HttpError(403,'El resumen global requiere alcance de todos los locales','finance_scope_pending');
 return {...actor,locationScope};
}
// A whole invoice is visible only if every linked location is allowed.
export function invoiceVisibility(actor,alias='i'){
 const scope=Array.isArray(actor.locationScope)?actor.locationScope.filter(Boolean):[];
 if(scope.includes('*'))return{where:'1=1',params:[]};
 if(!scope.length)return{where:'1=0',params:[]};
 return{where:`EXISTS(SELECT 1 FROM invoice_location_links v WHERE v.org_id=${alias}.org_id AND v.invoice_id=${alias}.id) AND NOT EXISTS(SELECT 1 FROM invoice_location_links v WHERE v.org_id=${alias}.org_id AND v.invoice_id=${alias}.id AND v.location_id NOT IN (${scope.map(()=>'?').join(',')}))`,params:scope};
}
export const signedAmount=(type,amount)=>['61','NC','CREDIT_NOTE'].includes(String(type||'').toUpperCase())?-Math.abs(Number(amount||0)):Number(amount||0);
export const signedSql=(type,amount)=>`CASE WHEN upper(coalesce(${type},'')) IN ('61','NC','CREDIT_NOTE') THEN -abs(coalesce(${amount},0)) ELSE coalesce(${amount},0) END`;
