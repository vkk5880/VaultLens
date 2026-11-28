import { identity } from '../contracts/domain';
import type { KnowledgeDb } from '../storage/db';
import { readEpoch } from '../storage/transactions';
import { withWriter } from '../storage/writer-lock';
import { VaultKeys } from './keys';

export interface VaultAccess {
  readonly profileId:string; readonly namespace:string; readonly keyId:string;
  readonly generation:number; readonly policyEpoch:number; readonly signal:AbortSignal;
  readonly key:CryptoKey;
}
export class VaultSession {
  #access:VaultAccess|null=null;
  #controller:AbortController|null=null;
  #generation=0;
  #attempts=0;
  #retryAt=0;
  #opening=false;
  #locking=false;
  #disposed=false;
  #lastActivity=0;
  readonly token=crypto.randomUUID();
  readonly keys:VaultKeys;
  constructor(private readonly db:KnowledgeDb,readonly profileId:string,readonly namespace:string,
      private readonly onChange:()=>void,readonly idleMs=300_000) {
    identity.parse(profileId);identity.parse(namespace);
    if(!Number.isSafeInteger(idleMs)||idleMs<1000||idleMs>3_600_000)throw new Error('INVALID_INPUT');
    this.keys=new VaultKeys(db);
  }
  get locking(){return this.#locking;}
  get hasSession(){return this.#access!==null;}
  get unlocked(){return !this.#disposed&&!this.#locking&&!!this.#access&&!this.expired();}
  private expired(){return performance.now()-this.#lastActivity>=this.idleMs;}
  private changed(){try{this.onChange();}catch{/* UI notification cannot authorize access. */}}
  trustedActivity(){if(this.unlocked)this.#lastActivity=performance.now();}
  async unlock(password:string,setup=false):Promise<void>{
    if(this.#disposed||this.#locking||this.#opening||this.#access||performance.now()<this.#retryAt)throw new Error('POLICY_DENIED');
    this.#opening=true;
    const generation=++this.#generation, controller=new AbortController();
    this.#controller=controller;
    const check=()=>{if(this.#disposed||this.#locking||controller.signal.aborted||generation!==this.#generation)throw new Error('STALE_OPERATION');};
    try{
      const epoch=await readEpoch(this.db);check();
      if(setup)await this.keys.setup(this.profileId,this.namespace,password,epoch,controller.signal);
      check();
      const {row,key}=await this.keys.authenticate(this.profileId,this.namespace,password);
      await withWriter(this.profileId,controller.signal,()=>this.db.transaction('r',[this.db.settings,this.db.keyEnvelopes],async()=>{
        check();
        if(await readEpoch(this.db)!==epoch||(await this.db.keyEnvelopes.get([this.profileId,this.namespace]))?.revision!==row.revision)
          throw new Error('STALE_OPERATION');
        check();
        this.#access=Object.freeze({profileId:this.profileId,namespace:this.namespace,keyId:row.keyId,
          generation,policyEpoch:epoch,signal:controller.signal,key});
        this.#lastActivity=performance.now();this.#attempts=0;this.#retryAt=0;
      }));
      check();
      this.changed();
    }catch{
      if(this.#controller===controller){this.#access=null;controller.abort();this.#controller=null;}
      this.#attempts=Math.min(8,this.#attempts+1);
      this.#retryAt=performance.now()+Math.min(30_000,500*2**(this.#attempts-1));
      throw new Error('POLICY_DENIED');
    }finally{this.#opening=false;}
  }
  isCurrent(access:VaultAccess):boolean {
    return this.unlocked&&this.#access===access&&!access.signal.aborted;
  }
  async assertCurrent(access:VaultAccess):Promise<void>{
    try{
      if(!this.isCurrent(access)||await readEpoch(this.db)!==access.policyEpoch||!this.isCurrent(access))
        throw new Error('STALE_OPERATION');
    }catch{
      if(this.#access===access)this.invalidate();throw new Error('POLICY_DENIED');
    }
  }
  async access():Promise<VaultAccess>{
    const access=this.#access;
    if(!access){throw new Error('POLICY_DENIED');}
    await this.assertCurrent(access);return access;
  }
  /** Close admission synchronously before a durable invalidation can await. */
  beginLock():void{this.#locking=true;this.invalidate();}
  endLock():void{this.#locking=false;this.changed();}
  /** Advance the unlocked session's epoch after a committed in-session mutation.
   * Aborts the prior access handle so concurrent/stale work fails closed without locking this session.
   */
  advanceEpoch(access:VaultAccess,nextEpoch:number):void{
    if(this.#disposed||this.#locking||this.#access!==access||access.signal.aborted||
      !Number.isSafeInteger(nextEpoch)||nextEpoch!==access.policyEpoch+1){
      this.invalidate();throw new Error('POLICY_DENIED');
    }
    const generation=++this.#generation,controller=new AbortController(),previous=this.#controller;
    this.#controller=controller;
    this.#access=Object.freeze({profileId:access.profileId,namespace:access.namespace,keyId:access.keyId,
      generation,policyEpoch:nextEpoch,signal:controller.signal,key:access.key});
    this.#lastActivity=performance.now();
    previous?.abort();
    this.changed();
  }
  invalidate():void{
    ++this.#generation;this.#access=null;this.#controller?.abort();this.#controller=null;
    this.changed();
  }
  dispose():void{this.#disposed=true;this.invalidate();}
}
