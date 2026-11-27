import {z} from 'zod';
import {identity,epoch} from '../contracts/domain';

export const googleIdentity=z.object({uid:z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/),
  provider:z.literal('google.com'),anonymous:z.literal(false)}).strict();
export type GoogleIdentity=z.infer<typeof googleIdentity>;
export type Tier='NORMAL'|'VAULT';
export interface AccountSelection{
  readonly profileId:string;readonly uid:string;readonly generation:number;readonly policyEpoch:number;
  readonly signal:AbortSignal;
}
export class AccountScope{
  #generation=0;
  #selection:AccountSelection|null=null;
  #controller:AbortController|null=null;
  #tiers:Record<Tier,boolean>={NORMAL:false,VAULT:false};
  constructor(private readonly invalidate:(previous:AccountSelection|null)=>void){}
  select(profileId:string,user:unknown,policyEpoch:number,confirmed:boolean):AccountSelection{
    if(!confirmed)throw new Error('POLICY_DENIED');
    const localProfile=identity.parse(profileId),account=googleIdentity.parse(user),policyVersion=epoch.parse(policyEpoch);
    this.clear();
    const controller=new AbortController();
    this.#controller=controller;
    this.#selection=Object.freeze({profileId:localProfile,uid:account.uid,generation:this.#generation,
      policyEpoch:policyVersion,signal:controller.signal});
    return this.#selection;
  }
  get nextGeneration(){return epoch.parse(this.#generation+1);}
  current(selection:AccountSelection):boolean{
    return selection===this.#selection&&!selection.signal.aborted;
  }
  enabled(selection:AccountSelection,tier:Tier):boolean{
    return this.current(selection)&&this.#tiers[tier]===true;
  }
  optIn(selection:AccountSelection,tier:Tier,enabled:boolean,confirmed:boolean,releaseVerified:boolean):void{
    if(!this.current(selection)||!['NORMAL','VAULT'].includes(tier)||!confirmed||
      (enabled&&releaseVerified!==true))throw new Error('POLICY_DENIED');
    if(!enabled)throw new Error('POLICY_DENIED'); // Revocation needs a durable epoch fence first.
    this.#tiers[tier]=true;
  }
  /** Host must commit the durable policy epoch before calling this method.
   * Both old scopes are aborted; the other tier's independent preference is retained.
   * A new explicit dispatch grant is required even for that tier. */
  revokeTier(selection:AccountSelection,tier:Tier,newPolicyEpoch:number):AccountSelection{
    if(!this.current(selection)||!['NORMAL','VAULT'].includes(tier)||
       epoch.parse(newPolicyEpoch)<=selection.policyEpoch)throw new Error('POLICY_DENIED');
    this.#tiers[tier]=false;
    this.#selection=null;this.#controller?.abort();this.#controller=null;
    this.#generation=epoch.parse(this.#generation+1);
    this.invalidate(selection);
    const controller=new AbortController();this.#controller=controller;
    this.#selection=Object.freeze({profileId:selection.profileId,uid:selection.uid,generation:this.#generation,
      policyEpoch:newPolicyEpoch,signal:controller.signal});
    return this.#selection;
  }
  clear():void{
    const previous=this.#selection;
    this.#selection=null;this.#controller?.abort();this.#controller=null;
    this.#generation=epoch.parse(this.#generation+1);
    this.#tiers={NORMAL:false,VAULT:false};
    this.invalidate(previous);
  }
}
