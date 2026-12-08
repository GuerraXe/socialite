import { useState, type FormEvent } from 'react';
import { normalizeUsername, usernameFormatError } from '../../../supabase/functions/_shared/rules.ts';
import type { Person } from '../../lib/inbox/api';
import { personLabel } from '../../lib/inbox/format';
import { useInbox } from '../../lib/inbox/InboxProvider';
import { Avatar } from '../account/Avatar';
import { Button } from '../Button';
import { TextField } from '../Field';

/**
 * Pick people by username: type a name, press Add, and they join the list
 * (after checking they exist). Used to start a chat and to add group members.
 */
export function MemberPicker({
  picked,
  onChange,
  exclude,
  label = 'Add people by username',
  max,
}: {
  picked: Person[];
  onChange: (people: Person[]) => void;
  /** Ids that can't be picked (yourself, people already in the group), with the reason. */
  exclude: Map<string, string>;
  label?: string;
  max?: number;
}) {
  const { api } = useInbox();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    const username = normalizeUsername(name);
    if (!username) return;
    const formatError = usernameFormatError(username);
    if (formatError) return setError(formatError);
    if (picked.some((p) => p.username === username)) return setError(`@${username} is already on the list.`);
    if (max !== undefined && picked.length >= max) return setError(`You can add up to ${max} people here.`);
    setBusy(true);
    setError(null);
    try {
      const person = await api!.findMember(username);
      if (!person) setError(`Nobody is called @${username}.`);
      else if (exclude.has(person.id)) setError(exclude.get(person.id)!);
      else {
        onChange([...picked, person]);
        setName('');
      }
    } catch {
      setError('Could not look that name up. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="picker">
      <form className="picker__form" onSubmit={add}>
        <TextField
          label={label}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setError(null);
          }}
          error={error ?? undefined}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="username"
        />
        <Button type="submit" disabled={busy || !name.trim()}>
          {busy ? 'Checking…' : 'Add'}
        </Button>
      </form>
      {picked.length > 0 && (
        <ul className="plain picker__list" aria-label="People you picked">
          {picked.map((p) => (
            <li key={p.id} className="picker__chip">
              <Avatar path={p.avatar_path} name={personLabel(p)} size={24} />
              <span>{personLabel(p)}</span>
              <button
                type="button"
                className="picker__remove"
                aria-label={`Remove ${personLabel(p)}`}
                onClick={() => onChange(picked.filter((x) => x.id !== p.id))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
