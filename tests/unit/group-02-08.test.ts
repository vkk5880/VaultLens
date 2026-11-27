import {expect,it} from 'vitest';
import {committedTransition} from '../../src/core/knowledge/policy-transition';
const id='c4c4d89d-5664-4b54-9bac-3c2a62bf4280';
it('does not accept a fenced or staged encrypted pointer as committed',()=>{
 const value={profileId:id,operationId:id,id,revision:2,policyEpoch:3,state:'STAGED',targetStorage:'VAULT'};
 expect(committedTransition.safeParse(value).success).toBe(false);
 expect(committedTransition.safeParse({...value,state:'COMMITTED'}).success).toBe(true);
});
