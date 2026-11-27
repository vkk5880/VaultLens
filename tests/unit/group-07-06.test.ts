import {describe,expect,it} from 'vitest';
import {LiveToolBudget} from '../../src/core/ai/live-tools';
describe('Live call ownership budget',()=>{
 it('rejects duplicates and limits calls per session',()=>{
  const budget=new LiveToolBudget();budget.reserve('call-1');expect(()=>budget.reserve('call-1')).toThrow();
  for(let i=2;i<=8;i++)budget.reserve('call-'+i);
  expect(()=>budget.reserve('call-9')).toThrow();
 });
 it('cancellation permanently closes the budget',()=>{const budget=new LiveToolBudget();budget.cancel();expect(budget.active).toBe(false);expect(()=>budget.reserve('call-1')).toThrow();});
});
