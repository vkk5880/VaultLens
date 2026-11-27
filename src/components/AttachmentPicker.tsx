import {useState} from 'react';
import type {ChangeEvent} from 'react';
import { IMAGE_LIMITS } from '../core/knowledge/attachment-policy';
import type { ImageMime } from '../core/knowledge/attachment-policy';
/** Host owns authorization, normalization, object URLs, and operation cancellation. */
export function AttachmentPicker({disabled,onSelect}:{disabled:boolean;onSelect:(file:File,mime:ImageMime)=>void}){
 const [error,setError]=useState<string|null>(null);
 const select=(event:ChangeEvent<HTMLInputElement>)=>{
  const file=event.currentTarget.files?.[0];event.currentTarget.value='';setError(null);
  if(!file||disabled)return;
  if(file.size===0||file.size>IMAGE_LIMITS.bytes){setError('Unsupported file size');return;}
  if(file.type!=='image/jpeg'&&file.type!=='image/png'){setError('Choose a JPEG or PNG image');return;}
  onSelect(file,file.type);
 };
 return <div><label>Local image <input type="file" accept="image/jpeg,image/png" disabled={disabled} onChange={select}/></label>
  {error&&<p role="alert">{error}</p>}</div>;
}
