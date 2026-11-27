import { describe, expect, it } from 'vitest';
import { normalRecord } from '../../src/core/storage/schema';
import { v1Stores } from '../../src/core/storage/migrations';
const id = 'c4c4d89d-5664-4b54-9bac-3c2a62bf4280';
const profileId = 'd4c4d89d-5664-4b54-9bac-3c2a62bf4280';
const now = '2026-11-27T00:00:00Z';
const fixture = {metadata:{schemaVersion:1,id,profileId,revision:1,kind:'note',policy:{storage:'NORMAL',egress:'NEVER',sync:'NEVER',version:1},createdAt:now,updatedAt:now,state:'active',origin:'captured',lineage:[]},payload:{title:'test',tags:[],capturedAt:now,mime:null,hash:null,fields:{text:'test'}}};
describe('canonical schema',()=>{
 it('accepts a bounded Normal note',()=>expect(normalRecord.safeParse(fixture).success).toBe(true));
 it('rejects secrets and protected plaintext',()=>expect(normalRecord.safeParse({...fixture,metadata:{...fixture.metadata,kind:'secret'}}).success).toBe(false));
 it('rejects unknown fields and oversized content',()=>{
  expect(normalRecord.safeParse({...fixture,payload:{...fixture.payload,fields:{text:'x',extra:true}}}).success).toBe(false);
  expect(normalRecord.safeParse({...fixture,payload:{...fixture.payload,fields:{text:'x'.repeat(300000)}}}).success).toBe(false);
 });
 it('uses profile keys for canonical and derived rows',()=>{
  expect(v1Stores.normalRecords).toContain('[profileId+id]');
  expect(v1Stores.revisions).toContain('[profileId+id+revision]');
  expect(v1Stores.reverseLineage).toContain('[profileId+sourceId');
 });
});
