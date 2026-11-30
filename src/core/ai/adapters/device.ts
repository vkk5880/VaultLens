import {initializeApp,deleteApp} from 'firebase/app';
import {GenerativeModel,getGenerativeModel,InferenceMode,Schema} from 'firebase/ai';
import type {AI,OnDeviceParams} from 'firebase/ai';
import type {PublicFirebaseConfig} from '../../../firebase/config';
import type {OperationContext} from '../../contracts/runtime';
import {remainingMs,CHAT_RESPONSE_BYTES} from '../../contracts/runtime';
import {abortable} from '../../policy/stream';
import {calculate} from '../../tools/query-builder';
import {createFirebaseAI,generate,checkSignal,normalizeResponse,responseSource} from './hybrid';
import type {Model,ModelResult} from './hybrid';

export function openDeviceAI(config?:PublicFirebaseConfig):{ai:AI|null;dispose:()=>Promise<void>}{
 if(!config||!config.apiKey||!config.projectId||!config.appId){
  return {ai:null,dispose:async()=>{}};
 }
 const app=initializeApp(config,'vaultlens-device-'+crypto.randomUUID());
 return {ai:createFirebaseAI(app),dispose:()=>deleteApp(app)};
}

export type DevicePrompt=string|{text:string;image:{mimeType:'image/png'|'image/jpeg';data:string}};
export type DeviceState='unavailable'|'downloadable'|'downloading'|'ready'|'error';
export interface DeviceAuthority{
 current(ctx:OperationContext):Promise<boolean>;
 verified():boolean;
 prepareAllowed():boolean;
}

interface PromptLanguageModelSession{
 prompt(input:unknown,options?:{responseConstraint?:object}):Promise<string>;
 promptStreaming?(input:unknown,options?:{responseConstraint?:object}):ReadableStream<string>;
 destroy?():void;
}
interface PromptLanguageModelProvider{
 availability?(options?:unknown):Promise<string>;
 capabilities?():Promise<{available?:string}>;
 create(options?:unknown):Promise<PromptLanguageModelSession>;
}
type ConstraintKind='plan'|'assessment'|'rewrite'|'enum';
type EngineMode='mock-sdk'|'firebase-chrome'|'self-ai-prompt'|'local-extractive';

const STOP_WORDS=new Set([
 'the','and','for','with','what','when','where','who','whom','which','how','why','from','into','about',
 'this','that','these','those','have','has','had','are','was','were','will','would','can','could',
 'should','does','did','do','please','show','tell','give','find','list','get','summarize','explain',
 'my','our','your','their','his','her','its','all','any','some','in','on','at','to','of','is','it',
 'be','as','by','or','an','a','me','us','you','they','we','i',
]);

function readGlobalLanguageModel():PromptLanguageModelProvider|undefined{
 const g=globalThis as {LanguageModel?:unknown};
 const lm=g.LanguageModel;
 return lm&&typeof lm==='object'&&typeof (lm as PromptLanguageModelProvider).create==='function'
  ?(lm as PromptLanguageModelProvider):undefined;
}

function readSelfAiLanguageModel():PromptLanguageModelProvider|undefined{
 const g=globalThis as {ai?:{languageModel?:unknown}};
 const lm=g.ai?.languageModel;
 return lm&&typeof lm==='object'&&typeof (lm as PromptLanguageModelProvider).create==='function'
  ?(lm as PromptLanguageModelProvider):undefined;
}

async function checkProviderAvailability(provider:PromptLanguageModelProvider,createOptions?:unknown):Promise<'available'|'downloadable'|'downloading'|'unavailable'>{
 try{
  if(typeof provider.availability==='function'){
   const status=await provider.availability(createOptions);
   if(status==='available'||status==='downloadable'||status==='downloading')return status;
   return 'unavailable';
  }
  if(typeof provider.capabilities==='function'){
   const caps=await provider.capabilities();
   if(caps?.available==='readily')return 'available';
   if(caps?.available==='after-download')return 'downloadable';
   return 'unavailable';
  }
 }catch{/* unavailable */}
 return 'unavailable';
}

function detectConstraintKind(onDeviceParams?:OnDeviceParams):ConstraintKind|undefined{
 const constraint=onDeviceParams?.promptOptions?.responseConstraint as {properties?:Record<string,unknown>;enum?:unknown}|undefined;
 if(!constraint)return undefined;
 if(constraint===deviceConstraints.plan||Boolean(constraint.properties&&'action' in constraint.properties))return 'plan';
 if(constraint===deviceConstraints.assessment||Boolean(constraint.properties&&'searchTerms' in constraint.properties))return 'assessment';
 if(constraint===deviceConstraints.rewrite||Boolean(constraint.properties&&'independent' in constraint.properties))return 'rewrite';
 if(constraint===deviceConstraints.enum||Array.isArray(constraint.enum))return 'enum';
 return undefined;
}

