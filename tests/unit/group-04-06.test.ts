import {describe,it,expect,vi} from 'vitest';
import {createOperation} from '../../src/core/contracts/runtime';
import {MutationReviewSession} from '../../src/core/tools/mutation-review';
import type {KnowledgeRepository} from '../../src/core/knowledge/repository';
describe('04.06 mutation proposal',()=>{
 it('does not write until exact digest confirmation',async()=>{
  const ctx=createOperation({operationId:crypto.randomUUID(),profileId:crypto.randomUUID(),policyEpoch:0,configVersion:1,capabilityVersion:1,purpose:'mutate'},120000,new AbortController().signal);
  const save=vi.fn();const repo={save} as unknown as KnowledgeRepository;
  const review=new MutationReviewSession(ctx,repo,{current:async()=>true,deletionVerified:()=>false,receipt:async()=>null,cleanup:async()=> 'cleaned'});
  const preview=await review.prepare({action:'create',draft:{title:'Note',text:'Text'},lineage:[]});
  expect(save).not.toHaveBeenCalled();
  await expect(review.confirm(preview.id,'wrong',true)).rejects.toThrow('POLICY_DENIED');
  await expect(review.confirm(preview.id,preview.digest,false)).rejects.toThrow('POLICY_DENIED');
  expect(save).not.toHaveBeenCalled();
 });
});
