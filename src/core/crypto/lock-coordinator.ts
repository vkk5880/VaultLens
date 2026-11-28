import type { KnowledgeDb } from '../storage/db';
import { TabCoordinator } from '../policy/tab-coordinator';
import type { VaultSession } from './vault-session';

export interface VaultTeardown {
  /** Synchronously close protected UI, indexes, workers and object URLs. */
  clear():void;
}
export class VaultLockCoordinator {
  #tabs:TabCoordinator;
  #timer:ReturnType<typeof setInterval>;
  #pending:Promise<void>|null=null;
  #disposed=false;
  constructor(db:KnowledgeDb,private readonly session:VaultSession,private readonly teardown:VaultTeardown){
    this.#tabs=new TabCoordinator(db,source=>{
      if(!source||!this.session.unlocked||source!==this.session.token)this.remoteLock();
    });
    if(!this.#tabs.supported){session.dispose();this.#tabs.close();throw new Error('POLICY_DENIED');}
    this.#timer=setInterval(this.check,1000);
    document.addEventListener('visibilitychange',this.check);
    window.addEventListener('focus',this.check);
    window.addEventListener('pageshow',this.pageshow);
    window.addEventListener('pagehide',this.pagehide);
    window.addEventListener('pointerdown',this.activity);
    window.addEventListener('keydown',this.activity);
  }
  private activity=(event:Event)=>{
    if(event.isTrusted&&document.visibilityState==='visible'){
      this.check();this.session.trustedActivity();
    }
  };
  private check=()=>{
    if(this.#disposed||this.#pending)return;
    if(!this.session.hasSession)return;
    if(!this.session.unlocked){void this.lock().catch(()=>{});return;}
    void this.session.access().catch(()=>this.remoteLock());
  };
  private pageshow=(event:PageTransitionEvent)=>{
    if(event.persisted)void this.lock().catch(()=>{});
    else this.check();
  };
  private pagehide=()=>{void this.lock().catch(()=>{});};
  private remoteLock(){
    this.session.invalidate();
    try{this.teardown.clear();}catch{/* Session already denies access; caller must keep feature disabled. */}
  }
  lock():Promise<void>{
    if(this.#disposed)return Promise.reject(new Error('POLICY_DENIED'));
    if(this.#pending)return this.#pending;
    this.session.beginLock();
    const task=this.#tabs.invalidate(new AbortController().signal).then(()=>{
      this.teardown.clear();
      this.session.endLock();
    }).catch(()=>{
      try{this.teardown.clear();}finally{this.session.dispose();}
      throw new Error('POLICY_DENIED');
    }).finally(()=>{this.#pending=null;});
    this.#pending=task;return task;
  }
  close(){
    this.#disposed=true;clearInterval(this.#timer);
    document.removeEventListener('visibilitychange',this.check);
    window.removeEventListener('focus',this.check);
    window.removeEventListener('pageshow',this.pageshow);
    window.removeEventListener('pagehide',this.pagehide);
    window.removeEventListener('pointerdown',this.activity);
    window.removeEventListener('keydown',this.activity);
    this.#tabs.close();this.session.dispose();this.teardown.clear();
  }
}
