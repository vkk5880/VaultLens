import type {ComposerMode} from '../core/ai/route-policy';
export const composerModes:ReadonlyArray<{value:ComposerMode;label:string}>=[
 {value:'auto',label:'Auto — local first'},{value:'prefer-device',label:'Prefer device'},{value:'sanitize-cloud',label:'Sanitize & cloud'},{value:'prefer-cloud',label:'Prefer cloud'},{value:'cloud-only',label:'Cloud only'},
];
export function preferLocal(mode:ComposerMode,ready:boolean,cloudAvailable=true){return ready&&(mode==='auto'||mode==='prefer-device'||(mode==='prefer-cloud'&&!cloudAvailable));}
export function ChatControls({mode,disabled,onChange,strictState='STRICT_READY',cloudAvailable=true}:{
 mode:ComposerMode;disabled:boolean;onChange:(mode:ComposerMode)=>void;strictState?:'STRICT_PENDING'|'STRICT_READY'|'ONLINE_ALLOWED';cloudAvailable?:boolean;
}){
 const lockedByPrivacy=!cloudAvailable||strictState==='STRICT_PENDING';
 const selected=lockedByPrivacy?'auto':mode;
 return <div>
  <label>Routing intent<select value={selected} disabled={disabled||lockedByPrivacy} onChange={e=>{const choice=composerModes.find(m=>m.value===e.target.value);if(choice)onChange(choice.value);}}>{composerModes.map(choice=><option key={choice.value} value={choice.value}>{choice.label}</option>)}</select></label>
  {lockedByPrivacy&&<p>{strictState==='STRICT_PENDING'?'Cloud routing modes disabled while Device Only verification is pending.':'Cloud routing modes disabled while Device Only has no verified online release.'}</p>}
 </div>;
}