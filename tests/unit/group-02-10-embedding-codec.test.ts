import {expect,it} from 'vitest';
import {embeddingCodec,vectorSchema} from '../../src/core/knowledge/embedding-codec';
it('rejects remote asset paths and non-normalized vectors',()=>{
 expect(embeddingCodec.request({device:'wasm',texts:['synthetic'],assets:[{path:'https://example.test/model',sha256:'0'.repeat(64),bytes:1}]})).toBe(false);
 expect(vectorSchema.safeParse(Array(384).fill(0)).success).toBe(false);
 expect(vectorSchema.safeParse([1,...Array(383).fill(0)]).success).toBe(true);
});
