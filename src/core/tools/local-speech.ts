/** Browser-local speech with Web Speech API support (SpeechRecognition / webkitSpeechRecognition + speechSynthesis). */
export type SpeechAvailability='available'|'downloadable'|'downloading'|'unavailable';
type LocalRecognition=EventTarget&{processLocally?:boolean;lang:string;continuous:boolean;interimResults:boolean;start():void;stop?():void;abort():void};
type RecognitionConstructor={new():LocalRecognition;available?(options:{langs:string[];processLocally:true}):Promise<SpeechAvailability>};
type RecognitionResult=Event&{resultIndex:number;results:ArrayLike<{isFinal:boolean;0:{transcript:string}}>};
export type LocalSpeechAuthority={current():boolean;recognitionVerified(locale:string):boolean;voiceVerified(voice:SpeechSynthesisVoice):boolean};
const foreground=()=>typeof document!=='undefined'&&document.visibilityState==='visible'&&isSecureContext;
const userActive=()=>typeof navigator==='undefined'||navigator.userActivation===undefined||navigator.userActivation.isActive;
const recognizer=()=>{
 const g=globalThis as typeof globalThis&{SpeechRecognition?:RecognitionConstructor;webkitSpeechRecognition?:RecognitionConstructor};
 return g.SpeechRecognition??g.webkitSpeechRecognition;
};
export function browserSpeechSupport():Readonly<{recognition:boolean;synthesis:boolean}>{
 return Object.freeze({
  recognition:typeof recognizer()==='function',
  synthesis:typeof speechSynthesis!=='undefined'&&typeof SpeechSynthesisUtterance!=='undefined',
 });
}
export async function localSpeechAvailability(locale:string,authority:LocalSpeechAuthority):Promise<SpeechAvailability>{
 const API=recognizer();
 if(!API||!authority.current()||!authority.recognitionVerified(locale))return 'unavailable';
 if(typeof API.available!=='function')return 'available';
 try{
  const value=await API.available({langs:[locale],processLocally:true});
  return authority.current()&&['available','downloadable','downloading','unavailable'].includes(value)?value:'unavailable';
 }catch{return 'unavailable';}
}
export async function dictateLocal(locale:string,authority:LocalSpeechAuthority,signal:AbortSignal,onFinal:(text:string)=>void):Promise<void>{
 if(!foreground()||!userActive()||signal.aborted||!authority.current()||!authority.recognitionVerified(locale))throw new Error('POLICY_DENIED');
 if(await localSpeechAvailability(locale,authority)!=='available'||!foreground()||signal.aborted||!authority.current())throw new Error('MODEL_UNAVAILABLE');
 const API=recognizer();if(!API)throw new Error('MODEL_UNAVAILABLE');
 const recognition=new API();
 if('processLocally' in recognition){
  recognition.processLocally=true;
  if(recognition.processLocally!==true)throw new Error('POLICY_DENIED');
 }else if(typeof API.available==='function'){
  throw new Error('MODEL_UNAVAILABLE');
 }
 recognition.lang=locale;recognition.continuous=false;recognition.interimResults=false;
 return new Promise<void>((resolve,reject)=>{
  let closed=false,characters=0;
  const current=()=>!closed&&!signal.aborted&&foreground()&&authority.current()&&authority.recognitionVerified(locale);
  const finish=(error?:Error)=>{
   if(closed)return;closed=true;clearTimeout(timeout);clearInterval(watch);
   signal.removeEventListener('abort',cancel);document.removeEventListener('visibilitychange',visibility);
   recognition.removeEventListener('result',result);recognition.removeEventListener('error',failure);recognition.removeEventListener('end',end);
   try{recognition.abort();}catch{/* already stopped */}
   if(error)reject(error);else resolve();
  };
  const cancel=()=>finish(new Error('CANCELLED')),failure=()=>finish(new Error('MODEL_UNAVAILABLE')),end=()=>finish();
  const visibility=()=>{if(!current())cancel();};
  const result=(event:Event)=>{
   if(!current()){cancel();return;}
   const value=event as RecognitionResult;
   for(let i=value.resultIndex;i<value.results.length;i++){
    const item=value.results[i];if(!item?.isFinal)continue;
    const text=item[0]?.transcript;if(typeof text!=='string')continue;
    if(characters+text.length>32768){cancel();return;}characters+=text.length;onFinal(text);
   }
  };
  const timeout=setTimeout(cancel,60000),watch=setInterval(visibility,200);
  signal.addEventListener('abort',cancel,{once:true});document.addEventListener('visibilitychange',visibility);
  recognition.addEventListener('result',result);recognition.addEventListener('error',failure);recognition.addEventListener('end',end);
  try{if(!current())cancel();else recognition.start();}catch{failure();}
 });
}
export function chooseLocalVoice(voices:readonly SpeechSynthesisVoice[],locale:string,authority:LocalSpeechAuthority){
 return voices.find(voice=>voice.localService===true&&voice.lang.toLowerCase()===locale.toLowerCase()&&authority.voiceVerified(voice))??null;
}
function chooseFallbackLocalVoice(voices:readonly SpeechSynthesisVoice[],locale:string,authority:LocalSpeechAuthority){
 const exact=chooseLocalVoice(voices,locale,authority);
 if(exact)return exact;
 const base=locale.split('-')[0]?.toLowerCase();
 if(!base)return null;
 return voices.find(voice=>voice.localService===true&&(voice.lang.toLowerCase()===base||voice.lang.toLowerCase().startsWith(base+'-'))&&authority.voiceVerified(voice))??null;
}
async function resolveVoices(synth:SpeechSynthesis,signal:AbortSignal):Promise<readonly SpeechSynthesisVoice[]>{
 const initial=synth.getVoices();
 if(initial.length>0||typeof synth.addEventListener!=='function')return initial;
 return new Promise<readonly SpeechSynthesisVoice[]>(resolve=>{
  let settled=false;
  const done=()=>{if(settled)return;settled=true;clearTimeout(timer);signal.removeEventListener('abort',done);synth.removeEventListener('voiceschanged',done);resolve(synth.getVoices());};
  const timer=setTimeout(done,300);
  signal.addEventListener('abort',done,{once:true});
  synth.addEventListener('voiceschanged',done,{once:true});
 });
}
export async function readLocal(text:string,locale:string,authority:LocalSpeechAuthority,signal:AbortSignal):Promise<void>{
 if(!foreground()||!userActive()||!authority.current()||signal.aborted||!text.trim()||text.length>8192||typeof speechSynthesis==='undefined'||typeof SpeechSynthesisUtterance==='undefined')throw new Error('POLICY_DENIED');
 const synth=speechSynthesis;
 const voices=await resolveVoices(synth,signal);
 if(signal.aborted||!foreground()||!authority.current())throw new Error('CANCELLED');
 const voice=chooseFallbackLocalVoice(voices,locale,authority);
 if(!voice)throw new Error('MODEL_UNAVAILABLE');
 const utterance=new SpeechSynthesisUtterance(text);utterance.voice=voice;utterance.lang=locale;
 return new Promise<void>((resolve,reject)=>{
  let closed=false;
  const finish=(error?:Error)=>{if(closed)return;closed=true;clearTimeout(timeout);clearInterval(watch);signal.removeEventListener('abort',cancel);document.removeEventListener('visibilitychange',check);
   utterance.onend=null;utterance.onerror=null;if(error){synth.cancel();reject(error);}else resolve();};
  const cancel=()=>finish(new Error('CANCELLED'));
  const check=()=>{if(signal.aborted||!foreground()||!authority.current()||!authority.voiceVerified(voice))cancel();};
  const timeout=setTimeout(cancel,120000),watch=setInterval(check,200);
  signal.addEventListener('abort',cancel,{once:true});document.addEventListener('visibilitychange',check);
  utterance.onend=()=>finish();utterance.onerror=()=>finish(new Error('MODEL_UNAVAILABLE'));
  try{check();if(!closed){if(synth.speaking||synth.pending)synth.cancel();synth.speak(utterance);}}catch{finish(new Error('MODEL_UNAVAILABLE'));}
 });
}
