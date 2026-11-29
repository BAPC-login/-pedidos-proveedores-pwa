// Request-local observation. Never log SQL bindings, document contents, tokens or user identifiers.
export function queryMetrics(label,started,results){
 const metas=results.map(result=>result?.meta||{});
 const sum=key=>metas.length&&metas.every(m=>Number.isFinite(m[key]))?metas.reduce((a,m)=>a+m[key],0):null;
 return{label,durationMs:Math.round((performance.now()-started)*100)/100,statements:results.length,rowsRead:sum('rows_read'),rowsWritten:sum('rows_written')};
}
export function reportQueryMetrics(env,label,started,results){
 const data=queryMetrics(label,started,results);
 if(String(env.LOCAL_METRICS||'')==='true')console.info('nuvasto_local_sql_metric',JSON.stringify(data));
 return data;
}
