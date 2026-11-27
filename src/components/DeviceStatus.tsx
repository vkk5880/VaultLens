export type DeviceReadiness =
  | { state: 'unavailable'; reason: 'unsupported' | 'not-configured' | 'blocked' }
  | { state: 'downloadable' }
  | { state: 'downloading'; progress?: number }
  | { state: 'ready' }
  | { state: 'error' };

type Props = { readiness: DeviceReadiness; deviceOnly: boolean; onPrepare?: () => void };

export function DeviceStatus({ readiness, deviceOnly, onPrepare }: Props) {
  const canPrepare = !deviceOnly && !!onPrepare && (readiness.state === 'downloadable' || readiness.state === 'error');
  const progress = readiness.state === 'downloading' && typeof readiness.progress === 'number' &&
    Number.isFinite(readiness.progress) && readiness.progress >= 0 && readiness.progress <= 1
    ? readiness.progress : undefined;
  const labels = {
    unavailable: 'Device model unavailable',
    downloadable: 'Device model needs preparation',
    downloading: 'Preparing device model',
    ready: 'Device model ready',
    error: 'Device model preparation failed',
  };
  return (
    <section aria-label="Device model">
      <p role="status">{labels[readiness.state]}{readiness.state === 'unavailable' ? ' (' + readiness.reason + ')' : ''}</p>
      {readiness.state === 'downloading' && <progress aria-label="Model preparation progress" max={1} value={progress} />}
      {(readiness.state === 'downloadable' || readiness.state === 'error') &&
        <button type="button" disabled={!canPrepare} onClick={canPrepare ? onPrepare : undefined}>
          {readiness.state === 'error' ? 'Retry preparation' : 'Prepare model'}
        </button>}
      {deviceOnly && readiness.state !== 'ready' && <p>Preparation requires authorized online setup.</p>}
    </section>
  );
}
