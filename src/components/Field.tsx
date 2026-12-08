import { useId, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from 'react';

interface TextAreaFieldProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'id'> {
  label: string;
  hint?: ReactNode;
  error?: string;
  /** Shows a live character counter against this limit. */
  maxChars?: number;
  value: string;
}

/** Labelled textarea with hint, error and character counter wired for screen readers. */
export function TextAreaField({ label, hint, error, maxChars, value, ...rest }: TextAreaFieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const counterId = `${id}-counter`;
  const over = maxChars !== undefined && value.length > maxChars;
  const describedBy = [hint && hintId, error && errorId, maxChars !== undefined && counterId].filter(Boolean).join(' ');

  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      {hint && (
        <span className="field__hint" id={hintId}>
          {hint}
        </span>
      )}
      <textarea
        id={id}
        className="textarea"
        value={value}
        aria-invalid={error || over ? true : undefined}
        aria-describedby={describedBy || undefined}
        {...rest}
      />
      <div className="field__footer">
        {error && (
          <span className="field__error" id={errorId}>
            {error}
          </span>
        )}
        {maxChars !== undefined && (
          <span id={counterId} className={over ? 'field__counter field__counter--over' : 'field__counter'} aria-live="polite">
            {value.length.toLocaleString('en-US')} / {maxChars.toLocaleString('en-US')}
            {over && <span className="visually-hidden"> — too long</span>}
          </span>
        )}
      </div>
    </div>
  );
}

interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> {
  label: string;
  hint?: ReactNode;
  error?: string;
  /** A live status line under the field (e.g. "Available."), announced to screen readers. */
  status?: ReactNode;
  prefix?: string;
}

/** Labelled single-line input with hint, error and status wired for screen readers. */
export function TextField({ label, hint, error, status, prefix, ...rest }: TextFieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const statusId = `${id}-status`;
  const describedBy = [hint && hintId, error ? errorId : status && statusId].filter(Boolean).join(' ');
  const input = (
    <input
      id={id}
      className="input"
      aria-invalid={error ? true : undefined}
      aria-describedby={describedBy || undefined}
      {...rest}
    />
  );
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      {hint && (
        <span className="field__hint" id={hintId}>
          {hint}
        </span>
      )}
      {prefix ? (
        <div className="input-group">
          <span className="input-group__prefix" aria-hidden="true">
            {prefix}
          </span>
          {input}
        </div>
      ) : (
        input
      )}
      <div className="field__footer" aria-live="polite">
        {error ? (
          <span className="field__error" id={errorId}>
            {error}
          </span>
        ) : (
          status && (
            <span className="field__status" id={statusId}>
              {status}
            </span>
          )
        )}
      </div>
    </div>
  );
}
