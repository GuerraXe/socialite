import { createContext, useContext, type ReactNode } from 'react';
import type { SocialApi } from './api';

const SocialContext = createContext<SocialApi | null>(null);

/** Makes the posts/follows/feeds api available to every page. null = not connected to Supabase. */
export function SocialProvider({ api, children }: { api: SocialApi | null; children: ReactNode }) {
  return <SocialContext.Provider value={api}>{children}</SocialContext.Provider>;
}

export function useSocial(): SocialApi | null {
  return useContext(SocialContext);
}
