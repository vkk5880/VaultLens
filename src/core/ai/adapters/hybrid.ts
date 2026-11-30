import type {FirebaseApp} from 'firebase/app';
import {AIError,AIErrorCode,getAI,GoogleAIBackend,InferenceSource} from 'firebase/ai';
import type {AI,getGenerativeModel} from 'firebase/ai';
import type {z} from 'zod';
import {CHAT_RESPONSE_BYTES} from '../../contracts/runtime';
import type {observedSource,requestedMode} from '../../contracts/runtime';
import type {TransportEvent} from '../../policy/stream';
import {abortable} from '../../policy/stream';

export const DEFAULT_CLOUD_MODEL='gemini-3-flash-preview';

export type Model=ReturnType<typeof getGenerativeModel>;
export type Mode=z.infer<typeof requestedMode>;
export type Source=z.infer<typeof observedSource>;
type Response=Awaited<ReturnType<Model['generateContent']>>['response'];
export type ModelResult=Readonly<{text:string;observed:Source;finish:string;blocked:boolean;elapsedMs:number}>;

/** Acquire a GoogleAIBackend AI instance with limited-use App Check replay protection when available. */
export function createFirebaseAI(app:FirebaseApp):AI{
 const backend=new GoogleAIBackend();
 try{
  return getAI(app,{backend,useLimitedUseAppCheckTokens:true});
 }catch(error){
  if(error instanceof AIError&&error.code===AIErrorCode.ALREADY_INITIALIZED){
   return getAI(app,{backend});
  }
  throw error;
 }
}

/** Extract an HTTP status code from Firebase AIError or generic transport error objects. */
export function extractHttpStatus(error:unknown):number{
 if(!error||typeof error!=='object')return 0;
 const raw=error as {status?:unknown;httpStatus?:unknown;code?:unknown;customErrorData?:{status?:unknown}};
 if(typeof raw.customErrorData?.status==='number'&&Number.isFinite(raw.customErrorData.status))return raw.customErrorData.status;
 if(typeof raw.status==='number'&&Number.isFinite(raw.status))return raw.status;
 if(typeof raw.httpStatus==='number'&&Number.isFinite(raw.httpStatus))return raw.httpStatus;
 if(raw.code===AIErrorCode.API_NOT_ENABLED||raw.code===AIErrorCode.NO_API_KEY||raw.code===AIErrorCode.NO_APP_ID||raw.code===AIErrorCode.NO_PROJECT_ID)return 403;
 if(raw.code===AIErrorCode.INVALID_CONTENT||raw.code===AIErrorCode.INVALID_SCHEMA)return 400;
 return 0;
}

const KNOWN_POLICY_CODES=new Set(['CANCELLED','TIMEOUT','POLICY_DENIED','QUOTA','INVALID_INPUT']);

/** Map Firebase AI / transport errors to VaultLens canonical error codes and notify failure callbacks. */
export function mapAIError(error:unknown,onFailure?:(status:number)=>void):never{
 if(error instanceof Error&&KNOWN_POLICY_CODES.has(error.message))throw error;
 const status=extractHttpStatus(error);
 onFailure?.(status);
 throw new Error(status===429?'QUOTA':status===401||status===403?'POLICY_DENIED':status===400?'INVALID_INPUT':status===408?'TIMEOUT':'MODEL_UNAVAILABLE');
}

/** Read response text safely without throwing when a candidate has no valid parts or is blocked. */
export function safeResponseText(response:Pick<Response,'text'|'candidates'|'promptFeedback'>):string{
 try{
  const candidate=response.candidates?.[0];
  if(!candidate?.content?.parts?.length&&response.promptFeedback)return '';
  return response.text();
 }catch{
  return '';
 }
}

/** A chunk without source metadata is not a verified response. */
export function responseSource(response:Pick<Response,'inferenceSource'>,mode:Mode):Source{
 const observed:Source=response.inferenceSource===InferenceSource.ON_DEVICE?'ON_DEVICE':
  response.inferenceSource===InferenceSource.IN_CLOUD?'IN_CLOUD':'UNKNOWN';
 if(observed!=='UNKNOWN'&&((mode==='ONLY_ON_DEVICE'&&observed!=='ON_DEVICE')||
  (mode==='ONLY_IN_CLOUD'&&observed!=='IN_CLOUD')))throw new Error('POLICY_DENIED');
 return observed;
}

