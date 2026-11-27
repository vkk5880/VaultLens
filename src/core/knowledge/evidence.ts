import { source,validOffsets } from '../contracts/domain';
import type { Source } from '../contracts/domain';
import type { OperationContext } from '../contracts/runtime';
import type { KnowledgeRepository } from './repository';
import { digestBytes } from '../storage/transactions';
import {normalizedSourceText} from './provenance';

interface Evidence { source:Source;hash:string }
export class LocalEvidence {
 private readonly items=new Map<string,Evidence>();
 constructor(private readonly repo:KnowledgeRepository,private readonly ctx:OperationContext){}
 async mint(id:string,revision:number,start:number,end:number,locator:Pick<Source,'page'|'extractionVersion'|'chunkVersion'|'contentHash'>={}) {
  if(this.items.size>=128)throw new Error('INVALID_INPUT');
  // Copy only known locator fields before any asynchronous canonical lookup.
  locator=Object.freeze({page:locator.page,extractionVersion:locator.extractionVersion,chunkVersion:locator.chunkVersion,contentHash:locator.contentHash});
  const record=await this.repo.read(this.ctx,id);
  if(!record||record.metadata.revision!==revision)throw new Error('STALE_OPERATION');
  const text=normalizedSourceText(record,locator);
  if(text===null)throw new Error('INVALID_INPUT');
  if(!validOffsets(text,start,end)||end-start>8192)throw new Error('INVALID_INPUT');
  const snippet=text.slice(start,end);
  const hash=await digestBytes(new TextEncoder().encode(snippet));
  await this.repo.assertEpoch(this.ctx);
  if(this.items.size>=128)throw new Error('INVALID_INPUT');
  const handle=crypto.randomUUID();
  this.items.set(handle,{source:source.parse({id,profileId:this.ctx.profileId,revision,policyVersion:record.metadata.policy.version,page:locator.page,extractionVersion:locator.extractionVersion,chunkVersion:locator.chunkVersion,contentHash:locator.contentHash,offsets:{start,end}}),hash});
  return {handle,snippet};
 }
 async resolve(handle:string):Promise<{source:Source;snippet:string}|null>{
  const item=this.items.get(handle);
  if(!item)return null;
  const record=await this.repo.read(this.ctx,item.source.id);
  const offsets=item.source.offsets;
  if(!record||!offsets||record.metadata.revision!==item.source.revision||record.metadata.policy.version!==item.source.policyVersion)return null;
  const text=normalizedSourceText(record,item.source);
  if(text===null)return null;
  if(!validOffsets(text,offsets.start,offsets.end))return null;
  const snippet=text.slice(offsets.start,offsets.end);
  if(await digestBytes(new TextEncoder().encode(snippet))!==item.hash)return null;
  await this.repo.assertEpoch(this.ctx);
  return {source:source.parse(item.source),snippet};
 }
 clear(){this.items.clear();}
}
