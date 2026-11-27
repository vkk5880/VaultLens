import {expect,it} from 'vitest';
import {assembleLocalContext} from '../../src/core/knowledge/context';
import type {Source} from '../../src/core/contracts/domain';
const source:Source={id:'c4c4d89d-5664-4b54-9bac-3c2a62bf4280',profileId:'d4c4d89d-5664-4b54-9bac-3c2a62bf4280',revision:1,policyVersion:1};
it('refuses to silently omit essential evidence',()=>expect(()=>assembleLocalContext([],[{source,text:'too long',essential:true}],{inputLimit:5,outputReserve:2,fixedOverhead:1,measure:s=>s.length})).toThrow('CONTEXT_INSUFFICIENT'));
it('reserves output and system space',()=>expect(assembleLocalContext([],[],{inputLimit:100,outputReserve:20,fixedOverhead:10,measure:s=>s.length}).remaining).toBe(70));