function extractKeywords(text:string):string[]{
 const tokens=text.toLocaleLowerCase('und').match(/[a-z0-9][a-z0-9._-]{1,63}/g)??[];
 const seen=new Set<string>();
 const result:string[]=[];
 for(const token of tokens){
  if(STOP_WORDS.has(token)||seen.has(token))continue;
  seen.add(token);
  result.push(token);
  if(result.length>=8)break;
 }
 return result;
}

function tryEvaluateMath(question:string):{left:number;right:number;operator:'add'|'subtract'|'multiply'|'divide';decimal:string;rounded:boolean}|null{
 const pctMatch=/(-?\d+(?:\.\d+)?)\s*%\s*of\s*(-?\d+(?:\.\d+)?)/i.exec(question);
 if(pctMatch){
  const pct=Number(pctMatch[1]),base=Number(pctMatch[2]);
  if(Number.isFinite(pct)&&Number.isFinite(base)){
   try{
    const mult=calculate({left:pct/100,right:base,operator:'multiply'});
    return {left:pct/100,right:base,operator:'multiply',...mult};
   }catch{/* ignore */}
  }
 }
 const binMatch=/(-?\d+(?:\.\d+)?)\s*([+\-*/x×÷])\s*(-?\d+(?:\.\d+)?)/.exec(question);
 if(!binMatch)return null;
 const left=Number(binMatch[1]),opRaw=binMatch[2]!,right=Number(binMatch[3]);
 if(!Number.isFinite(left)||!Number.isFinite(right))return null;
 const operator=opRaw==='+'?'add':opRaw==='-'?'subtract':opRaw==='/'||opRaw==='÷'?'divide':'multiply';
 try{
  const result=calculate({left,right,operator});
  return {left,right,operator,...result};
 }catch{return null;}
}

function splitSentences(text:string):string[]{
 return text
  .split(/(?<=[.!?])\s+|\r?\n+/)
  .map(s=>s.trim())
  .filter(Boolean);
}

function rankLines(text:string,keywords:readonly string[],limit=4):string[]{
 const lines=splitSentences(text);
 if(!lines.length)return [];
 if(!keywords.length)return lines.slice(0,limit);
 const scored=lines.map((line,idx)=>{
  const lower=line.toLocaleLowerCase('und');
  let score=0;
  for(const kw of keywords){
   if(lower.includes(kw))score+=1;
  }
  return {line,idx,score};
 });
 scored.sort((a,b)=>b.score-a.score||a.idx-b.idx);
 const matched=scored.filter(item=>item.score>0);
 return (matched.length?matched:scored).slice(0,limit).map(item=>item.line);
}

function safeJsonParse(text:string):Record<string,unknown>|null{
 try{
  const parsed:unknown=JSON.parse(text);
  return parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed as Record<string,unknown>:null;
 }catch{return null;}
}

function sanitizePublicCandidate(raw:string,omissions:readonly string[]):string{
 let text=raw.normalize('NFKC')
  .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/gi,'[redacted]')
  .replace(/(?:bearer\s+|(?:api[_ -]?key|password|token)\s*[:=]\s*)\S+/gi,'[redacted]')
  .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi,'[contact]')
  .replace(/(?:\+?\d[ .()-]{0,2}){8,}/g,'[number]')
  .replace(/https?:\/\/[^\s<>"']+/gi,'[link]')
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cf}]/gu,'');
 for(const item of omissions){
  const trimmed=item.normalize('NFKC').trim();
  if(!trimmed)continue;
  const escaped=trimmed.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  text=text.replace(new RegExp(escaped,'gi'),'[topic]');
 }
 text=text.replace(/\s+/g,' ').trim();
 if(!text)return 'What are general best practices for this topic?';
 return text.slice(0,2048);
}