export function normalizeResponse(response:Response,mode:Mode,started:number):ModelResult{
 const observed=responseSource(response,mode);
 if(observed==='UNKNOWN')throw new Error('MODEL_UNAVAILABLE');
 const rawFinish=String(response.candidates?.[0]?.finishReason??'UNKNOWN');
 const blocked=Boolean(response.promptFeedback?.blockReason)||['SAFETY','RECITATION','BLOCKLIST','PROHIBITED_CONTENT','SPII','IMAGE_SAFETY','IMAGE_PROHIBITED_CONTENT','IMAGE_RECITATION'].includes(rawFinish);
 const text=blocked?'':safeResponseText(response);
 if(new TextEncoder().encode(text).length>CHAT_RESPONSE_BYTES)throw new Error('QUOTA');
 const finish=!blocked&&(rawFinish==='STOP'||(rawFinish==='MAX_TOKENS'&&text.trim().length>0))?'STOP':rawFinish;
 return Object.freeze({text,observed,finish,blocked,elapsedMs:Math.max(0,Math.round(performance.now()-started))});
}

export function checkSignal(signal:AbortSignal):void{if(signal.aborted)throw new Error('CANCELLED');}

export async function generate(model:Model,mode:Mode,prompt:Parameters<Model['generateContent']>[0],signal:AbortSignal,timeout:number){
 checkSignal(signal);
 if(!Number.isFinite(timeout)||timeout<1||timeout>60000)throw new Error('TIMEOUT');
 const timer=AbortSignal.timeout(Math.floor(timeout)),combined=AbortSignal.any([signal,timer]);
 const started=performance.now();
 try{
  const {response}=await abortable(model.generateContent(prompt,{signal:combined,timeout}),combined);
  checkSignal(combined);return normalizeResponse(response,mode,started);
 }catch(error){if(signal.aborted)throw new Error('CANCELLED');if(timer.aborted)throw new Error('TIMEOUT');throw error;}
}

/** Stream bounded chunks and final normalized response from a Firebase GenerativeModel. */
export function streamFromModel(
 model:Model,
 mode:Mode,
 prompt:Parameters<Model['generateContentStream']>[0],
 signal:AbortSignal,
 registrySignal:AbortSignal,
 timeout:number,
 onFailure?:(status:number)=>void,
 validateFinal?:(result:ModelResult)=>void,
):AsyncIterable<TransportEvent>{
 const clamped=Math.floor(Math.min(60000,timeout));
 if(!Number.isFinite(clamped)||clamped<1)throw new Error('TIMEOUT');
 const timer=AbortSignal.timeout(clamped);
 const combined=AbortSignal.any([signal,registrySignal,timer]),started=performance.now();
 const pending=model.generateContentStream(prompt,{signal:combined,timeout:clamped});
 void pending.catch(()=>{});
 return (async function*(){
  let iterator:ReturnType<Awaited<ReturnType<typeof model.generateContentStream>>['stream'][typeof Symbol.asyncIterator]>|undefined;
  try{
   const stream=await abortable(pending,combined);void stream.response.catch(()=>{});
   iterator=stream.stream[Symbol.asyncIterator]();let sequence=0,bytes=0;
   let observed:Source='UNKNOWN',visible=true;
   for(;;){
    const next=await abortable(iterator.next(),combined);if(next.done)break;
    checkSignal(combined);
    const source=responseSource(next.value,mode);
    if(source!=='UNKNOWN'){
     if(observed!=='UNKNOWN'&&observed!==source)throw new Error('POLICY_DENIED');
     observed=source;
    }
    const value=safeResponseText(next.value);
    bytes+=new TextEncoder().encode(value).length;
    if(bytes>CHAT_RESPONSE_BYTES)throw new Error('QUOTA');
    if(source==='UNKNOWN')visible=false;
    if(value&&visible)yield {sequence:sequence++,kind:'chunk',data:value};
   }
   const response=await abortable(stream.response,combined);checkSignal(combined);
   const result=normalizeResponse(response,mode,started);
   if(observed!=='UNKNOWN'&&observed!==result.observed)throw new Error('POLICY_DENIED');
   validateFinal?.(result);
   yield {sequence,kind:'complete',data:result};
  }catch(error){
   if(signal.aborted||registrySignal.aborted)throw new Error('CANCELLED');
   if(timer.aborted)throw new Error('TIMEOUT');
   mapAIError(error,onFailure);
  }finally{try{void Promise.resolve(iterator?.return?.(undefined)).catch(()=>{});}catch{/* settled */}}
 })();
}
