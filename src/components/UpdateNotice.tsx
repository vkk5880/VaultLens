import type { UpdateStatus } from '../sw/update-coordinator';
import { UiBanner, type UiBannerTone } from './UiFeedback';
import './settings.css';

export interface UpdateNoticeProps {
  status: UpdateStatus;
}

const UPDATE_META: Record<
  UpdateStatus,
  { tone: UiBannerTone; title: string; message: string }
> = {
  current: {
    tone: 'info',
    title: 'Application up to date',
    message: 'No pending update. Active local work is never interrupted by forced reloads.',
  },
  waiting: {
    tone: 'warning',
    title: 'Update staged',
    message:
      'Update is staged. Reopen VaultLens when the browser activates it. Active local work is never interrupted by forced reloads.',
  },
  'blocked-jobs': {
    tone: 'warning',
    title: 'Update waiting on active work',
    message:
      'Finish or cancel active work before updating. Active local work is never interrupted by forced reloads.',
  },
  'blocked-contexts': {
    tone: 'warning',
    title: 'Update waiting on other tabs',
    message:
      'Other contexts have not acknowledged the update. Close affected tabs safely. Active local work is never interrupted by forced reloads.',
  },
  'blocked-schema': {
    tone: 'danger',
    title: 'Update blocked by schema compatibility',
    message:
      'Update blocked: local database compatibility is not established. Active local work is never interrupted by forced reloads.',
  },
  'close-tabs': {
    tone: 'warning',
    title: 'Close tabs to activate update',
    message:
      'Save your work and close all VaultLens tabs to activate the staged update. Active local work is never interrupted by forced reloads.',
  },
};

export function UpdateNotice({ status }: UpdateNoticeProps) {
  const entry = UPDATE_META[status];
  return (
    <div role="status" className="vl-update-notice" data-update-status={status}>
      <UiBanner tone={entry.tone} title={entry.title} message={entry.message} />
    </div>
  );
}
