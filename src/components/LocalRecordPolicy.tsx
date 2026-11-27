import {useState} from 'react';
import type {NormalRecord} from '../core/storage/schema';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';
import type {Policy} from '../core/contracts/domain';

export function LocalRecordPolicy({record,workspace,onChanged}:{record:NormalRecord;workspace:LocalWorkspace;onChanged:()=>Promise<void>}){
 const policy=record.metadata.policy;
 const [egress,setEgress]=useState<Policy['egress']>(policy.egress);
 const [sync,setSync]=useState<Policy['sync']>(policy.sync);
 const [publicConfirmed,setPublicConfirmed]=useState(false),[syncConfirmed,setSyncConfirmed]=useState(false);
 const [busy,setBusy]=useState(false),[status,setStatus]=useState('');
 const publicChange=egress==='APPROVED_CLOUD'&&policy.egress!=='APPROVED_CLOUD';
 const syncChange=sync==='CIPHERTEXT_OPT_IN'&&policy.sync!=='CIPHERTEXT_OPT_IN';
 const changed=egress!==policy.egress||sync!==policy.sync;
 return <fieldset disabled={busy}>
  <legend>Record privacy</legend>
  <label>Allowed transfer<select value={egress} onChange={event=>{
   const value=event.target.value;
   if(value!=='NEVER'&&value!=='CIPHERTEXT_ONLY'&&value!=='APPROVED_CLOUD')return;
   setEgress(value);setPublicConfirmed(false);setSyncConfirmed(false);if(value==='NEVER')setSync('NEVER');
  }}>
   <option value="NEVER">Device only — no transfer</option>
   <option value="CIPHERTEXT_ONLY">Encrypted transfer only</option>
   <option value="APPROVED_CLOUD">Eligible for reviewed public cloud requests</option>
  </select></label>
  <label>Encrypted sync permission<select disabled={egress==='NEVER'} value={sync} onChange={event=>{
   const value=event.target.value;if(value==='NEVER'||value==='CIPHERTEXT_OPT_IN'){setSync(value);setSyncConfirmed(false);}
  }}><option value="NEVER">Not permitted</option><option value="CIPHERTEXT_OPT_IN">Permit separately authorized encrypted sync</option></select></label>
  {publicChange&&<label><input type="checkbox" checked={publicConfirmed} onChange={e=>setPublicConfirmed(e.target.checked)}/>
   This complete record and its sources are independently public or synthetic, nonpersonal and nonconfidential.</label>}
  {syncChange&&<label><input type="checkbox" checked={syncConfirmed} onChange={e=>setSyncConfirmed(e.target.checked)}/>
   I explicitly permit encrypted sync for this record, subject to separate account and encryption setup.</label>}
  <p>Changing permissions does not send data, enable sync, or turn off global Device Only. Every cloud request still requires review.</p>
  <button type="button" disabled={!changed||(publicChange&&!publicConfirmed)||(syncChange&&!syncConfirmed)} onClick={()=>{
   if(busy||!window.confirm('Change privacy permission for this exact saved revision?'))return;
   setBusy(true);setStatus('');
   void workspace.changePolicy(record.metadata.id,record.metadata.revision,policy.version,{egress,sync},{
    confirmed:true,independentPublic:publicConfirmed,ciphertextOptIn:syncConfirmed,
   }).then(()=>onChanged()).catch(()=>setStatus('Permission change denied or record changed.')).finally(()=>setBusy(false));
  }}>Apply reviewed permission</button>
  <p role="status">{status}</p>
 </fieldset>;
}
