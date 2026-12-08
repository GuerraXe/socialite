import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { DeviceVault, indexedDbStore, memoryStore } from '../identity/deviceVault';
import type { Account, AccountApi } from './api';

/**
 * Who is using SociaLite on this device.
 *
 *  loading        checking the saved session
 *  unavailable    no Supabase connection configured
 *  signed-out     a guest
 *  needs-profile  signed in, but sign-up never finished (no profile yet)
 *  ready          a member with a profile
 *  error          the account could not be loaded (offline, project paused...)
 */
export type AccountState =
  | { status: 'loading' }
  | { status: 'unavailable' }
  | { status: 'signed-out' }
  | { status: 'needs-profile'; userId: string }
  | { status: 'ready'; userId: string; account: Account }
  | { status: 'error'; message: string };

/** A sign-up or restore in progress. The Account page keeps showing it while the state changes underneath. */
export type AccountFlow = 'signup' | 'restore' | null;

interface AccountContextValue {
  api: AccountApi | null;
  vault: DeviceVault;
  state: AccountState;
  flow: AccountFlow;
  setFlow(flow: AccountFlow): void;
  /** Replaces the loaded account after a change made through the api. */
  setAccount(account: Account): void;
  reload(): void;
}

const AccountContext = createContext<AccountContextValue | null>(null);

function defaultVault(): DeviceVault {
  return new DeviceVault(typeof indexedDB !== 'undefined' ? indexedDbStore() : memoryStore());
}

export function AccountProvider({
  api,
  vault: givenVault,
  children,
}: {
  api: AccountApi | null;
  vault?: DeviceVault;
  children: ReactNode;
}) {
  const vault = useMemo(() => givenVault ?? defaultVault(), [givenVault]);
  // undefined = not known yet
  const [userId, setUserId] = useState<string | null | undefined>(api ? undefined : null);
  const [state, setState] = useState<AccountState>(api ? { status: 'loading' } : { status: 'unavailable' });
  const [flow, setFlow] = useState<AccountFlow>(null);
  const [reloadCount, setReloadCount] = useState(0);
  // Bumped whenever newer information arrives, so a slow, older load can't overwrite it.
  const generation = useRef(0);

  useEffect(() => {
    if (!api) return;
    let active = true;
    api.currentUserId().then(
      (id) => active && setUserId(id),
      () => active && setUserId(null),
    );
    const unsubscribe = api.onUserChange((id) => {
      setUserId(id);
      if (id === null) {
        // Show "signed out" in the same render, so nothing on screen sees a stale in-between state.
        generation.current++;
        setState({ status: 'signed-out' });
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [api]);

  useEffect(() => {
    if (!api || userId === undefined) return;
    const gen = ++generation.current;
    if (userId === null) {
      setState({ status: 'signed-out' });
      return;
    }
    setState((s) => (s.status === 'ready' && s.userId === userId ? s : { status: 'loading' }));
    api.myAccount().then(
      (account) => {
        if (gen !== generation.current) return;
        setState(account ? { status: 'ready', userId, account } : { status: 'needs-profile', userId });
      },
      () => {
        if (gen !== generation.current) return;
        setState({ status: 'error', message: 'Your account could not be loaded. Check your connection and try again.' });
      },
    );
  }, [api, userId, reloadCount]);

  const setAccount = useCallback((account: Account) => {
    generation.current++;
    setState({ status: 'ready', userId: account.id, account });
  }, []);

  const reload = useCallback(() => setReloadCount((c) => c + 1), []);

  const value = useMemo(
    () => ({ api, vault, state, flow, setFlow, setAccount, reload }),
    [api, vault, state, flow, setAccount, reload],
  );
  return <AccountContext.Provider value={value}>{children}</AccountContext.Provider>;
}

export function useAccount(): AccountContextValue {
  const ctx = useContext(AccountContext);
  if (!ctx) throw new Error('useAccount must be used inside AccountProvider');
  return ctx;
}
