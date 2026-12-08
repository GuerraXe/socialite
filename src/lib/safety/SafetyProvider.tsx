import { createContext, useContext, type ReactNode } from 'react';
import type { SafetyApi } from './api';

const SafetyContext = createContext<SafetyApi | null>(null);

/** Makes blocking, reporting, privacy and moderation available to every page. null = not connected to Supabase. */
export function SafetyProvider({ api, children }: { api: SafetyApi | null; children: ReactNode }) {
  return <SafetyContext.Provider value={api}>{children}</SafetyContext.Provider>;
}

export function useSafety(): SafetyApi | null {
  return useContext(SafetyContext);
}
