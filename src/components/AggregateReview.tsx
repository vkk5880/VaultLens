import {CloudReview} from './CloudReview';
import type {FrozenPayload} from '../core/policy/payload';
import {readPayload} from '../core/policy/payload';
import {aggregatePayloadShape} from '../core/tools/cloud-aggregate';
export function AggregateReview({candidate,id,providerHandling,onApprove,onCancel}:{candidate:FrozenPayload;id:string;
 providerHandling:string;onApprove:()=>void;onCancel:()=>void}){
 const payload=readPayload(candidate);
 if(!aggregatePayloadShape(payload))return <p role="alert">Invalid aggregate review.</p>;
 return <section aria-label="Public aggregate disclosure"><p>{payload.toolResults.length?
  'Review the exact aggregate result separately. This disclosure consumes the durable allowance.':
  'Review public aliases and question. No rows, contributor IDs or local source names are sent.'}</p>
  <CloudReview candidate={candidate} reviewId={id} durationMs={120000} uses={1} maxBytes={candidate.bytes}
   providerHandling={providerHandling} onApprove={onApprove} onCancel={onCancel} onEdit={onCancel}/>
 </section>;
}
