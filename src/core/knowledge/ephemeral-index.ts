import MiniSearch from 'minisearch';
import {z} from 'zod';
import {identity,revision,epoch,kind} from '../contracts/domain';
import {tokenize} from './fallback-index';

const doc=z.object({id:identity,profileId:identity,kind:kind.exclude(['secret']),revision,title:z.string().max(256),text:z.string().max(131072)}).strict();
type Document=z.infer<typeof doc>;
/** Group 06 supplies only host-authorized, nonsecret decrypted records. No serialization or network. */
export class EphemeralIndex {
 private index:MiniSearch<Document>|null=null;
 private documents:Document[]=[];
 private scope:{profileId:string;generation:number;policyEpoch:number}|null=null;
 constructor(private readonly unlocked:(profileId:string,generation:number,policyEpoch:number)=>boolean,
 private readonly authorized:(document:Readonly<Document>)=>boolean){}
 load(profileId:string,generation:number,policyEpoch:number,documents:readonly unknown[]){
  this.clear();identity.parse(profileId);revision.parse(generation);epoch.parse(policyEpoch);
  if(!this.unlocked(profileId,generation,policyEpoch)||documents.length>1000)throw new Error('POLICY_DENIED');
  const values=documents.map(value=>doc.parse(value));
  if(values.some(value=>value.profileId!==profileId||!this.authorized(value)))throw new Error('POLICY_DENIED');
  if(values.reduce((n,d)=>n+d.text.length+d.title.length,0)>4*1024*1024||new Set(values.map(d=>d.id)).size!==values.length)throw new Error('QUOTA');
  const index=new MiniSearch<Document>({fields:['title','text'],tokenize});
  index.addAll(values);this.documents=values;this.index=index;this.scope={profileId,generation,policyEpoch};
 }
 search(profileId:string,generation:number,policyEpoch:number,query:string){
  if(!this.index||!this.scope||this.scope.profileId!==profileId||this.scope.generation!==generation||
   this.scope.policyEpoch!==policyEpoch||!this.unlocked(profileId,generation,policyEpoch)){this.clear();throw new Error('POLICY_DENIED');}
  if(this.documents.some(document=>!this.authorized(document))){this.clear();throw new Error('POLICY_DENIED');}
  if(query.length>512)throw new Error('INVALID_INPUT');
  return this.index.search(tokenize(query).join(' '),{combineWith:'AND',prefix:false,fuzzy:false}).slice(0,8).map(r=>({id:String(r.id),score:r.score}));
 }
 clear(){this.index?.removeAll();this.index=null;this.documents=[];this.scope=null;}
}
