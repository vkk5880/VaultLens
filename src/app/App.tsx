import type { WorkspaceRelease } from '../core/knowledge/local-workspace';
import { LocalKnowledge } from '../components/LocalKnowledge';
import { WorkspaceFrame } from '../components/WorkspaceFrame';

export interface AppProps {
  release?: WorkspaceRelease | undefined;
  transitionVerified?: (() => boolean) | undefined;
  recoveryVerified?: (() => boolean) | undefined;
}

export function App({
  release,
  transitionVerified,
  recoveryVerified,
}: AppProps) {
  return (
    <>
      <a className="skip-link" href="#workspace-main">
        Skip to workspace content
      </a>
      <WorkspaceFrame>
        <LocalKnowledge
          {...(release ? { release } : {})}
          {...(transitionVerified ? { transitionVerified } : {})}
          {...(recoveryVerified ? { recoveryVerified } : {})}
        />
      </WorkspaceFrame>
    </>
  );
}