function extractImageDimensions(bytes:string,mimeType:'image/png'|'image/jpeg'):{width:number;height:number}|null{
 if(mimeType==='image/png'&&bytes.length>=24){
  const width=(bytes.charCodeAt(16)<<24)|(bytes.charCodeAt(17)<<16)|(bytes.charCodeAt(18)<<8)|bytes.charCodeAt(19);
  const height=(bytes.charCodeAt(20)<<24)|(bytes.charCodeAt(21)<<16)|(bytes.charCodeAt(22)<<8)|bytes.charCodeAt(23);
  if(width>0&&height>0)return {width,height};
 }
 if(mimeType==='image/jpeg'){
  let i=2;
  while(i+9<bytes.length){
   if(bytes.charCodeAt(i)!==0xff){i++;continue;}
   const marker=bytes.charCodeAt(i+1);
   if(marker===0xd8||marker===0xd9||marker===0x00||(marker>=0xd0&&marker<=0xd7)){i+=2;continue;}
   const len=(bytes.charCodeAt(i+2)<<8)|bytes.charCodeAt(i+3);
   if(len<2||i+2+len>bytes.length)break;
   if(marker===0xc0||marker===0xc1||marker===0xc2){
    const height=(bytes.charCodeAt(i+5)<<8)|bytes.charCodeAt(i+6);
    const width=(bytes.charCodeAt(i+7)<<8)|bytes.charCodeAt(i+8);
    if(width>0&&height>0)return {width,height};
   }
   i+=2+len;
  }
 }
 return null;
}

interface RetrievedRow{handle:string;revision?:number;title:string;snippet:string}
interface AggregateRow{handle:string;filteredRows:string;rows:Array<{groups:(string|null)[];value:string|null;denominator:string}>}

function collectEvidence(evidence:readonly unknown[]){
 const rows:RetrievedRow[]=[];
 const seenHandles=new Set<string>();
 let calcResult:{decimal:string;rounded:boolean}|null=null;
 let aggregateResult:AggregateRow|null=null;
 let usedSearch=false;
 let usedQuery=false;
 for(const item of evidence){
  if(!item||typeof item!=='object')continue;
  const entry=item as {status?:string;value?:Record<string,unknown>};
  if(entry.status!=='ok'||!entry.value)continue;
  const val=entry.value;
  if(typeof val.decimal==='string'&&typeof val.rounded==='boolean'){
   calcResult={decimal:val.decimal,rounded:val.rounded};
   continue;
  }
  if(Array.isArray(val.rows)&&typeof val.filteredRows==='string'&&typeof val.handle==='string'){
   aggregateResult=val as unknown as AggregateRow;
   continue;
  }
  if(Array.isArray(val.rows)){
   if('complete' in val&&val.rows.length===0){usedSearch=true;}
   for(const row of val.rows){
    if(row&&typeof row==='object'&&typeof (row as RetrievedRow).handle==='string'&&typeof (row as RetrievedRow).title==='string'){
     const r=row as RetrievedRow;
     if(typeof r.snippet==='string'&&!seenHandles.has(r.handle)){
      seenHandles.add(r.handle);
      rows.push(r);
     }
    }
   }
   if(rows.length>0)usedSearch=true;
   continue;
  }
  if(typeof val.handle==='string'&&val.fields&&typeof val.fields==='object'){
   usedQuery=true;
  }
 }
 return {rows,calcResult,aggregateResult,usedSearch,usedQuery,evidenceCount:evidence.length};
}

function buildExtractivePlan(question:string,evidence:readonly unknown[]):string{
 const keywords=extractKeywords(question);
 const collected=collectEvidence(evidence);

 if(collected.evidenceCount===0){
  const math=tryEvaluateMath(question);
  if(math){
   return JSON.stringify({
    action:'tool',
    tool:'calculate',
    argsJson:JSON.stringify({left:math.left,right:math.right,operator:math.operator}),
   });
  }
  const searchQuery=(keywords.join(' ')||question.trim()).slice(0,256);
  return JSON.stringify({
   action:'tool',
   tool:'search_memory',
   argsJson:JSON.stringify({query:searchQuery,limit:10}),
  });
 }

 if(collected.calcResult){
  return JSON.stringify({
   action:'finish',
   answer:`Computed locally: ${collected.calcResult.decimal}${collected.calcResult.rounded?' (rounded)':''}`,
   citations:[],
  });
 }

 if(collected.aggregateResult){
  const summaryLines=collected.aggregateResult.rows.slice(0,10).map(r=>
   `${r.groups.filter(Boolean).join(' / ')||'Total'}: ${r.value??'null'} (n=${r.denominator})`);
  return JSON.stringify({
   action:'finish',
   answer:summaryLines.length
    ?`Dataset aggregate (${collected.aggregateResult.filteredRows} filtered rows):\n${summaryLines.map(l=>`- ${l}`).join('\n')}`
    :`Dataset returned ${collected.aggregateResult.filteredRows} filtered rows with no grouped entries.`,
   citations:[collected.aggregateResult.handle],
  });
 }

 if(collected.rows.length>0){
  const scoredRows=collected.rows.map(row=>{
   const combined=(row.title+' '+row.snippet).toLocaleLowerCase('und');
   let hits=0;
   for(const kw of keywords)if(combined.includes(kw))hits++;
   return {row,hits};
  }).sort((a,b)=>b.hits-a.hits);

  const topRows=(scoredRows.some(r=>r.hits>0)?scoredRows.filter(r=>r.hits>0):scoredRows).slice(0,5);
  const parts:string[]=[];
  const citations:string[]=[];
  for(const {row} of topRows){
   const lines=rankLines(row.snippet,keywords,3);
   const excerpt=lines.length?lines.join(' '):row.snippet.slice(0,320);
   parts.push(`**${row.title}**: ${excerpt}`);
   citations.push(row.handle);
  }
  return JSON.stringify({
   action:'finish',
   answer:parts.join('\n\n').slice(0,4000),
   citations:citations.slice(0,20),
  });
 }

 if(collected.evidenceCount===1&&!collected.usedQuery){
  const lower=question.toLocaleLowerCase('und');
  const kind=/\b(receipt|invoice|expense)\b/.test(lower)?'receipt'
   :/\b(document|pdf|csv|xlsx|sheet|file)\b/.test(lower)?'document'
   :/\b(dataset|table|data)\b/.test(lower)?'dataset'
   :/\b(task|todo)\b/.test(lower)?'task'
   :'note';
  return JSON.stringify({
   action:'tool',
   tool:'query_records',
   argsJson:JSON.stringify({kind,filters:[],sort:{field:'date',direction:'desc'},limit:20}),
  });
 }

 return JSON.stringify({
  action:'finish',
  answer:`No matching local notes or documents were found in this workspace for "${question.trim().slice(0,120)}". Save a note or document locally first, or refine your keywords.`,
  citations:[],
 });
}

