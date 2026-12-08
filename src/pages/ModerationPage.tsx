/**
 * The moderation tools, for moderators and admins:
 *
 *   #/moderation                 reports waiting for review (and past ones)
 *   #/moderation/appeals         appeals against decisions
 *   #/moderation/members         look up a member
 *   #/moderation/history         every decision, newest first
 *   #/moderation/team            who is on the team (admins add and remove moderators)
 *   #/moderation/reports/:id     one report, with the content as it is now
 *   #/moderation/u/:username     one member as staff see them
 *
 * Hiding this page from members is only tidiness. Every list and button here
 * calls a database function that checks the caller's role itself, and refuses
 * everyone else with "not_allowed" (proven in src/test/db/moderation.db.test.ts).
 */
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { cleanModReason, LIMITS, normalizeUsername, reportReasonLabel } from '../../supabase/functions/_shared/rules.ts';
import { Button, ButtonLink } from '../components/Button';
import { TextAreaField, TextField } from '../components/Field';
import { PageHeader } from '../components/PageHeader';
import { Panel } from '../components/Panel';
import { JoinPrompt } from '../components/social/JoinPrompt';
import { LinkTabs } from '../components/social/LinkTabs';
import { PagedList } from '../components/social/PagedList';
import { EmptyState, ErrorState, LoadingState } from '../components/States';
import { AccountError, type StaffRole } from '../lib/account/api';
import { useAccount } from '../lib/account/AccountProvider';
import type {
  AppealStatus,
  ModAction,
  ModAppeal,
  ModMember,
  ModReport,
  ModReportDetail,
  ProfileField,
  ReportStatus,
  SafetyApi,
  StaffMember,
} from '../lib/safety/api';
import { actionLabel, APPEAL_STATUS_LABELS, dateTime, modName, REPORT_STATUS_LABELS } from '../lib/safety/format';
import { useSafety } from '../lib/safety/SafetyProvider';
import { usePaged } from '../lib/social/usePaged';

const failText = (err: unknown, fallback: string) => (err instanceof AccountError ? err.message : fallback);

type Tab = 'reports' | 'appeals' | 'members' | 'history' | 'team';
const TABS: { id: Tab; to: string; label: string }[] = [
  { id: 'reports', to: '/moderation', label: 'Reports' },
  { id: 'appeals', to: '/moderation/appeals', label: 'Appeals' },
  { id: 'members', to: '/moderation/members', label: 'Members' },
  { id: 'history', to: '/moderation/history', label: 'History' },
  { id: 'team', to: '/moderation/team', label: 'Team' },
];

/** Shows `children` only to signed-in staff. The database checks again on every call. */
function StaffGate({ title, children }: { title: string; children: (safety: SafetyApi, role: StaffRole, userId: string) => ReactNode }) {
  const { state, reload } = useAccount();
  const safety = useSafety();
  let body: ReactNode;
  if (!safety) body = <ErrorState title="Not available">This copy of SociaLite is not connected to Supabase yet.</ErrorState>;
  else if (state.status === 'loading') body = <LoadingState label="Checking whether you're signed in…" />;
  else if (state.status === 'error') body = <ErrorState onRetry={reload}>{state.message}</ErrorState>;
  else if (state.status !== 'ready') body = <JoinPrompt action="continue" />;
  else if (!state.account.staff_role || state.account.suspended) {
    body = (
      <EmptyState title="This page is for moderators" action={<ButtonLink to="/">Back to Home</ButtonLink>}>
        To report something, use the Report button on the post, comment or profile.
      </EmptyState>
    );
  } else body = children(safety, state.account.staff_role, state.userId);
  return (
    <>
      <PageHeader title={title} />
      {body}
    </>
  );
}

export function ModerationPage({ tab }: { tab: Tab }) {
  return (
    <StaffGate title="Moderation">
      {(safety, role, userId) => (
        <div className="stack">
          <LinkTabs label="Moderation sections" tabs={TABS} current={tab} />
          {tab === 'reports' && <ReportsTab safety={safety} />}
          {tab === 'appeals' && <AppealsTab safety={safety} role={role} />}
          {tab === 'members' && <MembersTab />}
          {tab === 'history' && <HistoryTab safety={safety} />}
          {tab === 'team' && <TeamTab safety={safety} role={role} userId={userId} />}
        </div>
      )}
    </StaffGate>
  );
}

