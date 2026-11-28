import type {Payload} from '../policy/payload';
export type WebFeature='search'|'url-context';
export type GroundingSelection=Readonly<{feature:WebFeature;urls:readonly string[]}>;
export interface GroundingRelease{evidence(model:string):WebEvidence|undefined;}
export interface WebEvidence{
 entitled(feature:WebFeature):boolean;
 termsAccepted(feature:WebFeature):boolean;
 displayVerified(feature:WebFeature):boolean;
 budgetVerified(feature:WebFeature):boolean;
 /** Host-reviewed exact public URL, including public origin and redirect constraints. */
 publicUrlVerified(url:string):boolean;
}
export function publicUrl(value:string):boolean{
 try{
  const url=new URL(value);
  if(url.protocol!=='https:'||url.href!==value||url.username||url.password||url.port||url.search||url.hash||
   !url.hostname.includes('.')||url.hostname.endsWith('.')||/^[\d.]+$/.test(url.hostname)||
   /\.(?:local|internal|localhost|test|invalid|example)$/.test(url.hostname)||
   /(?:%|@|\\|\b(?:token|secret|private|admin|account|login|auth|session)\b)/i.test(url.pathname))return false;
  return url.hostname.length<=253&&value.length<=2048;
 }catch{return false;}
}
/** Every explicit URL in a URL Context prompt must be in the reviewed URL set.
 * Ambiguous punctuation and non-HTTPS URLs require a fresh, unambiguous review. */
export function exactPublicUrls(query:string,urls:readonly string[]):boolean{
 const mentioned:string[]=query.match(/https?:\/\/[^\s<>"']+/gi)??[];
 return mentioned.length>0&&mentioned.every(url=>urls.includes(url))&&urls.every(url=>mentioned.includes(url));
}
export function webFeatureVerified(evidence:WebEvidence|undefined,feature:WebFeature):boolean{
 try{return !!evidence&&evidence.entitled(feature)&&evidence.termsAccepted(feature)&&evidence.displayVerified(feature)&&evidence.budgetVerified(feature);}
 catch{return false;}
}
export function webToolAllowed(payload:Payload,evidence:WebEvidence):boolean{
 const feature=payload.config.grounding;
 if(feature==='none'||payload.purpose!=='grounding'||payload.config.mode!=='ONLY_IN_CLOUD'||
  payload.history.length||payload.snippets.length||payload.attachments.length||payload.toolResults.length||
  payload.tools.length||payload.system||payload.config.outputConstraint||!payload.query.trim())return false;
 try{
  if(!webFeatureVerified(evidence,feature))return false;
  return feature==='search'?payload.urls.length===0:payload.urls.length>0&&payload.urls.length<=8&&
   new Set(payload.urls).size===payload.urls.length&&exactPublicUrls(payload.query,payload.urls)&&
   payload.urls.every(url=>publicUrl(url)&&evidence.publicUrlVerified(url));
 }catch{return false;}
}