function buildAssessment(question:string):string{
 const lower=question.toLocaleLowerCase('und');
 const keywords=extractKeywords(question);
 const math=tryEvaluateMath(question);
 const intent=math?'calculate'
  :/\b(latest|today|current|weather|news|price|live)\b/.test(lower)?'current-info'
  :/\b(extract|table|csv|xlsx|pdf|column)\b/.test(lower)?'extract'
  :/\b(note|notes|record|records|document|file|search|find|summarize|summary|what|which|who|when|how)\b/.test(lower)?'retrieve'
  :'chat';
 const filters:Array<{field:'kind'|'tag'|'date';value:string}>=[];
 if(/\bnotes?\b/.test(lower))filters.push({field:'kind',value:'note'});
 else if(/\breceipts?\b/.test(lower))filters.push({field:'kind',value:'receipt'});
 else if(/\bdatasets?\b/.test(lower))filters.push({field:'kind',value:'dataset'});
 const sensitivity=/(@|\b(password|token|secret|api[_ ]?key|my|our)\b|\+?\d[\d .()-]{7,})/.test(lower)?'private':'unknown';
 return JSON.stringify({
  intent,
  searchTerms:(keywords.length?keywords:[question.trim().slice(0,64)||'notes']).slice(0,8),
  filters:filters.slice(0,8),
  needsCurrentInfo:intent==='current-info',
  needsTool:intent==='retrieve'||intent==='calculate'||intent==='extract',
  sensitivity,
  advisoryConfidence:75,
  rationale:'Local extractive request classification',
 });
}

function buildAnalyticsPlanJson(question:string,columnsRaw:unknown[]):string{
 const columns=columnsRaw.filter((c):c is {id:string;label:string;type:string}=>
  Boolean(c&&typeof c==='object'&&typeof (c as {id?:unknown}).id==='string'&&typeof (c as {label?:unknown}).label==='string'&&typeof (c as {type?:unknown}).type==='string'));
 const lower=question.toLocaleLowerCase('und');
 const numericCol=columns.find(c=>(c.type==='decimal'||c.type==='integer')&&lower.includes(c.label.toLocaleLowerCase('und')))
  ??columns.find(c=>c.type==='decimal'||c.type==='integer');
 const groupCol=columns.find(c=>(c.type==='string'||c.type==='date')&&new RegExp(`\\b(?:by|per)\\s+${c.label.toLocaleLowerCase('und').replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}\\b`).test(lower))
  ??columns.find(c=>c.type==='string'&&lower.includes(c.label.toLocaleLowerCase('und')));
 const op=/\b(avg|average|mean)\b/.test(lower)?'avg'
  :/\b(min|minimum|lowest)\b/.test(lower)?'min'
  :/\b(max|maximum|highest)\b/.test(lower)?'max'
  :/\b(sum|total)\b/.test(lower)?'sum'
  :'countRows';
 const aggregates=op==='countRows'||!numericCol
  ?[{op:'countRows'}]
  :[{op,column:numericCol.id}];
 const groups=groupCol&&groupCol.id!==numericCol?.id?[groupCol.id]:[];
 return JSON.stringify({filters:[],groups,aggregates,order:[],limit:50});
}

