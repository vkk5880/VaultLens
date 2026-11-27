/** Bounded worker-side acknowledgement registry; no client IDs leave this worker. */
export class ClientBarrier {
 #acknowledged=new Map<string,number>();
 acknowledge(id:string,epoch:number):boolean{
  if(!id||!Number.isSafeInteger(epoch)||epoch<0||(!this.#acknowledged.has(id)&&this.#acknowledged.size>=128))return false;
  this.#acknowledged.set(id,epoch);
  return true;
 }
 allClosed(clients:readonly {id:string;type:string}[],epoch:number):boolean{
  const ids=new Set(clients.map(c=>c.id));
  for(const id of this.#acknowledged.keys())if(!ids.has(id))this.#acknowledged.delete(id);
  return clients.length>0&&clients.length<=128&&clients.every(c=>c.type==='window'&&this.#acknowledged.get(c.id)===epoch);
 }
}
