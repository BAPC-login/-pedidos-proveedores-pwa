// Pure helpers: no persisted credentials, no tenant inferred from a pending operation.
export function identityOf(me){
 const orgId=String(me?.organization?.id||me?.user?.organizationId||''),userId=String(me?.user?.id||'');
 return orgId&&userId?{orgId,userId}:null;
}
export function belongsTo(mutation,identity){
 return Boolean(identity&&mutation?.orgId===identity.orgId&&mutation?.userId===identity.userId);
}
export function replayable(mutations,identity){
 return mutations.filter(item=>belongsTo(item,identity)).sort((a,b)=>String(a.createdAt).localeCompare(String(b.createdAt))||String(a.id).localeCompare(String(b.id)));
}
