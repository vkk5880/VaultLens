import type {ComposerMode} from '../core/ai/route-policy';
export const composerModes:ReadonlyArray<{value:ComposerMode;label:string}>=[
 {value:'auto',label:'Auto — local first'},{value:'prefer-device',label:'Prefer device'},{value:'sanitize-cloud',label:'Sanitize & cloud'},{value:'prefer-cloud',label:'Prefer cloud'},{value:'cloud-only',label:'Cloud only'},
];
export function preferLocal(mode:ComposerMode,ready:boolean,cloudAvailable=true){return ready&&(mode==='auto'||mode==='prefer-device'||(mode==='prefer-cloud'&&!cloudAvailable));}
export function ChatControls({mode,disabled,onChange}:{mode:ComposerMode;disabled:boolean;onChange:(mode:ComposerMode)=>void}){
 return <label>Routing intent<select value={mode} disabled={disabled} onChange={e=>{const choice=composerModes.find(m=>m.value===e.target.value);if(choice)onChange(choice.value);}}>{composerModes.map(choice=><option key={choice.value} value={choice.value}>{choice.label}</option>)}</select></label>;
}
