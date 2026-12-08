import { useEffect, useId, useState } from 'react';
import { avatarFileProblem } from '../../lib/identity/avatar';
import { Avatar } from './Avatar';

/**
 * Lets someone choose a picture and shows a preview. The file is only
 * processed (cropped, shrunk, metadata removed) when the form is saved.
 */
export function AvatarPicker({
  file,
  onChange,
  name,
  currentPath = null,
  disabled,
}: {
  file: File | null;
  onChange: (file: File | null) => void;
  name: string;
  currentPath?: string | null;
  disabled?: boolean;
}) {
  const id = useId();
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);

  useEffect(() => {
    if (!file) return setPreview(null);
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return (
    <div className="field avatar-picker">
      <span className="field__label" id={`${id}-label`}>
        Profile picture <span className="muted">(optional)</span>
      </span>
      <div className="avatar-picker__row">
        <Avatar path={currentPath} name={name || '?'} src={preview} size={72} />
        <div className="avatar-picker__controls">
          <label className="button button--secondary button--small" htmlFor={id}>
            {file || currentPath ? 'Choose a different picture' : 'Choose a picture'}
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
              Don't use this picture
            </button>
          )}
          <span className="field__hint">Cropped to a square. Location and camera details are removed before upload.</span>
        </div>
      </div>
      {error && (
        <span className="field__error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
