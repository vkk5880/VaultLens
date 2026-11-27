import type {AnalyticsQuery} from './analytics-query';
import type {DatasetManifest} from '../knowledge/dataset';
import {minorUnits} from './decimal';
type Row=Record<string,unknown>;
const sign=(n:bigint)=>n<0n?-1:n>0n?1:0;
const encoder=new TextEncoder();
function binary(a:string,b:string){
 const x=encoder.encode(a),y=encoder.encode(b);
 for(let i=0;i<Math.min(x.length,y.length);i++)if(x[i]!==y[i])return x[i]!<y[i]!?-1:1;
 return x.length-y.length;
}
export function exactGroupOrder(rows:readonly Row[],q:AnalyticsQuery,m:DatasetManifest):Row[]{
 if(rows.length>10000)throw new Error('QUOTA');
 const orders=[...q.order,...q.groups.filter(g=>!q.order.some(o=>o.output===g)).map(output=>({output,direction:'asc' as const}))];
 const col=(id:string)=>{const c=m.columns.find(c=>c.id===id);if(!c)throw new Error('INVALID_INPUT');return c;};
 return [...rows].sort((a,b)=>{
  for(const order of orders){
   const key=order.output,x=a[key],y=b[key];
   if(x===null||y===null){if(x!==y)return x===null?1:-1;continue;}
   if(typeof x!=='string'||typeof y!=='string')throw new Error('INVALID_INPUT');
   let comparison=0;
   if(key.startsWith('a')){
    const spec=q.aggregates[Number(key.slice(1))-1]!;
    if(spec.op==='avg'){
     const c=col(spec.column),nx=a[key+'_count'],ny=b[key+'_count'];
     if(typeof nx!=='string'||typeof ny!=='string'||!/^\d+$/.test(nx)||!/^\d+$/.test(ny)||BigInt(nx)<1n||BigInt(ny)<1n)throw new Error('INVALID_INPUT');
     comparison=sign(minorUnits(x,c.scale)*BigInt(ny)-minorUnits(y,c.scale)*BigInt(nx));
    }else if(spec.op==='countRows'||spec.op==='countNonNull')comparison=sign(BigInt(x)-BigInt(y));
    else {const c=col(spec.column);comparison=['integer','decimal'].includes(c.type)?sign(minorUnits(x,c.scale)-minorUnits(y,c.scale)):binary(x,y);}
   }else{
    const c=col(key);comparison=['integer','decimal'].includes(c.type)?sign(minorUnits(x,c.scale)-minorUnits(y,c.scale)):binary(x,y);
   }
   if(comparison)return order.direction==='asc'?comparison:-comparison;
  }
  return 0;
 }).slice(0,q.limit);
}
