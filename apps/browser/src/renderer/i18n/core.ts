import { en } from './locales/en.ts';
import { zhCN, type MessageKey } from './locales/zh-CN.ts';

export type { MessageKey };

export type Locale = 'zh-CN' | 'en';

export type MessageParams = Record<string, string | number>;

export const SUPPORTED_LOCALES: ReadonlyArray<{ code: Locale; label: string; shortLabel: string }> = [
  { code: 'zh-CN', label: '简体中文', shortLabel: '中' },
  { code: 'en', label: 'English', shortLabel: 'EN' },
];

export const LOCALE_STORAGE_KEY = 'intra.locale';

export const MESSAGES: Record<Locale, Record<MessageKey, string>> = {
  'zh-CN': zhCN,
  en,
};

export function isSupportedLocale(value: unknown): value is Locale {
  return value === 'zh-CN' || value === 'en';
}

export function resolveInitialLocale(
  stored?: string | null,
  navigatorLanguage?: string | null,
): Locale {
  if (isSupportedLocale(stored)) {
    return stored;
  }
  if (navigatorLanguage && navigatorLanguage.trim().length > 0) {
    return navigatorLanguage.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
  }
  return 'zh-CN';
}

export function translate(locale: Locale, key: MessageKey, params?: MessageParams): string {
  const dict = MESSAGES[locale] ?? MESSAGES['zh-CN'];
  const template = dict[key] ?? MESSAGES['zh-CN'][key] ?? key;
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, name: string) => {
    const value = params[name];
    return value === undefined ? `{${name}}` : String(value);
  });
}

export function formatDuration(seconds: number, locale: Locale): string {
  const v = Math.max(0, Math.floor(seconds));
  const d = Math.floor(v / 86400);
  const h = Math.floor((v % 86400) / 3600);
  const m = Math.floor((v % 3600) / 60);
  if (locale === 'en') {
    return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : m ? `${m}m ${v % 60}s` : `${v}s`;
  }
  return d ? `${d} 天 ${h} 小时` : h ? `${h} 小时 ${m} 分` : m ? `${m} 分 ${v % 60} 秒` : `${v} 秒`;
}
