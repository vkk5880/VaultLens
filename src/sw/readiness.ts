export type ShellStatus=Readonly<{ready:boolean;buildId:string|null;schema:Readonly<{min:number;max:number}>|null}>;
const unavailable:ShellStatus=Object.freeze({ready:false,buildId:null,schema:null});
export async function readShellStatus(signal:AbortSignal):Promise<ShellStatus>{
 const worker=navigator.serviceWorker?.controller;
 if(!worker||signal.aborted)return unavailable;
 const channel=new MessageChannel();
 return new Promise(resolve=>{
  const finish=(value:ShellStatus)=>{
   clearTimeout(timer);signal.removeEventListener('abort',abort);channel.port1.close();resolve(value);
  };
  const abort=()=>finish(unavailable),timer=setTimeout(abort,3000);
  signal.addEventListener('abort',abort,{once:true});
  channel.port1.onmessage=event=>{
   const value=event.data;
   if(value?.ready!==true||typeof value.buildId!=='string'||!/^[a-f0-9]{64}$/.test(value.buildId)||
    !Number.isSafeInteger(value.schema?.min)||!Number.isSafeInteger(value.schema?.max)||
    value.schema.min<1||value.schema.min>value.schema.max||navigator.serviceWorker.controller!==worker)return abort();
   finish({ready:true,buildId:value.buildId,schema:{min:value.schema.min,max:value.schema.max}});
  };
  try{worker.postMessage({type:'SHELL_STATUS'},[channel.port2]);}catch{abort();}
  if(signal.aborted)abort();
 });
}
export function offlineReadiness(shell:ShellStatus,dbReopened:boolean,localTextProven:boolean,workflowProven:boolean){
 return Object.freeze({shell:shell.ready,storage:dbReopened,model:localTextProven,
  workflow:workflowProven,fullyReady:shell.ready&&dbReopened&&localTextProven&&workflowProven});
}
