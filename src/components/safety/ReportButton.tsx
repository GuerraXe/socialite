import { useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { cleanReportDetails, LIMITS, REPORT_REASONS, type ReportReason } from '../../../supabase/functions/_shared/rules.ts';
import { AccountError } from '../../lib/account/api';
import { useAccount } from '../../lib/account/AccountProvider';
import type { ReportTarget } from '../../lib/safety/api';
import { useSafety } from '../../lib/safety/SafetyProvider';
import { Button } from '../Button';
import { TextAreaField } from '../Field';

const NOUN: Record<ReportTarget, string> = { post: 'post', comment: 'comment', profile: 'profile' };

/**
 * "Report" for a post, comment or profile: opens a short form in place
 * (reason + optional details). Shown only to signed-in members looking at
 * someone else's content. The database checks all of that again, so this is a
 * convenience, not the protection.
 */
export function ReportButton({
  target,
  id,
  ownerId,
  look = 'link',
}: {
  target: ReportTarget;
  id: string;
  /** Who wrote it: you can't report your own content. */
  ownerId: string;
  look?: 'link' | 'button';
}) {
  const { state } = useAccount();
  const safety = useSafety();
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<'new' | 'again' | null>(null);

  if (!safety || state.status !== 'ready' || state.userId === ownerId) return null;

  if (done) {
    return (
      <p className="report-done" role="status">
        {done === 'new' ? 'Thanks, your report was sent to the moderators.' : 'You already reported this. The moderators will look at it.'}{' '}
        <Link to="/standing#my-reports">See your reports</Link>
      </p>
    );
  }
  if (open) {
    return <ReportForm target={target} id={id} onCancel={() => setOpen(false)} onDone={(again) => setDone(again ? 'again' : 'new')} />;
  }
  return look === 'link' ? (
    <button type="button" className="link-button" onClick={() => setOpen(true)}>
      Report
    </button>
  ) : (
    <Button size="small" variant="ghost" onClick={() => setOpen(true)}>
      Report
    </Button>
  );
}

function ReportForm({
  target,
  id,
  onCancel,
  onDone,
}: {
  target: ReportTarget;
  id: string;
  onCancel: () => void;
  onDone: (alreadyReported: boolean) => void;
}) {
  const safety = useSafety()!;
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [details, setDetails] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [detailsError, setDetailsError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const legendId = useId();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!reason) return setError('Choose what is wrong.');
    const clean = cleanReportDetails(details);
    if (!clean.ok) return setDetailsError(clean.error);
    setBusy(true);
    setError(null);
    setDetailsError(undefined);
    try {
      const r = await safety.report(target, id, reason, clean.value ?? null);
      onDone(r.already_reported);
    } catch (err) {
      setError(err instanceof AccountError ? err.message : 'Could not send the report. Try again.');
      setBusy(false);
    }
  };

  return (
    <form className="report-form" onSubmit={submit} noValidate aria-busy={busy}>
      <fieldset className="choice-list" aria-describedby={`${legendId}-hint`}>
        <legend className="field__label" id={legendId}>
          Report this {NOUN[target]}
        </legend>
        <p className="field__hint" id={`${legendId}-hint`}>
          Moderators will see the {NOUN[target]} and your reason. The person you report is never told who reported them.
        </p>
        {REPORT_REASONS.map((r) => (
          <label key={r.value} className="choice">
            <input
              type="radio"
              name={`${legendId}-reason`}
              value={r.value}
              checked={reason === r.value}
              onChange={() => setReason(r.value)}
              disabled={busy}
            />
            <span>
              <span className="choice__label">{r.label}</span>
              <span className="choice__hint">{r.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <TextAreaField
        label="Anything else the moderators should know? (optional)"
        maxChars={LIMITS.reportDetails}
        value={details}
        onChange={(e) => setDetails(e.target.value)}
        error={detailsError}
        rows={3}
        disabled={busy}
      />
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
      <div className="form-actions">
        <Button type="submit" variant="primary" size="small" disabled={busy}>
          {busy ? 'Sending…' : 'Send report'}
        </Button>
        <Button size="small" variant="ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
