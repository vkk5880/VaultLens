import type {WorkspaceRelease} from '../core/knowledge/local-workspace';
import {LocalKnowledge} from '../components/LocalKnowledge';
export function App({release,transitionVerified,recoveryVerified}:{release?:WorkspaceRelease;transitionVerified?:()=>boolean;recoveryVerified?:()=>boolean}={}) {
 return <>
  <a className="skip-link" href="#workspace-main">Skip to workspace content</a>
  <main id="workspace-main" tabIndex={-1} aria-label="VaultLens workspace">
   <header><h1>VaultLens</h1><p>Privacy-first knowledge workspace</p></header>
   <p>Device Only is on by default. Current privacy and capability status appear in the workspace.</p>
   <LocalKnowledge {...(release?{release}:{})} {...(transitionVerified?{transitionVerified}:{})} {...(recoveryVerified?{recoveryVerified}:{})}/>
  </main>
 </>;
}