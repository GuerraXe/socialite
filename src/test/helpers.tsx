import { render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import type { AccountApi } from '../lib/account/api';
import { AccountProvider } from '../lib/account/AccountProvider';
import { DeviceVault, memoryStore } from '../lib/identity/deviceVault';
import { PreferencesProvider } from '../lib/preferences';
import type { SocialApi } from '../lib/social/api';
import { SocialProvider } from '../lib/social/SocialProvider';
import type { FakeApi } from './fakeAccountApi';
import { createFakeSocialApi } from './fakeSocialApi';
import type { InboxApi } from '../lib/inbox/api';
import { InboxProvider } from '../lib/inbox/InboxProvider';
import { createFakeInboxApi } from './fakeInboxApi';
import type { SafetyApi } from '../lib/safety/api';
import { SafetyProvider } from '../lib/safety/SafetyProvider';
import { createFakeSafetyApi } from './fakeSafetyApi';
import { routes } from '../routes';

/**
 * Renders the whole app at a path. With no api it behaves like a fresh,
 * unconfigured checkout (no Supabase). Pass a fake api to test account flows,
 * and a vault to inspect what is stored on the "device". A fake account api
 * automatically gets a matching fake social api (posts, follows, feeds)
 * fake inbox api (messages, notifications) and fake safety api (blocks,
 * reports, moderation) on the same fake server,
 * unless one is passed in.
 */
export function renderApp(
  path = '/',
  opts: {
    api?: AccountApi | null;
    vault?: DeviceVault;
    social?: SocialApi | null;
    inbox?: InboxApi | null;
    safety?: SafetyApi | null;
  } = {},
) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const vault = opts.vault ?? new DeviceVault(memoryStore());
  const social =
    opts.social !== undefined ? opts.social : opts.api && 'backend' in opts.api ? createFakeSocialApi(opts.api as FakeApi) : null;
  const inbox =
    opts.inbox !== undefined ? opts.inbox : opts.api && 'backend' in opts.api ? createFakeInboxApi(opts.api as FakeApi) : null;
  const safety =
    opts.safety !== undefined ? opts.safety : opts.api && 'backend' in opts.api ? createFakeSafetyApi(opts.api as FakeApi) : null;
  const utils = render(
    <PreferencesProvider>
      <AccountProvider api={opts.api ?? null} vault={vault}>
        <SocialProvider api={social}>
          <InboxProvider api={inbox}>
            <SafetyProvider api={safety}>
              <RouterProvider router={router} />
            </SafetyProvider>
          </InboxProvider>
        </SocialProvider>
      </AccountProvider>
    </PreferencesProvider>,
  );
  return { router, vault, social, inbox, safety, ...utils };
}
