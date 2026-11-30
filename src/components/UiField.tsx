import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type {
  ChangeEvent,
  InputHTMLAttributes,
  ReactNode,
  Ref,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from 'react';
import { UiButton, UiIcon } from './UiButton';
import './ui-controls.css';

interface SharedFieldProps {
  label: string;
  helperText?: string | undefined;
  error?: string | undefined;
  fieldClassName?: string | undefined;
}

interface FieldShellProps extends SharedFieldProps {
  id?: string | undefined;
  describedBy?: string | undefined;
  children: (controlA11y: {
    id: string;
    'aria-describedby': string | undefined;
    'aria-invalid': true | undefined;
  }) => ReactNode;
}

function UiFieldShell({
  id,
  label,
  helperText,
  error,
  describedBy,
  fieldClassName,
  children,
}: FieldShellProps) {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  const errorId = error ? `${controlId}-error` : undefined;
  const helperId = helperText ? `${controlId}-helper` : undefined;
  const mergedDescribedBy =
    [errorId, helperId, describedBy].filter(Boolean).join(' ') || undefined;

  const wrapperClass = fieldClassName
    ? `vl-field ${fieldClassName}`
    : 'vl-field';

  return (
    <div className={wrapperClass}>
      <label htmlFor={controlId} className="vl-field__label">
        {label}
      </label>
      {children({
        id: controlId,
        'aria-describedby': mergedDescribedBy,
        'aria-invalid': error ? true : undefined,
      })}
      {(error || helperText) ? (
        <div className="vl-field__footer">
          {error ? (
            <span id={errorId} className="vl-field__error">
              <UiIcon name="warning" size={14} />
              <span>{error}</span>
            </span>
          ) : null}
          {helperText ? (
            <span id={helperId} className="vl-field__helper">
              {helperText}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function mergeRefs<T>(...refs: Array<Ref<T> | undefined>): (node: T | null) => void {
  return (node: T | null) => {
    for (const ref of refs) {
      if (!ref) continue;
      if (typeof ref === 'function') {
        ref(node);
      } else {
        (ref as { current: T | null }).current = node;
      }
    }
  };
}

export interface UiTextInputProps
  extends SharedFieldProps,
    Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'aria-invalid'> {
  id?: string | undefined;
  ref?: Ref<HTMLInputElement> | undefined;
}

export function UiTextInput({
  id,
  label,
  helperText,
  error,
  fieldClassName,
  className,
  'aria-describedby': ariaDescribedBy,
  ref,
  ...rest
}: UiTextInputProps) {
  const controlClass = className
    ? `vl-field__control ${className}`
    : 'vl-field__control';

  return (
    <UiFieldShell
      id={id}
      label={label}
      helperText={helperText}
      error={error}
      describedBy={ariaDescribedBy}
      fieldClassName={fieldClassName}
    >
      {a11y => (
        <input
          {...rest}
          {...a11y}
          ref={ref}
          className={controlClass}
        />
      )}
    </UiFieldShell>
  );
}

export interface UiPasswordInputProps
  extends SharedFieldProps,
    Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'type' | 'aria-invalid'> {
  id?: string | undefined;
  ref?: Ref<HTMLInputElement> | undefined;
}

export function UiPasswordInput({
  id,
  label,
  helperText,
  error,
  fieldClassName,
  className,
  disabled = false,
  value,
  defaultValue,
  onChange,
  'aria-describedby': ariaDescribedBy,
  ref,
  ...rest
}: UiPasswordInputProps) {
  const [revealed, setRevealed] = useState(false);
  const [uncontrolledNonEmpty, setUncontrolledNonEmpty] = useState(
    defaultValue !== undefined && String(defaultValue).length > 0,
  );

  const hasValue =
    value !== undefined ? String(value).length > 0 : uncontrolledNonEmpty;

  useEffect(() => {
    if (disabled || !hasValue) {
      setRevealed(false);
    }
  }, [disabled, hasValue]);

  const effectiveRevealed = revealed && !disabled && hasValue;
  const controlClass = [
    'vl-field__control',
    'vl-field__control--with-trailing',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  function handlePasswordChange(event: ChangeEvent<HTMLInputElement>) {
    if (value === undefined) {
      const nextNonEmpty = event.target.value.length > 0;
      setUncontrolledNonEmpty(nextNonEmpty);
      if (!nextNonEmpty) {
        setRevealed(false);
      }
    }
    onChange?.(event);
  }

  return (
    <UiFieldShell
      id={id}
      label={label}
      helperText={helperText}
      error={error}
      describedBy={ariaDescribedBy}
      fieldClassName={fieldClassName}
    >
      {a11y => (
        <div className="vl-field__control-wrap">
          <input
            {...rest}
            {...a11y}
            ref={ref}
            type={effectiveRevealed ? 'text' : 'password'}
            disabled={disabled}
            {...(value !== undefined ? { value } : { defaultValue })}
            onChange={handlePasswordChange}
            className={controlClass}
          />
          <span className="vl-field__trailing">
            <UiButton
              variant="icon"
              icon={effectiveRevealed ? 'eye-off' : 'eye'}
              iconSize={18}
              aria-label={effectiveRevealed ? 'Hide password' : 'Show password'}
              aria-pressed={effectiveRevealed}
              disabled={disabled || !hasValue}
              className="vl-field__action-btn"
              onClick={() => {
                if (!disabled && hasValue) {
                  setRevealed(prev => !prev);
                }
              }}
            />
          </span>
        </div>
      )}
    </UiFieldShell>
  );
}

export interface UiSearchInputProps
  extends SharedFieldProps,
    Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'type' | 'aria-invalid'> {
  id?: string | undefined;
  shortcut?: string | undefined;
  onClear?: (() => void) | undefined;
  onValueChange?: ((value: string) => void) | undefined;
  ref?: Ref<HTMLInputElement> | undefined;
}

export function UiSearchInput({
  id,
  label,
  helperText,
  error,
  fieldClassName,
  className,
  shortcut,
  disabled = false,
  value,
  defaultValue,
  onChange,
  onClear,
  onValueChange,
  'aria-describedby': ariaDescribedBy,
  ref,
  ...rest
}: UiSearchInputProps) {
  const internalRef = useRef<HTMLInputElement | null>(null);
  const [uncontrolledValue, setUncontrolledValue] = useState(
    defaultValue !== undefined ? String(defaultValue) : '',
  );

  const currentValue = value !== undefined ? String(value) : uncontrolledValue;
  const hasValue = currentValue.length > 0;

  function handleChange(event: ChangeEvent<HTMLInputElement>) {
    if (value === undefined) {
      setUncontrolledValue(event.target.value);
    }
    onValueChange?.(event.target.value);
    onChange?.(event);
  }

  function handleClear() {
    if (onClear) {
      if (value === undefined) {
        setUncontrolledValue('');
        if (internalRef.current) {
          internalRef.current.value = '';
        }
      }
      onClear();
    } else if (onValueChange) {
      if (value === undefined) {
        setUncontrolledValue('');
        if (internalRef.current) {
          internalRef.current.value = '';
        }
      }
      onValueChange('');
    } else if (onChange && internalRef.current) {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )?.set;
      setter?.call(internalRef.current, '');
      internalRef.current.dispatchEvent(new Event('input', { bubbles: true }));
      if (value === undefined) {
        setUncontrolledValue('');
      }
    } else if (value === undefined) {
      setUncontrolledValue('');
      if (internalRef.current) {
        internalRef.current.value = '';
      }
    }
    internalRef.current?.focus();
  }

  const controlClass = [
    'vl-field__control',
    'vl-field__control--with-leading',
    'vl-field__control--with-trailing',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <UiFieldShell
      id={id}
      label={label}
      helperText={helperText}
      error={error}
      describedBy={ariaDescribedBy}
      fieldClassName={fieldClassName}
    >
      {a11y => (
        <div className="vl-field__control-wrap">
          <span className="vl-field__leading-icon" aria-hidden="true">
            <UiIcon name="search" size={18} />
          </span>
          <input
            {...rest}
            {...a11y}
            ref={mergeRefs(internalRef, ref)}
            type="search"
            disabled={disabled}
            {...(value !== undefined ? { value } : { defaultValue })}
            onChange={handleChange}
            className={controlClass}
          />
          <span className="vl-field__trailing">
            {hasValue && !disabled ? (
              <UiButton
                variant="icon"
                icon="close"
                iconSize={16}
                aria-label="Clear search"
                className="vl-field__action-btn"
                onClick={handleClear}
              />
            ) : shortcut ? (
              <kbd className="vl-field__shortcut" aria-hidden="true">
                {shortcut}
              </kbd>
            ) : null}
          </span>
        </div>
      )}
    </UiFieldShell>
  );
}

export interface UiSelectOption {
  value: string;
  label: string;
  disabled?: boolean | undefined;
}

export interface UiSelectProps
  extends SharedFieldProps,
    Omit<SelectHTMLAttributes<HTMLSelectElement>, 'id' | 'aria-invalid'> {
  id?: string | undefined;
  options?: readonly UiSelectOption[] | undefined;
  ref?: Ref<HTMLSelectElement> | undefined;
}

export function UiSelect({
  id,
  label,
  helperText,
  error,
  fieldClassName,
  className,
  options,
  children,
  'aria-describedby': ariaDescribedBy,
  ref,
  ...rest
}: UiSelectProps) {
  const controlClass = className
    ? `vl-field__control vl-select ${className}`
    : 'vl-field__control vl-select';

  return (
    <UiFieldShell
      id={id}
      label={label}
      helperText={helperText}
      error={error}
      describedBy={ariaDescribedBy}
      fieldClassName={fieldClassName}
    >
      {a11y => (
        <div className="vl-select-wrap">
          <select
            {...rest}
            {...a11y}
            ref={ref}
            className={controlClass}
          >
            {options
              ? options.map(opt => (
                  <option
                    key={opt.value}
                    value={opt.value}
                    disabled={opt.disabled}
                  >
                    {opt.label}
                  </option>
                ))
              : children}
          </select>
          <span className="vl-select__chevron" aria-hidden="true">
            <UiIcon name="chevron" direction="down" size={18} />
          </span>
        </div>
      )}
    </UiFieldShell>
  );
}

export interface UiTextareaProps
  extends SharedFieldProps,
    Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'id' | 'rows' | 'aria-invalid'> {
  id?: string | undefined;
  minRows?: number | undefined;
  maxHeight?: number | undefined;
  ref?: Ref<HTMLTextAreaElement> | undefined;
}

export function UiTextarea({
  id,
  label,
  helperText,
  error,
  fieldClassName,
  className,
  minRows = 2,
  maxHeight = 200,
  value,
  style,
  onChange,
  'aria-describedby': ariaDescribedBy,
  ref,
  ...rest
}: UiTextareaProps) {
  const internalRef = useRef<HTMLTextAreaElement | null>(null);

  function syncHeight(el: HTMLTextAreaElement | null) {
    if (!el) return;
    el.style.maxHeight = `${maxHeight}px`;
    if (el.scrollHeight > 0) {
      el.style.height = 'auto';
      el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
    }
  }

  useLayoutEffect(() => {
    syncHeight(internalRef.current);
  }, [value, minRows, maxHeight]);

  function handleChange(event: ChangeEvent<HTMLTextAreaElement>) {
    syncHeight(event.currentTarget);
    onChange?.(event);
  }

  const controlClass = className
    ? `vl-field__control vl-textarea ${className}`
    : 'vl-field__control vl-textarea';

  return (
    <UiFieldShell
      id={id}
      label={label}
      helperText={helperText}
      error={error}
      describedBy={ariaDescribedBy}
      fieldClassName={fieldClassName}
    >
      {a11y => (
        <textarea
          {...rest}
          {...a11y}
          ref={mergeRefs(internalRef, ref)}
          rows={minRows}
          {...(value !== undefined ? { value } : {})}
          onChange={handleChange}
          style={{ maxHeight: `${maxHeight}px`, ...style }}
          className={controlClass}
        />
      )}
    </UiFieldShell>
  );
}
