import { ButtonLink } from '../components/Button';
import { ConnectionStatus } from '../components/ConnectionStatus';
import { PageHeader } from '../components/PageHeader';
import { Panel } from '../components/Panel';
import { LoadingState } from '../components/States';
import { useAccount } from '../lib/account/AccountProvider';
import { supabaseConfig } from '../lib/config';
import { usePreferences, type TextSize, type Theme } from '../lib/preferences';
import { APP_VERSION } from '../lib/version';
import { DeleteAccountSettings, DeviceSettings } from './settings/DangerSettings';
import { ProfileSettings } from './settings/ProfileSettings';
import { RecoverySettings } from './settings/RecoverySettings';
import { BlockedSettings, PrivacySettingsPanel, StandingLink } from './settings/SafetySettings';
import { UsernameSettings } from './settings/UsernameSettings';

const TEXT_SIZES: { value: TextSize; label: string }[] = [
  { value: 'normal', label: 'Normal' },
  { value: 'large', label: 'Large' },
];

const THEMES: { value: Theme; label: string }[] = [
  { value: 'system', label: 'Same as this device' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

export function SettingsPage() {
  const { preferences, setTextSize, setTheme } = usePreferences();
  const { state } = useAccount();
  return (
    <>
      <PageHeader title="Settings" intro="Your profile, privacy and account, display options for this device, and the connection." />
      <div className="stack">
        {state.status === 'ready' ? (
          // key: reset the forms when a different account signs in on this device
          <div className="stack" key={state.account.id}>
            <ProfileSettings account={state.account} />
            <UsernameSettings account={state.account} />
            <RecoverySettings account={state.account} />
            <PrivacySettingsPanel account={state.account} />
            <BlockedSettings />
            <StandingLink account={state.account} />
            <DeviceSettings />
            <DeleteAccountSettings account={state.account} />
          </div>
        ) : state.status === 'loading' ? (
          <LoadingState label="Loading your account…" />
        ) : (
          <Panel title="Account">
            <p>Sign in to change your profile, username and recovery options.</p>
            <ButtonLink to="/account" variant="primary">
              Sign in or join
            </ButtonLink>
          </Panel>
        )}

        <Panel title="Display">
          <fieldset className="choice-group">
            <legend>Appearance</legend>
            {THEMES.map((t) => (
              <label className="choice" key={t.value}>
                <input
                  type="radio"
                  name="theme"
                  value={t.value}
                  checked={preferences.theme === t.value}
                  onChange={() => setTheme(t.value)}
                />
                {t.label}
              </label>
            ))}
          </fieldset>
          <fieldset className="choice-group">
            <legend>Text size</legend>
            {TEXT_SIZES.map((s) => (
              <label className="choice" key={s.value}>
                <input
                  type="radio"
                  name="text-size"
                  value={s.value}
                  checked={preferences.textSize === s.value}
                  onChange={() => setTextSize(s.value)}
                />
                {s.label}
              </label>
            ))}
          </fieldset>
          <p className="muted">Saved in this browser only.</p>
        </Panel>

        <Panel title="Connection">
          <ConnectionStatus config={supabaseConfig} />
        </Panel>

        <Panel title="About this build" flush>
          <dl className="rows">
            <div>
              <dt>Version</dt>
              <dd>{APP_VERSION}</dd>
            </div>
            <div>
              <dt>Build</dt>
              <dd>{import.meta.env.MODE}</dd>
            </div>
            <div>
              <dt>Stage</dt>
              <dd>11 of 11 — finished: private accounts, read receipts and dark mode</dd>
            </div>
          </dl>
        </Panel>
      </div>
    </>
  );
}
