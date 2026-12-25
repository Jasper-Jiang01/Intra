import { describe, expect, it } from 'vitest';
import {
  formatDuration,
  resolveInitialLocale,
  translate,
} from '../../apps/browser/src/renderer/i18n/core.ts';
import { en } from '../../apps/browser/src/renderer/i18n/locales/en.ts';
import { zhCN } from '../../apps/browser/src/renderer/i18n/locales/zh-CN.ts';

function extractPlaceholders(text: string): string[] {
  const matches = text.match(/\{([a-zA-Z0-9_]+)\}/g) ?? [];
  return [...new Set(matches)].sort();
}

describe('i18n multi-language support (zh-CN + en)', () => {
  it('maintains 100% key parity and non-empty strings across zh-CN and en', () => {
    const zhKeys = Object.keys(zhCN).sort();
    const enKeys = Object.keys(en).sort();
    expect(enKeys).toEqual(zhKeys);

    for (const key of zhKeys as Array<keyof typeof zhCN>) {
      expect(zhCN[key].trim().length, `empty zh-CN value for ${key}`).toBeGreaterThan(0);
      expect(en[key].trim().length, `empty en value for ${key}`).toBeGreaterThan(0);
    }
  });

  it('keeps placeholder tokens identical between zh-CN and en for every key', () => {
    for (const key of Object.keys(zhCN) as Array<keyof typeof zhCN>) {
      expect(extractPlaceholders(en[key]), `placeholder mismatch for ${key}`).toEqual(
        extractPlaceholders(zhCN[key]),
      );
    }
  });

  it('interpolates parameters cleanly and resolves initial locale with stored preference override', () => {
    expect(translate('zh-CN', 'approval.redactedCount', { count: 4 })).toBe(
      '✓ 第二遍脱敏已自动拦截 4 处敏感项',
    );
    expect(translate('en', 'approval.redactedCount', { count: 4 })).toBe(
      '✓ Second-pass sanitizer scrubbed 4 sensitive item(s)',
    );
    expect(translate('en', 'approval.pairTitle', { label: 'Cursor' })).toBe(
      'Cursor wants to pair with Intra',
    );

    expect(resolveInitialLocale('en', 'zh-CN')).toBe('en');
    expect(resolveInitialLocale('zh-CN', 'en-US')).toBe('zh-CN');
    expect(resolveInitialLocale('fr', 'en-GB')).toBe('en');
    expect(resolveInitialLocale(null, 'zh-Hans-CN')).toBe('zh-CN');
    expect(resolveInitialLocale(undefined, 'en-US')).toBe('en');
    expect(resolveInitialLocale(null, null)).toBe('zh-CN');
  });

  it('formats durations properly in both zh-CN and en', () => {
    expect(formatDuration(45, 'zh-CN')).toBe('45 秒');
    expect(formatDuration(45, 'en')).toBe('45s');
    expect(formatDuration(125, 'zh-CN')).toBe('2 分 5 秒');
    expect(formatDuration(125, 'en')).toBe('2m 5s');
    expect(formatDuration(3720, 'zh-CN')).toBe('1 小时 2 分');
    expect(formatDuration(3720, 'en')).toBe('1h 2m');
  });
});
