import {validOffsets} from '../contracts/domain';
import type {Source} from '../contracts/domain';
import {documentFields} from '../storage/schema';
import type {NormalRecord} from '../storage/schema';
import {recordText} from './fallback-index';

export function normalizedSourceText(record:NormalRecord,ref:Pick<Source,'page'|'extractionVersion'|'chunkVersion'|'contentHash'>):string|null{
 if(ref.contentHash!==undefined&&ref.contentHash!==record.payload.hash)return null;
 if(ref.chunkVersion!==undefined&&ref.chunkVersion!==1)return null;
 const normalized=recordText(record).normalize('NFC').replace(/\r\n?/g,'\n');
 if(ref.page===undefined&&ref.extractionVersion===undefined)return normalized;
 if(record.metadata.kind!=='document')return null;
 const fields=documentFields.safeParse(record.payload.fields);
 if(!fields.success||!fields.data.parser||ref.extractionVersion!==fields.data.parser.version)return null;
 if(ref.page===undefined)return normalized;
 const page=fields.data.parser.pages.find(p=>p.page===ref.page);
 if(!page||!validOffsets(normalized,page.start,page.end))return null;
 return normalized.slice(page.start,page.end);
}
export function validateSourceLocator(record:NormalRecord,ref:Source):boolean{
 const text=normalizedSourceText(record,ref);
 return text!==null&&(!ref.offsets||validOffsets(text,ref.offsets.start,ref.offsets.end));
}
