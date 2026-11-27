import {CloudReview} from './CloudReview';
import type {FrozenPayload} from '../core/policy/payload';
import {readPayload} from '../core/policy/payload';
export function MediaReview({candidate,id,providerHandling,onApprove,onCancel}:{candidate:FrozenPayload;id:string;
 providerHandling:string;onApprove:()=>void;onCancel:()=>void}){
 const payload=readPayload(candidate);
 if(!payload.attachments.length||payload.config.mode!=='ONLY_IN_CLOUD')return <p role="alert">Invalid media review.</p>;
 return <CloudReview candidate={candidate} reviewId={id} durationMs={120000} uses={1} maxBytes={candidate.bytes}
  providerHandling={providerHandling} onApprove={onApprove} onCancel={onCancel} onEdit={onCancel}/>;
}
