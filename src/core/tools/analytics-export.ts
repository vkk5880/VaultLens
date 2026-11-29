import type {Source} from '../contracts/domain';
import {identity,revision,source as sourceSchema} from '../contracts/domain';
import type {AnalyticsResult} from './analytics-result';
import {resultSchema} from './analytics-result';

/** Formula-like text is escaped, including whitespace/control-prefixed formulas. */
export function csvField(value:string,untrusted=true):string{
 const text=untrusted&&/^[\s\u0000-\u001f]*[=+\-@]/u.test(value)?"'"+value:value;
 return '"'+text.replaceAll('"','""')+'"';
}
export function resultHeaders(result:AnalyticsResult):string[]{
 const column=(id:string)=>result.manifest.columns.find(c=>c.id===id);
 return [...result.query.groups.map(id=>column(id)?.label??id),
  ...result.query.aggregates.map(a=>{
   if(!('column' in a))return 'Row count';
   const c=column(a.column);
   const unit=a.op==='countNonNull'?null:c?.currency??c?.unit;
   return a.op+' '+(c?.label??a.column)+(unit?' ('+unit+')':'');
  })];
}
/** Creates data for the host's existing explicit export review. Never downloads or transmits. */
export function prepareAnalyticsCsv(input:unknown,authorized:boolean):string{
 if(!authorized)throw new Error('POLICY_DENIED');
 const result=resultSchema.parse(input);
 const lines=[resultHeaders(result).map(x=>csvField(x)).join(',')];
 for(const row of result.rows){
  if(row.groups.length!==result.query.groups.length||row.aggregates.length!==result.query.aggregates.length)throw new Error('INVALID_INPUT');
  const aggregates=row.aggregates.map((a,i)=>{
   const spec=result.query.aggregates[i]!;
   const col='column' in spec?result.manifest.columns.find(c=>c.id===spec.column):undefined;
   const numeric=spec.op==='countRows'||spec.op==='countNonNull'||col?.type==='integer'||col?.type==='decimal';
   return csvField(a.value??'',!(numeric&&/^-?\d+(?:\.\d+)?$/.test(a.value??'')));
  });
  lines.push([...row.groups.map(x=>csvField(x??'')),...aggregates].join(','));
 }
 const csv=lines.join('\r\n')+'\r\n';
 if(new TextEncoder().encode(csv).length>180000)throw new Error('QUOTA');
 return csv;
}

export interface DerivedAnalyticsCsvReceipt{
 readonly receiptId:string;
 readonly profileId:string;
 readonly source:Source;
 readonly datasetHash:string;
 readonly policyEpoch:number;
 readonly policyVersion:number;
 readonly resultDigest:string;
 readonly result:AnalyticsResult;
}

const sha256Hex=/^[a-f0-9]{64}$/;

/** Purely serializes exact formula-neutral CSV only from a host-verified analytics receipt. */
export function prepareDerivedAnalyticsCsv(receipt:DerivedAnalyticsCsvReceipt):string{
 if(!receipt||typeof receipt!=='object')throw new Error('POLICY_DENIED');
 if(!identity.safeParse(receipt.receiptId).success||!identity.safeParse(receipt.profileId).success||
  !sourceSchema.safeParse(receipt.source).success||!sha256Hex.test(receipt.datasetHash)||
  !Number.isSafeInteger(receipt.policyEpoch)||receipt.policyEpoch<0||
  !revision.safeParse(receipt.policyVersion).success||!sha256Hex.test(receipt.resultDigest)){
  throw new Error('POLICY_DENIED');
 }
 const result=resultSchema.parse(receipt.result);
 if(receipt.source.id!==result.manifest.source.id||receipt.source.profileId!==result.manifest.source.profileId||
  receipt.source.revision!==result.manifest.source.revision||
  receipt.source.policyVersion!==result.manifest.source.policyVersion||
  receipt.datasetHash!==result.manifest.hash||receipt.profileId!==result.manifest.source.profileId||
  receipt.policyVersion!==result.manifest.source.policyVersion){
  throw new Error('POLICY_DENIED');
 }
 return prepareAnalyticsCsv(result,true);
}

/** Builds an exact derived-analytics export effect payload from a verified host receipt. */
export function createDerivedAnalyticsExportEffect(receipt:DerivedAnalyticsCsvReceipt){
 return Object.freeze({
  purpose:'user-transfer' as const,
  operation:'file-export' as const,
  encoding:'derived-analytics-csv' as const,
  receiptId:receipt.receiptId,
  resultDigest:receipt.resultDigest,
  content:prepareDerivedAnalyticsCsv(receipt),
 });
}
