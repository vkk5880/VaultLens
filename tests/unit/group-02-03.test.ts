import {expect,it} from 'vitest';
import {assertBlobSize,MAX_BLOB_BYTES} from '../../src/core/storage/blob-journal';
it('enforces the file size budget before allocating',()=>{
 expect(()=>assertBlobSize(MAX_BLOB_BYTES)).not.toThrow();
 expect(()=>assertBlobSize(MAX_BLOB_BYTES+1)).toThrow();
 expect(()=>assertBlobSize(-1)).toThrow();
});
