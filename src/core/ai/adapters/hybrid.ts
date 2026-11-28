import {InferenceSource} from 'firebase/ai';
import type {getGenerativeModel} from 'firebase/ai';
import type {z} from 'zod';
import {CHAT_RESPONSE_BYTES} from '../../contracts/runtime';
import type {observedSource,requestedMode} from '../../contracts/runtime';
import {abortable} from '../../policy/stream';

export type Model=ReturnType<typeof getGenerativeModel>;
export type Mode=z.infer<typeof requestedMode>;
export type Source=z.infer<typeof observedSource>;
type Response=Awaited<ReturnType<Model['generateContent']>>['response'];
export type ModelResult=Readonly<{text:string;observed:Source;finish:string;blocked:boolean;elapsedMs:number}>;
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
 const finish=String(response.candidates?.[0]?.finishReason??'UNKNOWN');
 const blocked=Boolean(response.promptFeedback?.blockReason)||['SAFETY','RECITATION','BLOCKLIST','PROHIBITED_CONTENT','SPII'].includes(finish);
 const text=blocked?'':response.text();
 if(new TextEncoder().encode(text).length>CHAT_RESPONSE_BYTES)throw new Error('QUOTA');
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
