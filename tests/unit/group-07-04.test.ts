import {describe,it,expect} from 'vitest';
import {captureValue} from '../../src/core/knowledge/capture';
import {completedTurn} from '../../src/core/knowledge/notes';
import {normalRecord} from '../../src/core/storage/schema';
describe('completed output note eligibility',()=>{
 it('accepts only committed assistant turns',()=>{
  const profile=crypto.randomUUID(),id=crypto.randomUUID(),branchId=crypto.randomUUID();
  const row=captureValue(profile,{kind:'chat',title:'Chat',tags:[],fields:{text:'Answer',turns:[{id,parentId:null,branchId,role:'assistant',text:'Answer',status:'complete',evidence:[]}]}});
  expect(completedTurn(row,id)?.text).toBe('Answer');
  expect(completedTurn(row,crypto.randomUUID())).toBeNull();
  const user=normalRecord.parse({...row,payload:{...row.payload,fields:{text:'Answer',turns:[{id,parentId:null,branchId,role:'user',text:'Answer',status:'complete',evidence:[]}]}}});
  expect(completedTurn(user,id)).toBeNull();
 });
});
