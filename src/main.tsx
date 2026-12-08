import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createHashRouter, RouterProvider } from 'react-router';
import { PreferencesProvider } from './lib/preferences';
import { createSupabaseAccountApi } from './lib/account/api';
import { AccountProvider } from './lib/account/AccountProvider';
import { createSupabaseSocialApi } from './lib/social/api';
import { SocialProvider } from './lib/social/SocialProvider';
import { createSupabaseInboxApi } from './lib/inbox/api';
import { InboxProvider } from './lib/inbox/InboxProvider';
import { createSupabaseSafetyApi } from './lib/safety/api';
import { SafetyProvider } from './lib/safety/SafetyProvider';
import { supabaseConfig } from './lib/config';
import { supabase } from './lib/supabase';
import { routes } from './routes';
import './styles/tokens.css';
import './styles/base.css';
import './styles/layout.css';
import './styles/components.css';

const router = createHashRouter(routes);
const accountApi = supabase ? createSupabaseAccountApi(supabase) : null;
const socialApi =
  supabase && supabaseConfig.status === 'ok'
    ? createSupabaseSocialApi(supabase, { url: supabaseConfig.url, key: supabaseConfig.key })
    : null;
const inboxApi = supabase ? createSupabaseInboxApi(supabase) : null;
const safetyApi = supabase ? createSupabaseSafetyApi(supabase) : null;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PreferencesProvider>
      <AccountProvider api={accountApi}>
        <SocialProvider api={socialApi}>
          <InboxProvider api={inboxApi}>
            <SafetyProvider api={safetyApi}>
              <RouterProvider router={router} />
            </SafetyProvider>
          </InboxProvider>
        </SocialProvider>
      </AccountProvider>
    </PreferencesProvider>
  </StrictMode>,
);
