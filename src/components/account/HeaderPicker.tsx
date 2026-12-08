import { useEffect, useId, useState } from 'react';
import { useAccount } from '../../lib/account/AccountProvider';
import { avatarFileProblem } from '../../lib/identity/avatar';

/**
 * Chooses an optional header image (a wide banner across the top of the
 * profile) and previews it. Processed (cropped to 3:1, shrunk, metadata
 * removed) only when the form is saved.
 */
export function HeaderPicker({
  file,
  onChange,
  currentPath = null,
  disabled,
}: {
  file: File | null;
  onChange: (file: File | null) => void;
  currentPath?: string | null;
  disabled?: boolean;
}) {
  const id = useId();
  const { api } = useAccount();
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);

  useEffect(() => {
    if (!file) return setPreview(null);
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const shown = preview ?? (currentPath && api ? api.headerUrl(currentPath) : null);

  return (
    <div className="field header-picker">
      <span className="field__label" id={`${id}-label`}>
        Header image <span className="muted">(optional)</span>
      </span>
      <div className="header-picker__preview">{shown && <img src={shown} alt="" />}</div>
      <div className="avatar-picker__controls">
        <label className="button button--secondary button--small" htmlFor={id}>
          {file || currentPath ? 'Choose a different header' : 'Choose a header image'}
        </label>
        <input
          id={id}
          className="visually-hidden"
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif"
          aria-labelledby={`${id}-label`}
          disabled={disabled}
          onChange={(e) => {
            const chosen = e.target.files?.[0] ?? null;
            e.target.value = '';
            if (!chosen) return;
            const problem = avatarFileProblem(chosen);
            setError(problem);
            if (!problem) onChange(chosen);
          }}
        />
        {file && (
          <button type="button" className="button button--ghost button--small" onClick={() => onChange(null)} disabled={disabled}>
            Don't use this header
          </button>
        )}
        <span className="field__hint">A wide banner, cropped to 3 × 1. Location and camera details are removed before upload.</span>
      </div>
      {error && (
        <span className="field__error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
