import { useId, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
import { IMAGE_LIMITS } from '../core/knowledge/attachment-policy';
import type { ImageMime } from '../core/knowledge/attachment-policy';
import { UiIcon } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiChip, UiStatusPill } from './UiStatus';
import './attachments.css';

export interface AttachmentPickerProps {
  disabled: boolean;
  onSelect: (file: File, mime: ImageMime) => void;
  onClear?: (() => void) | undefined;
}

export function formatAttachmentBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.trunc(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function validateImageCandidate(
  file: File,
): { ok: true; mime: ImageMime } | { ok: false; message: string } {
  if (!file.name || file.name.length > 256) {
    return {
      ok: false,
      message: 'Filename must be between 1 and 256 characters.',
    };
  }
  if (file.size < 1 || file.size > IMAGE_LIMITS.bytes) {
    return {
      ok: false,
      message: `Unsupported file size: choose a local image between 1 B and ${formatAttachmentBytes(IMAGE_LIMITS.bytes)}.`,
    };
  }
  const dot = file.name.lastIndexOf('.');
  const ext = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : '';
  const expectedMime: ImageMime | null =
    ext === 'jpg' || ext === 'jpeg'
      ? 'image/jpeg'
      : ext === 'png'
        ? 'image/png'
        : null;

  if (
    !expectedMime ||
    (file.type !== '' &&
      file.type !== 'image/jpeg' &&
      file.type !== 'image/png') ||
    (file.type !== '' && file.type !== expectedMime)
  ) {
    return {
      ok: false,
      message: 'Choose a JPEG (.jpg, .jpeg) or PNG (.png) image with matching MIME type.',
    };
  }
  return { ok: true, mime: expectedMime };
}

/** Host owns authorization, normalization, object URLs, and operation cancellation. */
export function AttachmentPicker({
  disabled,
  onSelect,
  onClear,
}: AttachmentPickerProps) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [selected, setSelected] = useState<{ file: File; mime: ImageMime } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  function resetInput() {
    if (inputRef.current) {
      inputRef.current.value = '';
    }
  }

  function processCandidate(file: File | undefined) {
    resetInput();
    if (!file || disabled) return;
    const check = validateImageCandidate(file);
    if (!check.ok) {
      setSelected(null);
      setError(check.message);
      return;
    }
    setError(null);
    setSelected({ file, mime: check.mime });
    onSelect(file, check.mime);
  }

  function handleBrowse(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    processCandidate(file);
  }

  function handleDragEnter(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (!disabled) setDragOver(true);
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
    }
    if (!disabled) setDragOver(true);
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (
      event.relatedTarget instanceof Node &&
      event.currentTarget.contains(event.relatedTarget)
    ) {
      return;
    }
    setDragOver(false);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    setDragOver(false);
    if (disabled) return;
    processCandidate(event.dataTransfer?.files?.[0]);
  }

  function handleRemove() {
    setSelected(null);
    setError(null);
    resetInput();
    onClear?.();
  }

  const dropzoneClass = [
    'vl-card',
    'vl-attach-dropzone',
    disabled ? 'vl-attach-dropzone--disabled' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className="vl-attach-picker">
      <div
        className={dropzoneClass}
        data-drag-over={dragOver ? 'true' : 'false'}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onClick={event => {
          if (disabled) return;
          const target = event.target;
          if (
            target instanceof HTMLElement &&
            (target.closest('label') || target.closest('input') || target.closest('button'))
          ) {
            return;
          }
          inputRef.current?.click();
        }}
      >
        <div className="vl-attach-dropzone__header">
          <span className="vl-attach-dropzone__icon" aria-hidden="true">
            <UiIcon name="document" size={24} />
          </span>
          <div className="vl-attach-dropzone__copy">
            <p className="vl-attach-dropzone__title">
              Import local file — stays on this device
            </p>
            <p className="vl-attach-dropzone__formats vl-tabular">
              Drag &amp; drop or choose a file · Accepted formats: .jpg, .jpeg, .png · up to{' '}
              {formatAttachmentBytes(IMAGE_LIMITS.bytes)}
            </p>
          </div>
        </div>
        <div className="vl-attach-dropzone__control">
          <label
            htmlFor={inputId}
            className="vl-btn vl-btn--secondary vl-attach-dropzone__label"
          >
            <UiIcon name="plus" size={16} />
            <span>Local image</span>
          </label>
          <input
            ref={inputRef}
            id={inputId}
            className="vl-attach-dropzone__input"
            type="file"
            accept=".jpg,.jpeg,.png,image/jpeg,image/png"
            disabled={disabled}
            onChange={handleBrowse}
          />
        </div>
      </div>

      {selected ? (
        <div className="vl-attach-selection vl-tabular">
          <UiChip
            icon="document"
            label={selected.file.name}
            locator={formatAttachmentBytes(selected.file.size)}
            disabled={disabled}
            onRemove={handleRemove}
            removeLabel={`Remove ${selected.file.name}`}
          />
          <UiStatusPill label={selected.mime} tone="privacy" icon="document" />
        </div>
      ) : null}

      {error ? <UiBanner tone="danger" message={error} /> : null}
    </div>
  );
}
