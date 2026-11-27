import {expect,it} from 'vitest';
import {captureValue} from '../../src/core/knowledge/capture';
import {searchIntent,matchesTyped} from '../../src/core/knowledge/search-filters';
import {calendarRange} from '../../src/core/knowledge/calendar';
const profile='d4c4d89d-5664-4b54-9bac-3c2a62bf4280';
it('does not compare minor units across currencies',()=>{
 const row=captureValue(profile,{kind:'receipt',title:'Receipt',tags:[],fields:{text:'',vendor:'X',total:{minor:123,currency:'USD'}}});
 expect(matchesTyped(row,searchIntent.parse({filters:[{field:'total',op:'gte',value:{minor:1,currency:'EUR'}}]}))).toBe(false);
});
it('handles a daylight-saving calendar day as a half-open interval',()=>{
 const range=calendarRange('2025-03-09','2025-03-10','America/New_York');
 expect(range).toEqual({from:'2025-03-09T05:00:00.000Z',before:'2025-03-10T04:00:00.000Z'});
});