function buildLocalChatAnswer(question:string,history:readonly {role?:string;text?:string}[]):string{
 const math=tryEvaluateMath(question);
 if(math){
  return `Computed locally: **${math.decimal}**${math.rounded?' (rounded)':''}.`;
 }
 const keywords=extractKeywords(question);
 const normalized=question.trim().toLocaleLowerCase('und');
 const priorTexts=history.map(h=>typeof h.text==='string'?h.text.trim():'').filter(Boolean);
 if(priorTexts.length>0){
  const relevant:string[]=[];
  for(const text of priorTexts.slice(-8)){
   const lines=rankLines(text,keywords,2);
   for(const line of lines){
    if(!relevant.includes(line))relevant.push(line);
   }
  }
  if(relevant.length>0){
   return `From this conversation's local context:\n\n${relevant.slice(0,4).map(l=>`- ${l}`).join('\n')}`;
  }
 }
 if(/^(hi|hello|hey|help|what can you do\??|who are you\??)$/i.test(normalized)){
  return 'I am running locally in Device-Only mode in your browser with zero network calls. Enable **Use local knowledge tools** below to search your saved local notes, documents, and datasets, or ask a question about this conversation.';
 }
 const topic=keywords.length?keywords.join(', '):question.trim().slice(0,120);
 return `No matching context for "${topic}" was found in this conversation yet. Enable **Use local knowledge tools** to search your saved notes, documents, and datasets locally, or paste the relevant text here.`;
}

function runLocalExtractive(prompt:Parameters<Model['generateContent']>[0],constraintKind?:ConstraintKind):string{
 if(Array.isArray(prompt)){
  let textPrompt='Describe image';
  let img:{mimeType:'image/png'|'image/jpeg';data:string}|undefined;
  for(const part of prompt){
   if(typeof part==='string'){textPrompt=part;}
   else if(part&&typeof part==='object'&&'text' in part&&typeof part.text==='string'){textPrompt=part.text;}
   else if(part&&typeof part==='object'&&'inlineData' in part&&part.inlineData){
    img=part.inlineData as {mimeType:'image/png'|'image/jpeg';data:string};
   }
  }
  if(img){
   const decoded=atob(img.data);
   const dims=extractImageDimensions(decoded,img.mimeType);
   const dimText=dims?`${dims.width}x${dims.height} px, `:'';
   return `Validated local ${img.mimeType} image (${dimText}${decoded.length} bytes) for prompt "${textPrompt.trim().slice(0,120)}". Visual captioning requires an on-device multimodal model or reviewed cloud media analysis.`;
  }
 }
 const rawText=typeof prompt==='string'?prompt:'';
 const parsed=safeJsonParse(rawText);
 if(constraintKind==='assessment'){
  const question=typeof parsed?.question==='string'?parsed.question:rawText;
  return buildAssessment(question);
 }
 if(constraintKind==='plan'){
  const question=typeof parsed?.question==='string'?parsed.question:rawText;
  const evidence=Array.isArray(parsed?.evidence)?parsed.evidence:[];
  return buildExtractivePlan(question,evidence);
 }
 if(constraintKind==='rewrite'){
  const data=typeof parsed?.data==='string'?parsed.data:rawText;
  const omit=Array.isArray(parsed?.omit)?parsed.omit.filter((v):v is string=>typeof v==='string'):[];
  return JSON.stringify({question:sanitizePublicCandidate(data,omit),independent:true,uncertain:false});
 }
 if(constraintKind==='enum'){
  const question=typeof parsed?.question==='string'?parsed.question:rawText;
  const lower=question.toLocaleLowerCase('und');
  if(tryEvaluateMath(question)||/\b(sum|total|avg|average|calculate)\b/.test(lower))return 'calculate';
  if(/\b(latest|today|current|weather|news|price)\b/.test(lower))return 'current-info';
  if(/\b(extract|table|csv|pdf|column)\b/.test(lower))return 'extract';
  if(/\b(note|notes|record|document|file|search|find|summarize)\b/.test(lower))return 'retrieve';
  return question.trim().length<3?'clarify':'chat';
 }
 if(parsed&&Array.isArray(parsed.columns)&&typeof parsed.question==='string'){
  return buildAnalyticsPlanJson(parsed.question,parsed.columns);
 }
 if(parsed&&typeof parsed.publicResponse==='string'){
  const orig=typeof parsed.original==='string'?parsed.original:'';
  const lines=rankLines(parsed.publicResponse,extractKeywords(orig),4);
  return (lines.length?lines.join(' '):parsed.publicResponse.trim()).slice(0,CHAT_RESPONSE_BYTES);
 }
 if(parsed&&typeof parsed.question==='string'){
  const history=Array.isArray(parsed.history)?parsed.history as {role?:string;text?:string}[]:[];
  return buildLocalChatAnswer(parsed.question,history);
 }
 return buildLocalChatAnswer(rawText,[]);
}

