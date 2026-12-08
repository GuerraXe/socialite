import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { cleanAppeal, LIMITS, reportReasonLabel } from '../../supabase/functions/_shared/rules.ts';
import { Button } from '../components/Button';
import { TextAreaField } from '../components/Field';
import { PageHeader } from '../components/PageHeader';
import { Panel } from '../components/Panel';
import { PagedList } from '../components/social/PagedList';
import { JoinPrompt } from '../components/social/JoinPrompt';
import { EmptyState, ErrorState, LoadingState } from '../components/States';
import { AccountError } from '../lib/account/api';
import { useAccount } from '../lib/account/AccountProvider';
import type { SafetyApi, Standing, StandingAction } from '../lib/safety/api';
import { actionLabel, APPEAL_STATUS_LABELS, dateTime, REPORT_STATUS_LABELS } from '../lib/safety/format';
import { useSafety } from '../lib/safety/SafetyProvider';
import { usePaged } from '../lib/social/usePaged';

/**
 * #/standing: your account standing. Whether you're suspended or banned and
 * why, every moderation decision about you (with an Appeal button where one is
 * allowed), and the reports you've sent. Never says which moderator decided.
 */
export function StandingPage() {
  const { state, reload } = useAccount();
  const safety = useSafety();
  return (
    <>
      <PageHeader title="Account standing" intro="Moderation decisions about your account, your appeals, and your reports." />
      {!safety ? (
        <ErrorState title="Not available">This copy of SociaLite is not connected to Supabase yet.</ErrorState>
      ) : state.status === 'loading' ? (
        <LoadingState label="Checking whether you're signed in…" />
      ) : state.status === 'error' ? (
        <ErrorState onRetry={reload}>{state.message}</ErrorState>
      ) : state.status !== 'ready' ? (
        <JoinPrompt action="see your account standing" />
      ) : (
        <StandingView safety={safety} />
      )}
    </>
  );
}

function StandingView({ safety }: { safety: SafetyApi }) {
  const { reload: reloadAccount } = useAccount();
  const [standing, setStanding] = useState<Standing | 'loading' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  const reports = usePaged('my-reports', (cursor) => safety.myReports(cursor));

  useEffect(() => {
    let live = true;
    setStanding('loading');
    safety.standing().then(
      (s) => live && setStanding(s),
      () => live && setStanding('error'),
    );
    return () => {
      live = false;
    };
  }, [safety, attempt]);

  const refresh = useCallback(() => {
    setAttempt((a) => a + 1);
    reloadAccount();
  }, [reloadAccount]);

  return (
    <div className="stack">
      {standing === 'loading' ? (
        <LoadingState label="Loading your account standing…" />
      ) : standing === 'error' ? (
        <ErrorState onRetry={() => setAttempt((a) => a + 1)}>Could not load your account standing.</ErrorState>
      ) : (
        <>
          <StatusPanel standing={standing} />
          <Panel title="Decisions about you">
            {standing.actions.length === 0 ? (
              <p className="muted">There are no moderation decisions about your account.</p>
            ) : (
              <ul className="plain decision-list">
                {standing.actions.map((a) => (
                  <Decision key={a.id} action={a} safety={safety} onAppealed={refresh} />
                ))}
              </ul>
            )}
          </Panel>
        </>
      )}

      <section className="stack" aria-labelledby="my-reports">
        <h2 id="my-reports" className="section-title">
          Your reports
        </h2>
        <p className="muted">
          What happened to the things you reported. Moderators' names and notes aren't shown, and the people you
          reported are never told who reported them.
        </p>
        <PagedList
          list={reports}
          label="Your reports"
          loadingLabel="Loading your reports…"
          empty={<EmptyState title="You haven't reported anything" />}
        >
          {(r) => (
            <li key={r.id} className="decision">
              <p className="decision__title">
                {r.target_type === 'profile' ? 'Profile' : r.target_type === 'post' ? 'Post' : 'Comment'} ·{' '}
                {reportReasonLabel(r.reason)}
                <span className={r.status === 'open' ? 'badge badge--neutral' : 'badge badge--success'}>
                  {REPORT_STATUS_LABELS[r.status]}
                </span>
              </p>
              {r.summary && <p className="decision__excerpt">{r.summary}</p>}
              <p className="muted">Sent {dateTime(r.created_at)}</p>
            </li>
          )}
        </PagedList>
      </section>
    </div>
  );
}

