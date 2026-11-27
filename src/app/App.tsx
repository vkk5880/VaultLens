import type {WorkspaceRelease} from '../core/knowledge/local-workspace';
import {LocalKnowledge} from '../components/LocalKnowledge';
export function App({release,transitionVerified,recoveryVerified}:{release?:WorkspaceRelease;transitionVerified?:()=>boolean;recoveryVerified?:()=>boolean}={}) {
 return <main aria-label="VaultLens workspace">
  <header><h1>VaultLens</h1><p>Privacy-first knowledge workspace</p></header>
  <p>Device Only is on by default. Current privacy and capability status appear in the workspace.</p>
  <LocalKnowledge {...(release?{release}:{})} {...(transitionVerified?{transitionVerified}:{})} {...(recoveryVerified?{recoveryVerified}:{})}/>
 </main>;
}
