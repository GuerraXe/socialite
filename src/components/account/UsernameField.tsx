import { useEffect, useState } from 'react';
import {
  LIMITS,
  USERNAME_RULE_TEXT,
  USERNAME_STATUS_TEXT,
  normalizeUsername,
  usernameFormatError,
  type UsernameStatus,
} from '../../../supabase/functions/_shared/rules.ts';
import { useAccount } from '../../lib/account/AccountProvider';
import { TextField } from '../Field';

export type UsernameCheck =
  | { state: 'empty' }
  | { state: 'checking' }
  | { state: 'checked'; status: UsernameStatus }
  | { state: 'same' }
  | { state: 'error' };

/**
 * Asks the server whether a username is free, shortly after typing stops.
 * The answer is only a convenience: the database enforces the real rule.
 */
export function useUsernameCheck(raw: string, current: string | null = null, delayMs = 350): UsernameCheck {
  const { api } = useAccount();
  const name = normalizeUsername(raw);
  const [check, setCheck] = useState<UsernameCheck>({ state: 'empty' });

  useEffect(() => {
    if (!name) return setCheck({ state: 'empty' });
    if (current && name === current) return setCheck({ state: 'same' });
    if (usernameFormatError(name)) return setCheck({ state: 'checked', status: 'invalid' });
    if (!api) return setCheck({ state: 'error' });
    setCheck({ state: 'checking' });
    let live = true;
    const timer = setTimeout(() => {
      api.usernameStatus(name).then(
        (status) => live && setCheck({ state: 'checked', status }),
        () => live && setCheck({ state: 'error' }),
      );
    }, delayMs);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, name, current, delayMs]);

  return check;
}

export function UsernameField({
  value,
  onChange,
  check,
  label = 'Username',
  error,
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  check: UsernameCheck;
  label?: string;
  error?: string;
  disabled?: boolean;
}) {
  const name = normalizeUsername(value);
  let status: string | undefined;
  let problem: string | undefined = error;
  if (!problem) {
    if (check.state === 'checking') status = 'Checking…';
    else if (check.state === 'same') status = 'That is your current username.';
    else if (check.state === 'error') status = 'Could not check right now. You can still try.';
    else if (check.state === 'checked') {
      if (check.status === 'available') status = `@${name} is available.`;
      else problem = check.status === 'invalid' ? (usernameFormatError(name) ?? USERNAME_STATUS_TEXT.invalid) : USERNAME_STATUS_TEXT[check.status];
    }
  }
  return (
    <TextField
      label={label}
      hint={`${USERNAME_RULE_TEXT} Capital letters are turned into small ones.`}
      prefix="@"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      error={problem}
      status={status}
      autoComplete="username"
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      maxLength={LIMITS.usernameMax + 1}
      disabled={disabled}
      required
    />
  );
}