function StatusPanel({ standing }: { standing: Standing }) {
  if (standing.banned) {
    return (
      <div className="standing standing--bad" role="status">
        <p className="standing__title">Your account is banned</p>
        {standing.suspension_reason && <p>Reason: {standing.suspension_reason}</p>}
        <p>
          Your profile and posts are hidden and you can't post, comment, like, follow or message. You can still appeal
          below, or delete your account in <Link to="/settings">Settings</Link>.
        </p>
      </div>
    );
  }
  if (standing.suspended) {
    return (
      <div className="standing standing--bad" role="status">
        <p className="standing__title">
          Your account is suspended
          {standing.suspension_ends_at ? ` until ${dateTime(standing.suspension_ends_at)}` : ''}
        </p>
        {standing.suspension_reason && <p>Reason: {standing.suspension_reason}</p>}
        <p>
          Until then your profile and posts are hidden and you can't post, comment, like, follow or message. You can
          still read, appeal below, or delete your account. It ends by itself; you don't need to do anything.
        </p>
      </div>
    );
  }
  return (
    <div className="standing standing--good" role="status">
      <p className="standing__title">Your account is in good standing</p>
      <p>You can use everything on SociaLite.</p>
    </div>
  );
}

function Decision({ action, safety, onAppealed }: { action: StandingAction; safety: SafetyApi; onAppealed: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="decision">
      <p className="decision__title">
        {actionLabel(action.action)}
        {action.appeal && (
          <span className={action.appeal.status === 'denied' ? 'badge badge--neutral' : 'badge badge--success'}>
            {APPEAL_STATUS_LABELS[action.appeal.status]}
          </span>
        )}
      </p>
      <p className="muted">
        {dateTime(action.created_at)}
        {action.ends_at && action.action === 'suspend' ? ` · until ${dateTime(action.ends_at)}` : ''}
      </p>
      {action.reason && <p>Reason: {action.reason}</p>}
      {action.excerpt && <p className="decision__excerpt">“{action.excerpt}”</p>}
      {action.appeal?.decision_note && <p>Answer to your appeal: {action.appeal.decision_note}</p>}
      {action.appealable &&
        (open ? (
          <AppealForm action={action} safety={safety} onCancel={() => setOpen(false)} onDone={onAppealed} />
        ) : (
          <Button size="small" onClick={() => setOpen(true)}>
            Appeal this decision
          </Button>
        ))}
    </li>
  );
}

function AppealForm({
  action,
  safety,
  onCancel,
  onDone,
}: {
  action: StandingAction;
  safety: SafetyApi;
  onCancel: () => void;
  onDone: () => void;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const clean = cleanAppeal(text);
    if (!clean.ok) return setError(clean.error);
    setBusy(true);
    setError(undefined);
    try {
      await safety.appeal(action.id, clean.value!);
      onDone();
    } catch (err) {
      setError(err instanceof AccountError ? err.message : 'Could not send your appeal. Try again.');
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate aria-busy={busy} className="stack">
      <TextAreaField
        label={`Why should “${actionLabel(action.action)}” be changed?`}
        hint="A moderator who reads it will decide. You can appeal each decision once."
        maxChars={LIMITS.appeal}
        value={text}
        onChange={(e) => setText(e.target.value)}
        error={error}
        rows={4}
        disabled={busy}
        autoFocus
      />
      <div className="form-actions">
        <Button type="submit" variant="primary" size="small" disabled={busy}>
          {busy ? 'Sending…' : 'Send appeal'}
        </Button>
        <Button size="small" variant="ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
