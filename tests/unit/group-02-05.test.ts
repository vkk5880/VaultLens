import {expect,it} from 'vitest';
import {ftsQuery} from '../../src/core/knowledge/index-schema';
it('quotes normalized tokens instead of accepting MATCH grammar',()=>{
 expect(ftsQuery('one OR "two"*')).toBe('"one" AND "or" AND "two"');
 expect(ftsQuery('हिन्दी')).toBe('"हिन्दी"');
});

import {captureValue} from '../../src/core/knowledge/capture';
import {projectIndexRecord,indexRecordSchema} from '../../src/core/knowledge/index-projection';
it('projects typed currency, normalized aliases and only eligible lineage endpoints',async()=>{
 const profile='d4c4d89d-5664-4b54-9bac-3c2a62bf4280';
 const source=captureValue(profile,{kind:'note',title:'Private source',tags:[],fields:{text:'source'}});
 const row=captureValue(profile,{kind:'receipt',title:' Receipt ',tags:['finance'],fields:{text:'total',vendor:'Shop',total:{minor:120,currency:'USD'}},
  lineage:[{id:source.metadata.id,profileId:profile,revision:1,policyVersion:1}]});
 const projected=await projectIndexRecord(row,new Map([[row.metadata.id,row]]));
 expect(projected.fields).toContainEqual({name:'total',type:'money',value:{minor:120,currency:'USD'}});
 expect(projected.aliases).toEqual(['receipt','shop']);
 expect(projected.edges).toEqual([]);
 expect(indexRecordSchema.safeParse({...projected,kind:'secret'}).success).toBe(false);
 const full=await projectIndexRecord(row,new Map([[row.metadata.id,row],[source.metadata.id,source]]));
 expect(full.edges).toEqual([{sourceId:source.metadata.id,sourceRevision:1,policyVersion:1}]);
});

import {generationCodec} from '../../src/core/knowledge/persistent-index-codec';
it('requires a durable profile, epoch and scope fingerprint for persistent queries',()=>{
 const generation='d4c4d89d-5664-4b54-9bac-3c2a62bf4280';
 const request={action:'search',generation,query:'needle',limit:8,count:1};
 expect(generationCodec.request(request)).toBe(false);
 expect(generationCodec.request({...request,profileId:generation,policyEpoch:4,scopeHash:'a'.repeat(64)})).toBe(true);
});
