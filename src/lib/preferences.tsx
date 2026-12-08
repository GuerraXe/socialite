import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

/** Device-only display preferences, saved in this browser's local storage. */
export type TextSize = 'normal' | 'large';
/** 'system' follows the device's light/dark setting. */
export type Theme = 'system' | 'light' | 'dark';
export interface Preferences {
  textSize: TextSize;
  theme: Theme;
}

/** Also read by public/theme-boot.js, which applies the theme before the page draws. */
export const STORAGE_KEY = 'socialite.preferences';
const DEFAULTS: Preferences = { textSize: 'normal', theme: 'system' };

export function loadPreferences(storage: Storage | undefined = globalThis.localStorage): Preferences {
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    if (!raw) return DEFAULTS;
    const parsed = JSON.parse(raw);
    return {
      textSize: parsed?.textSize === 'large' ? 'large' : 'normal',
      theme: parsed?.theme === 'light' || parsed?.theme === 'dark' ? parsed.theme : 'system',
    };
  } catch {
    return DEFAULTS;
  }
}

/** Puts the preferences on <html>, where the stylesheets read them. */
export function applyPreferences(p: Preferences, root: HTMLElement = document.documentElement) {
  root.dataset.textSize = p.textSize;
  if (p.theme === 'system') delete root.dataset.theme;
  else root.dataset.theme = p.theme;
}

interface PreferencesContextValue {
  preferences: Preferences;
  setTextSize: (size: TextSize) => void;
  setTheme: (theme: Theme) => void;
}

const PreferencesContext = createContext<PreferencesContextValue | null>(null);

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [preferences, setPreferences] = useState<Preferences>(() => loadPreferences());

  useEffect(() => {
    applyPreferences(preferences);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
    } catch {
      // Storage can be blocked (private mode); the setting still applies for this visit.
    }
  }, [preferences]);

  const setTextSize = useCallback((textSize: TextSize) => setPreferences((p) => ({ ...p, textSize })), []);
  const setTheme = useCallback((theme: Theme) => setPreferences((p) => ({ ...p, theme })), []);

  return (
    <PreferencesContext.Provider value={{ preferences, setTextSize, setTheme }}>{children}</PreferencesContext.Provider>
  );
}

export function usePreferences(): PreferencesContextValue {
  const ctx = useContext(PreferencesContext);
  if (!ctx) throw new Error('usePreferences must be used inside PreferencesProvider');
  return ctx;
}
