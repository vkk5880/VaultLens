import {expect,it} from 'vitest';
import {captureValue} from '../../src/core/knowledge/capture';
import {threadSchema} from '../../src/core/knowledge/chats';
const profile='d4c4d89d-5664-4b54-9bac-3c2a62bf4280';
it('defaults capture to local-only Normal',()=>expect(captureValue(profile,{kind:'note',title:'n',tags:[],fields:{text:'body'}}).metadata.policy.egress).toBe('NEVER'));
it('does not accept plaintext secrets',()=>expect(()=>captureValue(profile,{kind:'secret',title:'s',tags:[],fields:{text:'secret'}})).toThrow());
it('rejects incomplete canonical assistant turns',()=>expect(threadSchema.safeParse({text:'',turns:[{status:'streaming'}]}).success).toBe(false));
