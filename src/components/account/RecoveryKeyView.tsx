import { useState } from 'react';
import { buildRecoveryFile, recoveryFileName } from '../../lib/identity/recovery';
import { Button } from '../Button';

export function downloadTextFile(fileName: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The 24 words in a numbered grid, with Copy and Download buttons. */
export function RecoveryKeyView({
  phrase,
  username,
  onSaved,
}: {
  phrase: string;
  username: string;
  /** Called after a successful copy or download. */
  onSaved?: (how: 'copied' | 'downloaded') => void;
}) {
  const [message, setMessage] = useState<string | null>(null);
  const words = phrase.split(' ');

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(phrase);
      setMessage('Copied. Paste it somewhere safe, such as a password manager, then clear your clipboard.');
      onSaved?.('copied');
    } catch {
      setMessage('This browser blocked copying. Use Download, or write the words down.');
    }
  };

  const download = () => {
    downloadTextFile(recoveryFileName(username), buildRecoveryFile(phrase, username));
    setMessage(`Downloaded ${recoveryFileName(username)}. Move it somewhere safe, such as a USB stick or password manager.`);
    onSaved?.('downloaded');
  };

  return (
    <div className="recovery">
      <ol className="recovery__words" aria-label="Your 24-word recovery key">
        {words.map((w, i) => (
          <li key={i}>
            <span className="recovery__n" aria-hidden="true">
              {i + 1}
            </span>
            <span className="recovery__word">{w}</span>
          </li>
        ))}
      </ol>
      <div className="form-actions">
        <Button onClick={download} variant="primary">
          Download recovery file
        </Button>
        <Button onClick={copy}>Copy words</Button>
      </div>
      {message && (
        <p className="field__status" role="status">
          {message}
        </p>
      )}
    </div>
  );
}
