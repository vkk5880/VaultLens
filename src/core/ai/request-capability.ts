import type {Feature} from '../contracts/capabilities';

export type RequestKind='text'|'image'|'structured'|'current-info'|'url'|'media'|'live';
export function requestCapability(kind:RequestKind):Readonly<{local:Feature|null;cloud:Feature|null;dual:boolean}>{
 switch(kind){
  case 'text':return {local:'localText',cloud:'cloudText',dual:true};
  case 'image':return {local:'localImage',cloud:null,dual:false};
  case 'structured':return {local:'localStructured',cloud:'cloudText',dual:false};
  case 'current-info':return {local:null,cloud:'search',dual:false};
  case 'url':return {local:null,cloud:'urlContext',dual:false};
  case 'media':case 'live':return {local:null,cloud:null,dual:false};
  default:throw new Error('INVALID_INPUT');
 }
}