// ---------------------------------------------------------------------------
// Small shared pieces
// ---------------------------------------------------------------------------

function StatusFilter<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className="filter-row" role="group" aria-label={label}>
      {options.map((o) => (
        <Button
          key={o.value}
          size="small"
          variant={o.value === value ? 'primary' : 'ghost'}
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </Button>
      ))}
    </div>
  );
}

/**
 * A decision that needs a written reason (shown to the member and kept in the
 * history). Starts as one button; opens a short form.
 */
function ReasonAction({
  label,
  confirmLabel,
  danger,
  hint,
  withDays,
  optionalReason,
  onSubmit,
}: {
  label: string;
  confirmLabel?: string;
  danger?: boolean;
  hint?: string;
  /** Also asks for a number of days (suspensions). */
  withDays?: boolean;
  /** Dismissing a report: a note is optional. */
  optionalReason?: boolean;
  onSubmit: (reason: string | null, days: number) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [days, setDays] = useState('7');
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  if (!open) {
    return (
      <Button size="small" className={danger ? 'button--danger' : undefined} onClick={() => setOpen(true)}>
        {label}
      </Button>
    );
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    let clean: string | null = null;
    if (reason.trim() || !optionalReason) {
      const c = cleanModReason(reason);
      if (!c.ok) return setError(c.error);
      clean = c.value!;
    }
    const n = Number(days);
    if (withDays && (!Number.isInteger(n) || n < 1 || n > LIMITS.suspensionDaysMax)) {
      return setError(`Choose between 1 and ${LIMITS.suspensionDaysMax} days.`);
    }
    setBusy(true);
    setError(undefined);
    try {
      await onSubmit(clean, n);
      setOpen(false);
      setReason('');
    } catch (err) {
      setError(failText(err, 'That did not work. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="reason-form" onSubmit={submit} noValidate aria-busy={busy}>
      {withDays && (
        <TextField
          label="For how many days?"
          hint={`1 to ${LIMITS.suspensionDaysMax}. It ends by itself.`}
          type="number"
          min={1}
          max={LIMITS.suspensionDaysMax}
          value={days}
          onChange={(e) => setDays(e.target.value)}
          disabled={busy}
        />
      )}
      <TextAreaField
        label={optionalReason ? `${label}: note (optional)` : `${label}: reason`}
        hint={hint ?? 'The member sees this reason. It is also kept in the moderation history.'}
        maxChars={LIMITS.modReason}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        error={error}
        rows={2}
        disabled={busy}
        autoFocus
      />
      <div className="form-actions">
        <Button type="submit" size="small" variant="primary" className={danger ? 'button--danger' : undefined} disabled={busy}>
          {busy ? 'Working…' : (confirmLabel ?? label)}
        </Button>
        <Button size="small" variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function HistoryList({ items, empty = 'No decisions yet.' }: { items: ModAction[]; empty?: string }) {
  if (!items.length) return <p className="muted">{empty}</p>;
  return (
    <ul className="plain decision-list">
      {items.map((a) => (
        <HistoryEntry key={a.id} a={a} />
      ))}
    </ul>
  );
}

function HistoryEntry({ a }: { a: ModAction }) {
  const who = a.target?.username ?? a.target_username;
  return (
    <li className="decision">
      <p className="decision__title">
        {actionLabel(a.action)}
        {who && (
          <>
            {' · '}
            <Link to={`/moderation/u/${who}`}>@{who}</Link>
          </>
        )}
      </p>
      <p className="muted">
        {dateTime(a.created_at)} · {a.actor ? `by ${modName(a.actor)}` : 'automatic'}
        {a.ends_at && a.action === 'suspend' ? ` · until ${dateTime(a.ends_at)}` : ''}
        {a.details && Array.isArray(a.details.fields) ? ` · ${(a.details.fields as string[]).join(', ')}` : ''}
        {a.details && typeof a.details.role === 'string' ? ` · ${a.details.role}` : ''}
      </p>
      {a.reason && <p>{a.reason}</p>}
      {a.report_id && <Link to={`/moderation/reports/${a.report_id}`}>Open the report</Link>}
    </li>
  );
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

const REPORT_FILTERS: { value: ReportStatus; label: string }[] = [
  { value: 'open', label: 'Open' },
  { value: 'actioned', label: 'Action taken' },
  { value: 'dismissed', label: 'Dismissed' },
  { value: 'closed', label: 'Closed' },
];

function reportSummary(r: ModReport): string {
  const s = r.snapshot ?? {};
  if (r.target_type === 'profile') return `Profile of @${String(s.username ?? r.owner?.username ?? '?')}`;
  const body = String(s.body ?? '').slice(0, 160);
  return `${r.target_type === 'post' ? 'Post' : 'Comment'} by @${String(s.author_username ?? r.owner?.username ?? '?')}${body ? `: “${body}”` : ''}`;
}

function ReportsTab({ safety }: { safety: SafetyApi }) {
  const [status, setStatus] = useState<ReportStatus>('open');
  const list = usePaged(`mod-reports:${status}`, (cursor) => safety.modReports(status, cursor));
  return (
    <div className="stack">
      <StatusFilter label="Which reports" value={status} options={REPORT_FILTERS} onChange={setStatus} />
      <PagedList
        list={list}
        label="Reports"
        loadingLabel="Loading reports…"
        empty={<EmptyState title={status === 'open' ? 'No reports waiting' : 'No reports here'} />}
      >
        {(r) => (
          <li key={r.id} className="decision">
            <p className="decision__title">
              <Link to={`/moderation/reports/${r.id}`}>{reportSummary(r)}</Link>
            </p>
            <p className="muted">
              {reportReasonLabel(r.reason)} · {dateTime(r.created_at)} · reported by {modName(r.reporter)}
              {r.open_on_target > 1 ? ` · ${r.open_on_target} open reports about this` : ''}
            </p>
            {r.details && <p className="decision__excerpt">{r.details}</p>}
          </li>
        )}
      </PagedList>
    </div>
  );
}

export function ModReportPage() {
  const { reportId = '' } = useParams();
  return <StaffGate title="Report">{(safety, role, userId) => <ReportDetail safety={safety} role={role} userId={userId} id={reportId} />}</StaffGate>;
}

function ReportDetail({ safety, role, userId, id }: { safety: SafetyApi; role: StaffRole; userId: string; id: string }) {
  const [report, setReport] = useState<ModReportDetail | null | 'loading' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt((a) => a + 1), []);

  useEffect(() => {
    let live = true;
    safety.modReport(id).then(
      (r) => live && setReport(r),
      () => live && setReport('error'),
    );
    return () => {
      live = false;
    };
  }, [safety, id, attempt]);

  if (report === 'loading') return <LoadingState label="Loading the report…" />;
  if (report === 'error') return <ErrorState onRetry={reload}>Could not load the report.</ErrorState>;
  if (!report) return <EmptyState title="This report doesn't exist" action={<ButtonLink to="/moderation">All reports</ButtonLink>} />;

  const s = report.snapshot ?? {};
  const cur = report.current;
  const owner = report.owner;
  const aboutMe = owner?.id === userId;
  const ownerIsStaff = !!owner?.role;
  const canAct = !aboutMe && !(ownerIsStaff && (role === 'moderator' || owner?.role === 'admin'));
  const open = report.status === 'open';

  return (
    <div className="stack">
      <p>
        <Link to="/moderation">← All reports</Link>
      </p>
      <Panel title="The report">
        <dl className="rows">
          <div>
            <dt>Reason</dt>
            <dd>{reportReasonLabel(report.reason)}</dd>
          </div>
          <div>
            <dt>Status</dt>
            <dd>{REPORT_STATUS_LABELS[report.status]}</dd>
          </div>
          <div>
            <dt>Reported</dt>
            <dd>
              {dateTime(report.created_at)} by {modName(report.reporter)}
            </dd>
          </div>
          {report.open_on_target > 1 && (
            <div>
              <dt>Other reports</dt>
              <dd>{report.open_on_target} open reports about the same thing</dd>
            </div>
          )}
          {report.resolved_at && (
            <div>
              <dt>Closed</dt>
              <dd>
                {dateTime(report.resolved_at)} by {modName(report.resolved_by)}
                {report.resolution_note ? ` — ${report.resolution_note}` : ''}
              </dd>
            </div>
          )}
        </dl>
        {report.details && <p className="decision__excerpt">“{report.details}”</p>}
      </Panel>

      <Panel title={report.target_type === 'profile' ? 'The profile' : `The ${report.target_type}`}>
        <p className="muted">
          {owner?.username ? (
            <>
              Owner: <Link to={`/moderation/u/${owner.username}`}>@{owner.username}</Link>
              {owner.banned ? ' (banned)' : owner.suspended ? ' (suspended)' : ''}
              {owner.role ? ` (${owner.role})` : ''}
            </>
          ) : (
            'The owner deleted their account.'
          )}
        </p>
        <h3 className="section-title">When it was reported</h3>
        {report.snapshot ? (
          report.target_type === 'profile' ? (
            <dl className="rows">
              <div>
                <dt>Username</dt>
                <dd>@{String(s.username ?? '')}</dd>
              </div>
              <div>
                <dt>Name</dt>
                <dd>{String(s.display_name ?? '—')}</dd>
              </div>
              <div>
                <dt>Bio</dt>
                <dd>{String(s.bio ?? '—')}</dd>
              </div>
            </dl>
          ) : (
            <p className="decision__excerpt">{String(s.body ?? '') || '(no words, photos or video only)'}</p>
          )
        ) : (
          <p className="muted">The copy was erased when the owner deleted their account.</p>
        )}
        <h3 className="section-title">Now</h3>
        {!cur.exists ? (
          <p className="muted">It no longer exists.</p>
        ) : report.target_type === 'profile' ? (
          <dl className="rows">
            <div>
              <dt>Name</dt>
              <dd>{cur.display_name ?? '—'}</dd>
            </div>
            <div>
              <dt>Bio</dt>
              <dd>{cur.bio ?? '—'}</dd>
            </div>
            <div>
              <dt>Pictures</dt>
              <dd>
                {cur.avatar_path ? 'profile picture' : 'no profile picture'}, {cur.header_path ? 'header image' : 'no header image'}
              </dd>
            </div>
          </dl>
        ) : (
          <>
            <p>
              {cur.removed
                ? `Removed by a moderator${cur.removal_reason ? `: ${cur.removal_reason}` : ''}.`
                : cur.deleted
                  ? 'Deleted by its author.'
                  : 'Still visible.'}
            </p>
            {cur.body && <p className="decision__excerpt">{cur.body}</p>}
            {cur.media && cur.media.length > 0 && <p className="muted">{cur.media.length} photo(s) or video attached.</p>}
            {cur.post_id && !cur.removed && !cur.deleted && <Link to={`/p/${cur.post_id}`}>Open the post</Link>}
          </>
        )}
      </Panel>

      <Panel title="Decide">
        {aboutMe ? (
          <p>This report is about you, so another moderator has to decide it.</p>
        ) : !canAct ? (
          <p>The owner is on the moderation team. {role === 'moderator' ? 'Only an admin can act on moderators.' : 'Admins can’t act on other admins.'}</p>
        ) : null}
        <div className="decide-grid">
          {canAct && cur.exists && report.target_type === 'post' && !cur.deleted && !cur.removed && (
            <ReasonAction
              label="Remove post"
              danger
              hint="The post is hidden and its photos and video are erased for good. The member sees this reason and can appeal."
              onSubmit={async (reason) => {
                await safety.removePost(report.target_id, reason!, report.id);
                reload();
              }}
            />
          )}
          {canAct && cur.exists && report.target_type === 'post' && cur.removed && (
            <ReasonAction
              label="Restore post"
              hint="Its words come back. Removed photos and video are gone for good."
              onSubmit={async (reason) => {
                await safety.restorePost(report.target_id, reason!);
                reload();
              }}
            />
          )}
          {canAct && cur.exists && report.target_type === 'comment' && !cur.deleted && !cur.removed && (
            <ReasonAction
              label="Remove comment"
              danger
              hint="The comment and its replies are hidden. The member sees this reason and can appeal."
              onSubmit={async (reason) => {
                await safety.removeComment(report.target_id, reason!, report.id);
                reload();
              }}
            />
          )}
          {canAct && cur.exists && report.target_type === 'comment' && cur.removed && (
            <ReasonAction
              label="Restore comment"
              onSubmit={async (reason) => {
                await safety.restoreComment(report.target_id, reason!);
                reload();
              }}
            />
          )}
          {canAct && cur.exists && report.target_type === 'profile' && owner && (
            <ClearProfile
              onSubmit={async (fields, reason) => {
                await safety.clearProfile(owner.id, fields, reason, report.id);
                reload();
              }}
            />
          )}
          {canAct && owner && !owner.banned && (
            <ReasonAction
              label={`Suspend @${owner.username}`}
              withDays
              danger
              hint="They can still sign in, read, appeal and delete their account, but not post, comment, like, follow or message. Their profile and posts are hidden until it ends."
              onSubmit={async (reason, days) => {
                await safety.suspend(owner.id, days, reason!, open ? report.id : null);
                reload();
              }}
            />
          )}
          {canAct && owner && !owner.banned && role === 'admin' && (
            <ReasonAction
              label={`Ban @${owner.username}`}
              danger
              hint="Like a suspension with no end. Only admins can ban or lift a ban."
              onSubmit={async (reason) => {
                await safety.ban(owner.id, reason!, open ? report.id : null);
                reload();
              }}
            />
          )}
          {open && !aboutMe && (
            <>
              <ReasonAction
                label="Dismiss report"
                optionalReason
                hint="Nothing breaks the rules. The reporter sees “No action needed”, not your note."
                onSubmit={async (note) => {
                  await safety.resolveReport(report.id, 'dismissed', note);
                  reload();
                }}
              />
              <ReasonAction
                label="Mark as handled"
                optionalReason
                hint="You dealt with it another way. The reporter sees “Action taken”."
                onSubmit={async (note) => {
                  await safety.resolveReport(report.id, 'actioned', note);
                  reload();
                }}
              />
            </>
          )}
        </div>
      </Panel>

      <Panel title="The owner's history">
        <HistoryList items={report.owner_history} empty="No earlier decisions about this member." />
      </Panel>
    </div>
  );
}

const PROFILE_FIELDS: { value: ProfileField; label: string }[] = [
  { value: 'display_name', label: 'Display name' },
  { value: 'bio', label: 'Bio' },
  { value: 'avatar', label: 'Profile picture (erased)' },
  { value: 'header', label: 'Header image (erased)' },
];

function ClearProfile({ onSubmit }: { onSubmit: (fields: ProfileField[], reason: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [fields, setFields] = useState<ProfileField[]>([]);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  if (!open) {
    return (
      <Button size="small" className="button--danger" onClick={() => setOpen(true)}>
        Clear profile details
      </Button>
    );
  }
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!fields.length) return setError('Choose at least one thing to clear.');
    const c = cleanModReason(reason);
    if (!c.ok) return setError(c.error);
    setBusy(true);
    setError(undefined);
    try {
      await onSubmit(fields, c.value!);
      setOpen(false);
    } catch (err) {
      setError(failText(err, 'That did not work. Try again.'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="reason-form" onSubmit={submit} noValidate aria-busy={busy}>
      <fieldset className="choice-list">
        <legend className="field__label">Clear which parts?</legend>
        {PROFILE_FIELDS.map((f) => (
          <label key={f.value} className="choice">
            <input
              type="checkbox"
              checked={fields.includes(f.value)}
              disabled={busy}
              onChange={(e) => setFields((old) => (e.target.checked ? [...old, f.value] : old.filter((x) => x !== f.value)))}
            />
            <span className="choice__label">{f.label}</span>
          </label>
        ))}
      </fieldset>
      <TextAreaField
        label="Clear profile details: reason"
        hint="The member sees this reason. Their username can't be cleared; suspend them if it breaks the rules."
        maxChars={LIMITS.modReason}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        error={error}
        rows={2}
        disabled={busy}
      />
      <div className="form-actions">
        <Button type="submit" size="small" variant="primary" className="button--danger" disabled={busy}>
          {busy ? 'Working…' : 'Clear'}
        </Button>
        <Button size="small" variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------------

function MembersTab() {
  const navigate = useNavigate();
  const [name, setName] = useState('');
  return (
    <Panel title="Look up a member">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const n = normalizeUsername(name);
          if (n) navigate(`/moderation/u/${n}`);
        }}
      >
        <TextField
          label="Username"
          prefix="@"
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoCapitalize="none"
          spellCheck={false}
        />
        <div className="form-actions">
          <Button type="submit" variant="primary" size="small">
            Look up
          </Button>
        </div>
      </form>
      <p className="muted">You'll see their account state, recent posts, reports about them and past decisions. Never their messages.</p>
    </Panel>
  );
}

export function ModMemberPage() {
  const { username = '' } = useParams();
  const n = normalizeUsername(username);
  return <StaffGate title={`@${n}`}>{(safety, role, userId) => <MemberDetail safety={safety} role={role} userId={userId} username={n} />}</StaffGate>;
}

function MemberDetail({ safety, role, userId, username }: { safety: SafetyApi; role: StaffRole; userId: string; username: string }) {
  const [member, setMember] = useState<ModMember | null | 'loading' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt((a) => a + 1), []);

  useEffect(() => {
    let live = true;
    safety.modMember(username).then(
      (m) => live && setMember(m),
      () => live && setMember('error'),
    );
    return () => {
      live = false;
    };
  }, [safety, username, attempt]);

  if (member === 'loading') return <LoadingState label={`Looking up @${username}…`} />;
  if (member === 'error') return <ErrorState onRetry={reload}>Could not load this member.</ErrorState>;
  if (!member) {
    return <EmptyState title={`Nobody is called @${username}`} action={<ButtonLink to="/moderation/members">Look up someone else</ButtonLink>} />;
  }

  const p = member.person;
  const self = p.id === userId;
  const canAct = !self && !(p.role && (role === 'moderator' || p.role === 'admin'));

  return (
    <div className="stack">
      <p>
        <Link to="/moderation/members">← Members</Link>
      </p>
      <Panel title="Account">
        <dl className="rows">
          <div>
            <dt>Name</dt>
            <dd>{p.display_name ?? '—'}</dd>
          </div>
          <div>
            <dt>Joined</dt>
            <dd>
              {dateTime(member.created_at)}
              {member.new_account ? ' (new account)' : ''}
            </dd>
          </div>
          <div>
            <dt>State</dt>
            <dd>
              {member.banned_at
                ? 'Banned'
                : member.suspended_at
                  ? `Suspended${member.suspension_ends_at ? ` until ${dateTime(member.suspension_ends_at)}` : ''}`
                  : 'Active'}
              {member.suspension_reason ? ` — ${member.suspension_reason}` : ''}
            </dd>
          </div>
          {p.role && (
            <div>
              <dt>Team</dt>
              <dd>{p.role}</dd>
            </div>
          )}
          <div>
            <dt>Counts</dt>
            <dd>
              {member.post_count} posts · {member.follower_count} followers · {member.following_count} following
            </dd>
          </div>
          <div>
            <dt>Reports about them</dt>
            <dd>
              {member.open_reports} open, {member.total_reports} in total
            </dd>
          </div>
        </dl>
        {member.bio && <p className="decision__excerpt">{member.bio}</p>}
        {!member.banned_at && !member.suspended_at && (
          <Link to={`/u/${p.username}`}>Open their public profile</Link>
        )}
      </Panel>

      <Panel title="Decide">
        {self ? (
          <p>This is you. Another moderator has to make decisions about your account.</p>
        ) : !canAct ? (
          <p>{role === 'moderator' ? 'Only an admin can act on moderators.' : 'Admins can’t act on other admins.'}</p>
        ) : null}
        <div className="decide-grid">
          {canAct && !member.banned_at && !member.suspended_at && (
            <ReasonAction
              label={`Suspend @${p.username}`}
              withDays
              danger
              onSubmit={async (reason, days) => {
                await safety.suspend(p.id, days, reason!);
                reload();
              }}
            />
          )}
          {canAct && !member.banned_at && member.suspended_at && (
            <ReasonAction
              label="Lift suspension"
              onSubmit={async (reason) => {
                await safety.unsuspend(p.id, reason!);
                reload();
              }}
            />
          )}
          {canAct && role === 'admin' && !member.banned_at && (
            <ReasonAction
              label={`Ban @${p.username}`}
              danger
              hint="Like a suspension with no end. They can appeal or delete their account."
              onSubmit={async (reason) => {
                await safety.ban(p.id, reason!);
                reload();
              }}
            />
          )}
          {canAct && role === 'admin' && member.banned_at && (
            <ReasonAction
              label="Lift ban"
              onSubmit={async (reason) => {
                await safety.unban(p.id, reason!);
                reload();
              }}
            />
          )}
          {canAct && (
            <ClearProfile
              onSubmit={async (fields, reason) => {
                await safety.clearProfile(p.id, fields, reason);
                reload();
              }}
            />
          )}
        </div>
      </Panel>

      <Panel title="Recent posts">
        {member.recent_posts.length === 0 ? (
          <p className="muted">No posts.</p>
        ) : (
          <ul className="plain decision-list">
            {member.recent_posts.map((post) => (
              <li key={post.id} className="decision">
                <p className="muted">
                  {dateTime(post.created_at)}
                  {post.is_repost ? ' · repost' : ''}
                  {post.removed ? ' · removed by a moderator' : post.deleted ? ' · deleted by its author' : ''}
                </p>
                {post.body && <p className="decision__excerpt">{post.body}</p>}
                <div className="decide-grid">
                  {!post.deleted && !post.removed && <Link to={`/p/${post.id}`}>Open</Link>}
                  {canAct && !post.deleted && !post.removed && (
                    <ReasonAction
                      label="Remove post"
                      danger
                      onSubmit={async (reason) => {
                        await safety.removePost(post.id, reason!);
                        reload();
                      }}
                    />
                  )}
                  {canAct && post.removed && (
                    <ReasonAction
                      label="Restore post"
                      onSubmit={async (reason) => {
                        await safety.restorePost(post.id, reason!);
                        reload();
                      }}
                    />
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel title="History">
        <HistoryList items={member.history} empty="No decisions about this member." />
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Appeals, history, team
// ---------------------------------------------------------------------------

const APPEAL_FILTERS: { value: AppealStatus; label: string }[] = [
  { value: 'open', label: 'Open' },
  { value: 'granted', label: 'Granted' },
  { value: 'denied', label: 'Denied' },
];

function AppealsTab({ safety, role }: { safety: SafetyApi; role: StaffRole }) {
  const [status, setStatus] = useState<AppealStatus>('open');
  const list = usePaged(`mod-appeals:${status}`, (cursor) => safety.modAppeals(status, cursor));
  return (
    <div className="stack">
      <StatusFilter label="Which appeals" value={status} options={APPEAL_FILTERS} onChange={setStatus} />
      <PagedList list={list} label="Appeals" loadingLabel="Loading appeals…" empty={<EmptyState title="No appeals here" />}>
        {(a) => <AppealItem key={a.id} appeal={a} role={role} safety={safety} onDecided={() => list.remove((x) => x.id === a.id)} />}
      </PagedList>
    </div>
  );
}

function AppealItem({ appeal, role, safety, onDecided }: { appeal: ModAppeal; role: StaffRole; safety: SafetyApi; onDecided: () => void }) {
  const a = appeal.action;
  const needsAdmin = a.action === 'ban' && role !== 'admin';
  return (
    <li className="decision">
      <p className="decision__title">
        Appeal against “{actionLabel(a.action)}” · {appeal.user?.username ? <Link to={`/moderation/u/${appeal.user.username}`}>@{appeal.user.username}</Link> : 'deleted account'}
        <span className="badge badge--neutral">{APPEAL_STATUS_LABELS[appeal.status]}</span>
      </p>
      <p className="muted">
        Decided {dateTime(a.created_at)} by {modName(a.actor, 'automatic')}
        {a.reason ? ` — ${a.reason}` : ''}
      </p>
      {appeal.excerpt && <p className="decision__excerpt">Content: “{appeal.excerpt}”</p>}
      <p className="decision__excerpt">Their appeal: “{appeal.message}”</p>
      {appeal.status !== 'open' ? (
        <p className="muted">
          {APPEAL_STATUS_LABELS[appeal.status]} by {modName(appeal.decided_by)}
          {appeal.decision_note ? ` — ${appeal.decision_note}` : ''}
        </p>
      ) : needsAdmin ? (
        <p className="muted">Only an admin can decide an appeal against a ban.</p>
      ) : (
        <div className="decide-grid">
          <ReasonAction
            label="Grant appeal"
            hint="Reverses the decision (lifts the suspension or ban, or restores the post or comment). The member sees your note."
            onSubmit={async (note) => {
              await safety.decideAppeal(appeal.id, true, note!);
              onDecided();
            }}
          />
          <ReasonAction
            label="Deny appeal"
            danger
            hint="The decision stays. The member sees your note. Each decision can be appealed only once."
            onSubmit={async (note) => {
              await safety.decideAppeal(appeal.id, false, note!);
              onDecided();
            }}
          />
        </div>
      )}
    </li>
  );
}

function HistoryTab({ safety }: { safety: SafetyApi }) {
  const list = usePaged('mod-log', (cursor) => safety.modLog(null, cursor));
  return (
    <PagedList list={list} label="Moderation history" loadingLabel="Loading the history…" empty={<EmptyState title="No decisions yet" />}>
      {(a) => <HistoryEntry key={a.id} a={a} />}
    </PagedList>
  );
}

function TeamTab({ safety, role, userId }: { safety: SafetyApi; role: StaffRole; userId: string }) {
  const [team, setTeam] = useState<StaffMember[] | 'loading' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  const [name, setName] = useState('');
  const [newRole, setNewRole] = useState<StaffRole>('moderator');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    safety.staff().then(
      (t) => live && setTeam(t),
      () => live && setTeam('error'),
    );
    return () => {
      live = false;
    };
  }, [safety, attempt]);

  const change = async (username: string, r: StaffRole | null) => {
    setBusy(true);
    setError(null);
    try {
      await safety.setStaffRole(username, r);
      setName('');
      setAttempt((a) => a + 1);
    } catch (err) {
      setError(failText(err, 'Could not change the team. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <Panel title="The moderation team">
        {team === 'loading' ? (
          <LoadingState label="Loading the team…" />
        ) : team === 'error' ? (
          <ErrorState onRetry={() => setAttempt((a) => a + 1)}>Could not load the team.</ErrorState>
        ) : (
          <ul className="plain decision-list" aria-label="Team members">
            {team.map((m) => (
              <li key={m.person.id} className="member-row">
                <span className="member-row__names">
                  {modName(m.person)} · {m.role}
                  {m.person.id === userId ? ' (you)' : ''}
                </span>
                {role === 'admin' && m.role === 'moderator' && m.person.username && (
                  <Button size="small" disabled={busy} onClick={() => change(m.person.username!, null)} aria-label={`Remove @${m.person.username} from the team`}>
                    Remove
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="muted">
          Moderators handle reports, remove content and suspend members. Admins can also ban, decide ban appeals, and
          add or remove moderators. Admins are added or removed only by the site owner, in the Supabase SQL editor (see
          docs/MODERATION.md).
        </p>
      </Panel>
      {role === 'admin' && (
        <Panel title="Add to the team">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const n = normalizeUsername(name);
              if (n) void change(n, newRole);
            }}
            aria-busy={busy}
          >
            <TextField label="Username" prefix="@" value={name} onChange={(e) => setName(e.target.value)} autoCapitalize="none" spellCheck={false} disabled={busy} />
            <fieldset className="choice-list">
              <legend className="field__label">Role</legend>
              {(['moderator', 'admin'] as StaffRole[]).map((r) => (
                <label key={r} className="choice">
                  <input type="radio" name="staff-role" checked={newRole === r} onChange={() => setNewRole(r)} disabled={busy} />
                  <span className="choice__label">{r === 'moderator' ? 'Moderator' : 'Admin'}</span>
                </label>
              ))}
            </fieldset>
            <div className="form-actions">
              <Button type="submit" variant="primary" size="small" disabled={busy}>
                {busy ? 'Saving…' : 'Add'}
              </Button>
            </div>
          </form>
        </Panel>
      )}
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
