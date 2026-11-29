import type {Feature} from '../contracts/capabilities';
import type {requestedMode} from '../contracts/runtime';
import type {z} from 'zod';
import {requestCapability} from './request-capability';
import type {RequestKind} from './request-capability';
import type {effectiveConfig,RoutingConfig} from '../policy/config-snapshot';

export type ComposerMode=RoutingConfig['default_mode'];
type Mode=z.infer<typeof requestedMode>;
export type RouteDecision=Readonly<{requested:ComposerMode;effective:Mode|null;
 reason:string;next:'generate'|'review'|'rewrite'|'local-alternative'|'blocked';approvalRequired:boolean}>;
export interface RouteInput{
 mode:ComposerMode;kind:RequestKind;strict:boolean;chatLocalOnly:boolean;publicEligible:boolean;
 exactApproval:boolean;fallbackVerified:boolean;config:ReturnType<typeof effectiveConfig>;
 ready:(feature:Feature)=>boolean;
}
export function decideRoute(input:RouteInput):RouteDecision{
 const {mode,kind,config}=input;
 const capability=requestCapability(kind);
 const local=capability.local!==null&&input.ready(capability.local);
 const cloud=capability.cloud!==null&&config.cloud&&input.ready(capability.cloud)&&
  (kind!=='current-info'||config.search)&&(kind!=='url'||config.urlContext);
 const result=(effective:Mode|null,next:RouteDecision['next'],reason:string,approvalRequired=false):RouteDecision=>
  Object.freeze({requested:mode,effective,next,reason,approvalRequired});
 const onlyLocal=()=>local?result('ONLY_ON_DEVICE','generate','local-ready'):result(null,'local-alternative','local-unavailable');
 if(input.strict||input.chatLocalOnly||config.config.emergency_local_only)return onlyLocal();
 if(mode==='sanitize-cloud')return cloud?result(null,'rewrite','independent-public-review',true):
  local?onlyLocal():result(null,'blocked','cloud-unavailable');
 if(!input.publicEligible)return mode==='cloud-only'?result(null,'blocked','private-input'):onlyLocal();
 const online=(effective:Mode)=>cloud?(input.exactApproval?result(effective,'generate','approved',true):
  result(null,'review','approval-required',true)):result(null,'blocked','cloud-unavailable');
 if(mode==='cloud-only')return online('ONLY_IN_CLOUD');
 if(mode==='auto')return local?onlyLocal():cloud?result(null,'review','cloud-suggestion',true):onlyLocal();
 if(mode==='prefer-device'&&local&&(!cloud||!capability.dual||!input.exactApproval||!input.fallbackVerified))return onlyLocal();
 if(local&&cloud&&capability.dual&&input.exactApproval&&input.fallbackVerified)
  return online(mode==='prefer-device'?'PREFER_ON_DEVICE':'PREFER_IN_CLOUD');
 if(cloud)return online('ONLY_IN_CLOUD');
 return local?onlyLocal():result(null,'blocked','route-unavailable');
}
