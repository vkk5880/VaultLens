import { describe,expect,it } from 'vitest';
import { ClientBarrier } from '../../src/sw/client-barrier';
describe('strict context acknowledgements',()=>{
 it('rejects stale, unknown and non-window contexts',()=>{
  const barrier=new ClientBarrier();
  const windows=[{id:'a',type:'window'},{id:'b',type:'window'}];
  expect(barrier.acknowledge('a',2)).toBe(true);
  expect(barrier.allClosed(windows,2)).toBe(false);
  barrier.acknowledge('b',1);
  expect(barrier.allClosed(windows,2)).toBe(false);
  barrier.acknowledge('b',2);
  expect(barrier.allClosed(windows,2)).toBe(true);
  expect(barrier.allClosed([...windows,{id:'worker',type:'worker'}],2)).toBe(false);
  expect(barrier.allClosed(windows,3)).toBe(false);
 });
});