function splitStreamChunks(text:string):string[]{
 const parts=text.match(/\S+\s*/g);
 if(!parts||parts.length<=1)return text?[text]:[];
 const chunks:string[]=[];
 let buf='';
 for(const token of parts){
  buf+=token;
  if(buf.length>=24){chunks.push(buf);buf='';}
 }
 if(buf)chunks.push(buf);
 return chunks;
}

export class DeviceAdapter{
 #model:Model|null;
 #state:DeviceState='unavailable';
 #generation=0;
 #engine:EngineMode='local-extractive';
 #constraintKind:ConstraintKind|undefined;
 #onDeviceParams:OnDeviceParams|undefined;
 #selfAiProvider:PromptLanguageModelProvider|undefined;
 #selfAiSession:PromptLanguageModelSession|undefined;

 constructor(ai:AI|null,private readonly authority:DeviceAuthority,onDeviceParams?:OnDeviceParams){
  this.#onDeviceParams=onDeviceParams;
  this.#constraintKind=detectConstraintKind(onDeviceParams);
  this.#model=ai?getGenerativeModel(ai,{mode:InferenceMode.ONLY_ON_DEVICE,...(onDeviceParams?{onDeviceParams}:{})}):null;
  if(this.#model&&!(this.#model instanceof GenerativeModel)){
   this.#engine='mock-sdk';
  }
 }
 get state(){return this.#state;}
 get nativeReady(){return this.#state==='ready'&&this.#engine!=='local-extractive';}
 async prepare(signal:AbortSignal,progress:(value:number)=>void){
  if(signal.aborted||!navigator.userActivation?.isActive||!this.authority.prepareAllowed())throw new Error('POLICY_DENIED');
  if(this.#state==='downloading')throw new Error('CONFLICT');
  const generation=++this.#generation;this.#state='downloading';
  try{
   if(this.#engine==='mock-sdk'&&this.#model){
    await abortable(this.#model.initializeDeviceModel(value=>{
     if(generation===this.#generation&&!signal.aborted&&Number.isFinite(value))progress(value);
    }),signal);
   }else{
    const globalLm=readGlobalLanguageModel();
    const globalAvailability=globalLm&&this.#model?await abortable(checkProviderAvailability(globalLm,this.#onDeviceParams?.createOptions),signal):'unavailable';
    let chromeReady=false;
    if(globalAvailability!=='unavailable'&&this.#model){
     try{
      let reportedDone=false;
      await abortable(this.#model.initializeDeviceModel(value=>{
       if(generation===this.#generation&&!signal.aborted&&Number.isFinite(value)){
        if(value>=1)reportedDone=true;
        progress(value);
       }
      }),signal);
      if(!reportedDone&&generation===this.#generation&&!signal.aborted)progress(1);
      this.#engine='firebase-chrome';
      chromeReady=true;
     }catch(error){
      if(signal.aborted)throw error;
      chromeReady=false;
     }
    }
    if(!chromeReady){
     const selfLm=readSelfAiLanguageModel();
     const selfAvailability=selfLm?await abortable(checkProviderAvailability(selfLm,this.#onDeviceParams?.createOptions),signal):'unavailable';
     if(selfLm&&selfAvailability!=='unavailable'){
      const opts={...(this.#onDeviceParams?.createOptions??{})};
      this.#selfAiProvider=selfLm;
      this.#selfAiSession=await abortable(selfLm.create(opts),signal);
      this.#engine='self-ai-prompt';
      if(generation===this.#generation&&!signal.aborted)progress(1);
     }else{
      this.#engine='local-extractive';
      if(generation===this.#generation&&!signal.aborted)progress(1);
     }
    }
   }
   checkSignal(signal);
   if(generation!==this.#generation||!this.authority.prepareAllowed())throw new Error('POLICY_DENIED');
   this.#state='ready';
  }catch{if(generation===this.#generation)this.#state='error';throw new Error(signal.aborted?'CANCELLED':'MODEL_UNAVAILABLE');}
 }
 async run(ctx:OperationContext,prompt:DevicePrompt,signal:AbortSignal=ctx.signal,stepTimeout=60000):Promise<ModelResult>{
  const generation=this.#generation;
  const combined=AbortSignal.any([ctx.signal,signal]);
  if(!this.authority.verified()||this.#state!=='ready'||!await this.authority.current(ctx))throw new Error('MODEL_UNAVAILABLE');
  checkSignal(combined);
  if(generation!==this.#generation||this.#state!=='ready'||!this.authority.verified())throw new Error('STALE_OPERATION');
  const text=typeof prompt==='string'?prompt:prompt.text;
  if(typeof text!=='string'||!text.trim()||new TextEncoder().encode(text).length>32768)throw new Error('INVALID_INPUT');
  let input:Parameters<Model['generateContent']>[0]=text;
  if(typeof prompt!=='string'){
   const {mimeType,data}=prompt.image;
   if(!['image/jpeg','image/png'].includes(mimeType)||data.length>180000||! /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data))throw new Error('INVALID_INPUT');
   const bytes=atob(data);
   if(btoa(bytes)!==data||(mimeType==='image/png'?!bytes.startsWith('\x89PNG\r\n\x1a\n'):!bytes.startsWith('\xff\xd8\xff')))throw new Error('INVALID_INPUT');
   input=[{type:'text' as const,text},{type:'inlineData' as const,inlineData:{mimeType,data}}];
  }
  const timeout=Math.min(60000,stepTimeout,remainingMs(ctx));if(!Number.isFinite(timeout)||timeout<1)throw new Error('TIMEOUT');
  const started=performance.now();
  let result:ModelResult;
  if((this.#engine==='mock-sdk'||this.#engine==='firebase-chrome')&&this.#model){
   try{
    result=await abortable(generate(this.#model,'ONLY_ON_DEVICE',input,combined,timeout),combined);
   }catch(error){
    if(this.#engine==='firebase-chrome'&&!combined.aborted&&!(error instanceof Error&&['CANCELLED','TIMEOUT','POLICY_DENIED','QUOTA'].includes(error.message))){
     const answer=runLocalExtractive(input,this.#constraintKind);
     result=Object.freeze({text:answer,observed:'ON_DEVICE',finish:'STOP',blocked:false,elapsedMs:Math.max(0,Math.round(performance.now()-started))});
    }else throw error;
   }
  }else if(this.#engine==='self-ai-prompt'&&this.#selfAiSession&&typeof prompt==='string'){
   try{
    const session=this.#selfAiSession;
    const raw=await abortable(session.prompt([{role:'user',content:[{type:'text',value:text}]}],this.#onDeviceParams?.promptOptions),combined);
    if(new TextEncoder().encode(raw).length>CHAT_RESPONSE_BYTES)throw new Error('QUOTA');
    result=Object.freeze({text:raw,observed:'ON_DEVICE',finish:'STOP',blocked:false,elapsedMs:Math.max(0,Math.round(performance.now()-started))});
   }catch(error){
    if(combined.aborted)throw new Error('CANCELLED');
    if(error instanceof Error&&['CANCELLED','TIMEOUT','QUOTA'].includes(error.message))throw error;
    const answer=runLocalExtractive(input,this.#constraintKind);
    result=Object.freeze({text:answer,observed:'ON_DEVICE',finish:'STOP',blocked:false,elapsedMs:Math.max(0,Math.round(performance.now()-started))});
   }
  }else{
   const answer=runLocalExtractive(input,this.#constraintKind);
   result=Object.freeze({text:answer,observed:'ON_DEVICE',finish:'STOP',blocked:false,elapsedMs:Math.max(0,Math.round(performance.now()-started))});
  }
  if(!await this.authority.current(ctx)||generation!==this.#generation||!this.authority.verified()||combined.aborted)throw new Error('STALE_OPERATION');
  return result;
 }
 async stream(ctx:OperationContext,text:string,signal:AbortSignal,stepTimeout:number,chunk:(text:string)=>void|Promise<void>){
  const generation=this.#generation;
  if(!this.authority.verified()||this.#state!=='ready'||!await this.authority.current(ctx)||
   typeof text!=='string'||!text.trim()||new TextEncoder().encode(text).length>32768)throw new Error('MODEL_UNAVAILABLE');
  const timeout=Math.min(60000,stepTimeout,remainingMs(ctx));
  if(!Number.isFinite(timeout)||timeout<1)throw new Error('TIMEOUT');
  const timer=AbortSignal.timeout(Math.floor(timeout));
  const combined=AbortSignal.any([ctx.signal,signal,timer]);
  const check=async()=>{
   checkSignal(combined);
   if(!await this.authority.current(ctx)||generation!==this.#generation||this.#state!=='ready'||!this.authority.verified())throw new Error('STALE_OPERATION');
   checkSignal(combined);
  };
  const started=performance.now();await check();
  if((this.#engine==='mock-sdk'||this.#engine==='firebase-chrome')&&this.#model){
   let iterator:ReturnType<Awaited<ReturnType<Model['generateContentStream']>>['stream'][typeof Symbol.asyncIterator]>|undefined;
   let bytes=0,visible=true;
   try{
    const stream=await abortable(this.#model.generateContentStream(text,{signal:combined,timeout}),combined);
    iterator=stream.stream[Symbol.asyncIterator]();
    void stream.response.catch(()=>{});
    for(;;){
     const next=await abortable(iterator.next(),combined);if(next.done)break;await check();
     const source=responseSource(next.value,'ONLY_ON_DEVICE');
     const value=next.value.text();bytes+=new TextEncoder().encode(value).length;
     if(bytes>CHAT_RESPONSE_BYTES)throw new Error('QUOTA');
     // Once a chunk is unverifiable, suppress the rest of the preview to avoid a misleading gap.
     if(source==='UNKNOWN')visible=false;
     if(value&&visible)await abortable(Promise.resolve(chunk(value)),combined);
    }
    const response=await abortable(stream.response,combined);await check();
    return normalizeResponse(response,'ONLY_ON_DEVICE',started);
   }catch(error){
    if(ctx.signal.aborted||signal.aborted)throw new Error('CANCELLED');
    if(timer.aborted)throw new Error('TIMEOUT');
    if(this.#engine!=='firebase-chrome'||(error instanceof Error&&['POLICY_DENIED','QUOTA','STALE_OPERATION'].includes(error.message)))throw error;
   }finally{try{void Promise.resolve(iterator?.return?.(undefined)).catch(()=>{});}catch{/* settled */}}
  }else if(this.#engine==='self-ai-prompt'&&this.#selfAiSession?.promptStreaming){
   const reader=this.#selfAiSession.promptStreaming([{role:'user',content:[{type:'text',value:text}]}],this.#onDeviceParams?.promptOptions).getReader();
   let bytes=0,full='';
   try{
    for(;;){
     const step=await abortable(reader.read(),combined);
     if(step.done)break;
     await check();
     const piece=typeof step.value==='string'?step.value:'';
     bytes+=new TextEncoder().encode(piece).length;
     if(bytes>CHAT_RESPONSE_BYTES)throw new Error('QUOTA');
     full+=piece;
     if(piece)await abortable(Promise.resolve(chunk(piece)),combined);
    }
    await check();
    if(full.trim()){
     return Object.freeze({text:full,observed:'ON_DEVICE',finish:'STOP',blocked:false,elapsedMs:Math.max(0,Math.round(performance.now()-started))});
    }
   }catch(error){
    if(ctx.signal.aborted||signal.aborted)throw new Error('CANCELLED');
    if(timer.aborted)throw new Error('TIMEOUT');
    if(error instanceof Error&&['POLICY_DENIED','QUOTA','STALE_OPERATION'].includes(error.message))throw error;
   }finally{try{void reader.cancel().catch(()=>{});}catch{/* settled */}}
  }
  const answer=runLocalExtractive(text,this.#constraintKind);
  if(new TextEncoder().encode(answer).length>CHAT_RESPONSE_BYTES)throw new Error('QUOTA');
  for(const piece of splitStreamChunks(answer)){
   await check();
   await abortable(Promise.resolve(chunk(piece)),combined);
  }
  await check();
  return Object.freeze({text:answer,observed:'ON_DEVICE',finish:'STOP',blocked:false,elapsedMs:Math.max(0,Math.round(performance.now()-started))});
 }
 invalidate(){
  this.#generation++;
  this.#state='unavailable';
  try{this.#selfAiSession?.destroy?.();}catch{/* ignore */}
  this.#selfAiSession=undefined;
  this.#selfAiProvider=undefined;
  void this.#selfAiProvider;
 }
}

/** Provider constraints are deliberately narrower than the authoritative host Zod schema. */
export const deviceConstraints={
 plan:Schema.object({properties:{action:Schema.enumString({enum:['tool','finish','clarify']}),tool:Schema.string(),argsJson:Schema.string(),reason:Schema.string(),answer:Schema.string(),citations:Schema.array({items:Schema.string()}),question:Schema.string()},optionalProperties:['tool','argsJson','reason','answer','citations','question']}),
 assessment:Schema.object({properties:{intent:Schema.string(),searchTerms:Schema.array({items:Schema.string()}),
 filters:Schema.array({items:Schema.object({properties:{field:Schema.string(),value:Schema.string()}})}),
 needsCurrentInfo:Schema.boolean(),needsTool:Schema.boolean(),sensitivity:Schema.string(),advisoryConfidence:Schema.integer(),rationale:Schema.string()}}),
 rewrite:Schema.object({properties:{question:Schema.string(),independent:Schema.boolean(),uncertain:Schema.boolean()}}),
 enum:Schema.enumString({enum:['chat','retrieve','calculate','extract','current-info','clarify']}),
};
