import {expect,it} from 'vitest';
import {ftsQuery} from '../../src/core/knowledge/index-schema';
it('quotes normalized tokens instead of accepting MATCH grammar',()=>{
 expect(ftsQuery('one OR "two"*')).toBe('"one" AND "or" AND "two"');
 expect(ftsQuery('हिन्दी')).toBe('"हिन्दी"');
});
