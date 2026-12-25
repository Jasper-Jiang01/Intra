import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  LOCALE_STORAGE_KEY,
  resolveInitialLocale,
  translate,
  type Locale,
  type MessageKey,
  type MessageParams,
} from './core.ts';

export {
  formatDuration,
  isSupportedLocale,
  LOCALE_STORAGE_KEY,
  MESSAGES,
  resolveInitialLocale,
  SUPPORTED_LOCALES,
  translate,
  type Locale,
  type MessageKey,
  type MessageParams,
} from './core.ts';

export interface I18nContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  t: (key: MessageKey, params?: MessageParams) => string;
}

const defaultContext: I18nContextValue = {
  locale: 'zh-CN',
  setLocale: () => {},
  t: (key, params) => translate('zh-CN', key, params),
};

const I18nContext = createContext<I18nContextValue>(defaultContext);

function readInitialLocale(): Locale {
  try {
    const stored = typeof localStorage !== 'undefined' ? localStorage.getItem(LOCALE_STORAGE_KEY) : null;
    const navLang = typeof navigator !== 'undefined' ? navigator.language : null;
    return resolveInitialLocale(stored, navLang);
  } catch {
    return 'zh-CN';
  }
}

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [locale, setLocaleState] = useState<Locale>(readInitialLocale);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // Ignore storage quota/sandbox errors
    }
  }, []);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale;
    }
    try {
      void window.intra?.settings?.setLocale?.(locale);
    } catch {
      // Ignore when running outside Electron preload
    }
  }, [locale]);

  const t = useCallback(
    (key: MessageKey, params?: MessageParams) => translate(locale, key, params),
    [locale],
  );

  const value = useMemo<I18nContextValue>(
    () => ({ locale, setLocale, t }),
    [locale, setLocale, t],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
