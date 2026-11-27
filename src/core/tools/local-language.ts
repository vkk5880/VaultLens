type Availability='available'|'downloadable'|'downloading'|'unavailable';
type NativeSession={destroy():void};
type NativeFactory<T extends NativeSession>={availability(options?:Record<string,unknown>):Promise<Availability>;create(options:Record<string,unknown>):Promise<T>};
type Summary=NativeSession&{summarize(text:string,options:{signal:AbortSignal}):Promise<string>};
type Translation=NativeSession&{translate(text:string,options:{signal:AbortSignal}):Promise<string>};
type Detection=NativeSession&{detect(text:string,options:{signal:AbortSignal}):Promise<{detectedLanguage:string;confidence:number}[]>};
export type LanguageAction={kind:'summarize'}|{kind:'detect'}|{kind:'translate';sourceLanguage:string;targetLanguage:string};
export type LocalLanguageAuthority={current():boolean;verified(action:LanguageAction):boolean};
const globals=()=>globalThis as typeof globalThis&{Summarizer?:NativeFactory<Summary>;Translator?:NativeFactory<Translation>;LanguageDetector?:NativeFactory<Detection>};
export async function runLocalLanguage(action:LanguageAction,text:string,authority:LocalLanguageAuthority,signal:AbortSignal):Promise<string>{
 const current=()=>!signal.aborted&&authority.current()&&authority.verified(action)&&typeof document!=='undefined'&&document.visibilityState==='visible';
 if(!current()||!text.trim()||text.length>16384)throw new Error('POLICY_DENIED');
 const browser=globals(),options:Record<string,unknown>=action.kind==='translate'?{sourceLanguage:action.sourceLanguage,targetLanguage:action.targetLanguage}:{};
 const factory=action.kind==='translate'?browser.Translator:action.kind==='detect'?browser.LanguageDetector:browser.Summarizer;
 if(!factory||typeof factory.availability!=='function'||typeof factory.create!=='function'||await factory.availability(options)!=='available'||!current())throw new Error('MODEL_UNAVAILABLE');
 const lease=AbortSignal.any([signal,AbortSignal.timeout(30000)]);
 let session:NativeSession|undefined;
 try{
  session=await factory.create({...options,signal:lease});
  if(lease.aborted||!current())throw new Error('CANCELLED');
  const destroy=()=>session?.destroy();lease.addEventListener('abort',destroy,{once:true});
  try{
   let value:string;
   if(action.kind==='translate')value=await (session as Translation).translate(text,{signal:lease});
   else if(action.kind==='summarize')value=await (session as Summary).summarize(text,{signal:lease});
   else{
    const results=await (session as Detection).detect(text,{signal:lease});
    const best=results[0];if(!best||!Number.isFinite(best.confidence)||best.confidence<0||best.confidence>1||!/^[-a-zA-Z0-9]{1,35}$/.test(best.detectedLanguage))throw new Error('INVALID_INPUT');
    value=best.detectedLanguage;
   }
   if(lease.aborted||!current()||typeof value!=='string'||value.length>32768)throw new Error('CANCELLED');
   return value;
  }finally{lease.removeEventListener('abort',destroy);}
 }finally{try{session?.destroy();}catch{/* already disposed */}}
}
