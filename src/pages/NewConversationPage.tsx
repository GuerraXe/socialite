import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { cleanGroupTitle, LIMITS, normalizeUsername } from '../../supabase/functions/_shared/rules.ts';
import { Button, ButtonLink } from '../components/Button';
import { TextField } from '../components/Field';
import { MemberGate } from '../components/inbox/MemberGate';
import { MemberPicker } from '../components/inbox/MemberPicker';
import { PageHeader } from '../components/PageHeader';
import { AccountError } from '../lib/account/api';
import type { InboxApi, Person } from '../lib/inbox/api';

/**
 * #/messages/new starts a conversation: one person opens a private chat, two
 * or more make a named group. #/messages/new?to=alice starts with alice picked.
 */
export function NewConversationPage() {
  return (
    <>
      <PageHeader title="New message" intro="Pick one person for a private chat, or several for a group." />
      <div className="stack">
        <MemberGate action="send messages">{(api, userId) => <Starter api={api} userId={userId} />}</MemberGate>
      </div>
    </>
  );
}

function Starter({ api, userId }: { api: InboxApi; userId: string }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [picked, setPicked] = useState<Person[]>([]);
  const [title, setTitle] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const exclude = useMemo(() => new Map([[userId, "That's you."]]), [userId]);
  const group = picked.length > 1;

  // ?to=<username> picks that person straight away.
  const to = params.get('to');
  useEffect(() => {
    if (!to) return;
    let live = true;
    api.findMember(normalizeUsername(to)).then(
      (p) => live && p && p.id !== userId && setPicked((old) => (old.some((x) => x.id === p.id) ? old : [p, ...old])),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api, to, userId]);

  const start = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    let cleanTitle: string | null = null;
    if (group) {
      const t = cleanGroupTitle(title);
      if (!t.ok) return setError(t.error);
      cleanTitle = t.value;
    }
    setBusy(true);
    try {
      const id = group ? await api.createGroup(cleanTitle!, picked.map((p) => p.id)) : await api.startDirect(picked[0]!.id);
      navigate(`/messages/${id}`, { replace: true });
    } catch (err) {
      setError(err instanceof AccountError ? err.message : 'Could not start the conversation. Try again.');
      setBusy(false);
    }
  };

  return (
    <section className="panel panel__body stack">
      <MemberPicker picked={picked} onChange={setPicked} exclude={exclude} max={LIMITS.groupMembers - 1} />
      <form className="stack" onSubmit={start}>
        {group && (
          <TextField
            label="Group name"
            hint={`Everyone in the group sees it. Up to ${LIMITS.groupTitle} characters.`}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={LIMITS.groupTitle * 2}
          />
        )}
        {error && (
          <p className="field__error" role="alert">
            {error}
          </p>
        )}
        <div className="form-actions">
          <Button type="submit" variant="primary" disabled={busy || picked.length === 0}>
            {busy ? 'Starting…' : group ? `Create group of ${picked.length + 1}` : 'Start chat'}
          </Button>
          <ButtonLink to="/messages" variant="ghost">
            Cancel
          </ButtonLink>
        </div>
      </form>
    </section>
  );
}
