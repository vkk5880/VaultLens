import {describe,expect,it,vi} from 'vitest';
import {AccountScope} from '../../src/core/sync/account-scope';
describe('optional account scope',()=>{
  it('denies anonymous identity, leaves both tiers off, and invalidates prior selection',()=>{
    const invalidate=vi.fn(),scope=new AccountScope(invalidate),profile=crypto.randomUUID();
    expect(()=>scope.select(profile,{uid:'guest',provider:'google.com',anonymous:true},1,true)).toThrow();
    const account=scope.select(profile,{uid:'owner',provider:'google.com',anonymous:false},1,true);
    expect(scope.enabled(account,'NORMAL')).toBe(false);
    expect(scope.enabled(account,'VAULT')).toBe(false);
    expect(()=>scope.optIn(account,'NORMAL',true,true,false)).toThrow();
    scope.optIn(account,'NORMAL',true,true,true);
    expect(scope.enabled(account,'NORMAL')).toBe(true);
    expect(scope.enabled(account,'VAULT')).toBe(false);
    scope.select(profile,{uid:'other',provider:'google.com',anonymous:false},2,true);
    expect(account.signal.aborted).toBe(true);expect(scope.current(account)).toBe(false);
  });
});
