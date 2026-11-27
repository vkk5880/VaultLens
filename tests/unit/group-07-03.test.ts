import {describe,expect,it} from 'vitest';
import {browserQuery,defaultBrowserFilters} from '../../src/components/KnowledgeBrowser';
import {searchIntent} from '../../src/core/knowledge/search-filters';
describe('knowledge browser filters',()=>{
 it('uses canonical typed search intent, not a UI-only result filter',()=>{
  const query=searchIntent.parse(browserQuery('invoice',{...defaultBrowserFilters,kind:'receipt',from:'2026-01-01',egress:'NEVER'}));
  expect(query.kinds).toEqual(['receipt']);expect(query.updatedFrom).toBe('2026-01-01T00:00:00.000Z');expect(query.egress).toBe('NEVER');
 });
 it('rejects a reversed date interval',()=>expect(searchIntent.safeParse(browserQuery('',{...defaultBrowserFilters,from:'2026-02-01',before:'2026-01-01'})).success).toBe(false));
});
